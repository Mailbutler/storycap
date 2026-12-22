import { describe, expect, it, jest } from '@jest/globals';
import type { Story } from '@prantlf/storycrawler';
import type { CapturingBrowser } from './capturing-browser';
import type { FileSystem } from './file';
import type { Logger } from './logger';
import { createScreenshotService } from './screenshot-service';

// Jest cannot load the package's ESM build, so use the sources of the parts needed here.
jest.mock('@prantlf/storycrawler', () => ({
  ...jest.requireActual<object>('../../../storycrawler/src/async-utils'),
  ...jest.requireActual<object>('../../../storycrawler/src/timer'),
}));

type Capture = { urls?: string[]; storyError?: { message: string; stack: string }; error?: Error };

function setup({ boot = [], captures, late = [] }: { boot?: string[]; captures: Capture[]; late?: string[] }) {
  const pending = [...boot];
  let index = 0;
  const worker = {
    takeUnmappedRemoteUrls: () => pending.splice(0),
    screenshot: async () => {
      const { urls = [], storyError, error } = captures[index++];
      pending.push(...urls);
      if (error) throw error;
      return { succeeded: true, buffer: storyError ? null : Buffer.from(''), variantKeysToPush: [], storyError };
    },
  };
  const fileSystem = {
    saveScreenshot: async () => {
      if (index === captures.length) pending.push(...late);
      return 'path';
    },
  };
  const color = { yellow: String, magenta: String };
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn(), errorStack: jest.fn(), color };
  const service = createScreenshotService({
    fileSystem: fileSystem as unknown as FileSystem,
    logger: logger as unknown as Logger,
    workers: [worker as unknown as CapturingBrowser],
    stories: captures.map((_, i) => ({ id: `kind--s${i + 1}`, kind: 'Kind', story: `S${i + 1}` }) as Story),
    forwardConsoleLogs: false,
    trace: false,
    failOnStoryError: true,
  });
  return { logger, run: () => service.execute().catch((error: Error) => error) };
}

const messageOf = async (result: Promise<number | Error>) => ((await result) as Error).message;

describe(createScreenshotService, () => {
  it('returns the number of captures', async () => {
    expect(await setup({ captures: [{}, {}] }).run()).toBe(2);
  });

  it('reports URLs requested by the preview once and not under stories', async () => {
    const message = await messageOf(
      setup({ boot: ['https://a.com/font'], captures: [{ urls: ['https://a.com/font'] }, {}] }).run(),
    );
    expect(message).toContain('  - preview: https://a.com/font');
    expect(message).toContain('approximate');
    expect(message).not.toContain('Kind/');
  });

  it('reports URLs requested by stories, also after the last capture', async () => {
    const message = await messageOf(
      setup({ captures: [{ urls: ['https://a.com/1'] }, {}], late: ['https://a.com/2'] }).run(),
    );
    expect(message).toContain('  - Kind/S1: https://a.com/1\n  - Kind/S2: https://a.com/2');
    expect(message).not.toContain('preview');
  });

  it('reports broken stories and remote requests together', async () => {
    const message = await messageOf(
      setup({ captures: [{ urls: ['https://a.com/1'], storyError: { message: 'boom', stack: '' } }] }).run(),
    );
    expect(message).toContain('1 story failed to render:\n  - Kind/S1: boom');
    expect(message).toContain('  - Kind/S1: https://a.com/1');
  });

  it('logs the URLs of a capture that throws', async () => {
    const { logger, run } = setup({ captures: [{ urls: ['https://a.com/1'], error: new Error('timeout') }] });
    expect(await messageOf(run())).toBe('timeout');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('https://a.com/1'));
  });
});
