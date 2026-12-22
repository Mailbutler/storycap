import { Story, createExecutionService, time } from '@prantlf/storycrawler';
import { CapturingBrowser } from './capturing-browser.js';
import { FileSystem } from './file.js';
import { Logger } from './logger.js';
import { VariantKey } from '../shared/types.js';
import { RemoteRequestError, StoryRenderError } from './errors.js';

function createRequest({
  story,
  variantKey = { isDefault: true, keys: [] },
  count = 0,
}: {
  story: Story;
  variantKey?: VariantKey;
  count?: number;
}) {
  let rid;
  const base = encodeURIComponent(story.id);
  if (variantKey && variantKey.keys.length) {
    rid = `${base}?keys=${encodeURIComponent(variantKey.keys.join(','))}`;
  } else {
    rid = base;
  }
  return { rid, story, variantKey, count };
}

/**
 *
 * Executor to capture all stories.
 *
 **/
export interface ScreenshotService {
  /**
   *
   * Run capturing procedure.
   *
   * @returns The number of captured images
   **/
  execute(): Promise<number>;
}

/**
 *
 * Parameters for {@link createScreenshotService}.
 *
 **/
export type ScreenshotServiceOptions = {
  logger: Logger;
  workers: CapturingBrowser[];
  fileSystem: FileSystem;
  stories: Story[];
  forwardConsoleLogs: boolean;
  trace: boolean;
  failOnStoryError: boolean;
};

/**
 *
 * Create an instance of {@link ScreenshotService}.
 *
 * @param options - {@link ScreenshotServiceOptions}
 * @returns A `ScreenshotService` instance
 *
 **/
export function createScreenshotService({
  fileSystem,
  logger,
  stories,
  workers,
  forwardConsoleLogs,
  trace,
  failOnStoryError,
}: ScreenshotServiceOptions): ScreenshotService {
  const brokenStories: { kind: string; story: string; message: string }[] = [];
  const previewUrls = new Set<string>();
  const remoteRequests = new Map<string, Set<string>>();
  const lastStories = new Map<CapturingBrowser, string>();

  // The workers are booted already, so what they requested until now comes from the preview, not from a story.
  const recordPreviewUrls = () => {
    workers.flatMap(worker => worker.takeUnmappedRemoteUrls()).forEach(url => previewUrls.add(url));
    if (!previewUrls.size) return;
    remoteRequests.set('preview', previewUrls);
    logger.error(`The preview requested remote URLs without fixture: ${[...previewUrls].join(', ')}`);
  };

  const recordStoryUrls = (worker: CapturingBrowser, name: string) => {
    // The preview requests its resources again when the page is reloaded, e.g. for a mobile viewport.
    const unmappedUrls = worker.takeUnmappedRemoteUrls().filter(url => !previewUrls.has(url));
    if (!unmappedUrls.length) return;
    const urls = remoteRequests.get(name) ?? new Set<string>();
    unmappedUrls.forEach(url => urls.add(url));
    remoteRequests.set(name, urls);
    logger.error(
      `Remote URLs without fixture requested around story ${logger.color.yellow(name)}: ${unmappedUrls.join(', ')}`,
    );
  };

  const service = createExecutionService(
    workers,
    stories.map(story => createRequest({ story })),
    ({ rid, story, variantKey, count }, { push }) =>
      async worker => {
        const storyName = `${story.kind}/${story.story}`;
        lastStories.set(worker, storyName);

        // Delegate the request to the worker.
        const [result, elapsedTime] = await time(
          worker.screenshot(rid, story, variantKey, count, logger, forwardConsoleLogs, trace, fileSystem),
        ).finally(() => recordStoryUrls(worker, storyName));

        const { succeeded, buffer, variantKeysToPush, defaultVariantSuffix, storyError } = result;

        // Queue retry request if the request was not succeeded.
        // Worker throws `ScreenshotTimeoutError` if the queued request continues failed and the count exceeds the threhold.
        if (!succeeded) return push(createRequest({ story, variantKey, count: count + 1 }));

        if (storyError) {
          if (failOnStoryError) {
            brokenStories.push({ kind: story.kind, story: story.story, message: storyError.message });
            logger.error(`Story ${logger.color.yellow(storyName)} failed to render: ${storyError.message}`);
            if (storyError.stack) logger.errorStack(storyError.stack);
          } else {
            logger.warn(`Story ${logger.color.yellow(storyName)} failed to render: ${storyError.message}`);
          }
        }

        // Queue screenshot requests for additional variants.
        variantKeysToPush.forEach(variantKey => push(createRequest({ story, variantKey })));

        if (buffer) {
          const suffix = variantKey.isDefault && defaultVariantSuffix ? [defaultVariantSuffix] : variantKey.keys;
          const path = await fileSystem.saveScreenshot(story.kind, story.story, suffix, buffer);
          logger.log(`Screenshot stored: ${logger.color.magenta(path)} in ${elapsedTime} msec.`);
          return true;
        }
      },
  );
  return {
    execute: async () => {
      recordPreviewUrls();
      const captured = await service.execute();
      // Requests that fired after the last capture of a worker.
      lastStories.forEach((storyName, worker) => recordStoryUrls(worker, storyName));

      const errors: Error[] = [];
      if (brokenStories.length) errors.push(new StoryRenderError(brokenStories));
      if (remoteRequests.size) errors.push(new RemoteRequestError(remoteRequests));
      if (errors.length > 1) throw new Error(errors.map(({ message }) => message).join('\n\n'));
      if (errors.length) throw errors[0];
      return captured.filter(c => !!c).length;
    },
  };
}
