import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import type { Page } from 'puppeteer-core';
import type { Logger } from './logger';
import {
  RemoteRequestInterceptor,
  RemoteRequestOptions,
  contentTypeForFixture,
  findFixture,
  fixturePathForUrl,
} from './remote-requests';

describe(fixturePathForUrl, () => {
  const root = path.resolve('fixtures');

  it('maps the host and path and ignores the query', () => {
    expect(fixturePathForUrl(root, new URL('https://images.example.com/flags/de.svg?v=1'))).toBe(
      path.join(root, 'images.example.com', 'flags', 'de.svg'),
    );
  });

  it('maps a path ending with a slash to index', () => {
    expect(fixturePathForUrl(root, new URL('https://example.com/'))).toBe(path.join(root, 'example.com', 'index'));
  });

  it('decodes the path', () => {
    expect(fixturePathForUrl(root, new URL('https://example.com/a%20b.png'))).toBe(
      path.join(root, 'example.com', 'a b.png'),
    );
  });

  it('never leaves the host directory', () => {
    expect(fixturePathForUrl(root, new URL('https://example.com/%2e%2e/other.com/a.png'))).toBe(
      path.join(root, 'example.com', 'other.com', 'a.png'),
    );
    expect(fixturePathForUrl(root, new URL('https://example.com/a%2f..%2f..%2fb.png'))).toBeNull();
  });
});

describe(contentTypeForFixture, () => {
  it('uses the extension', () => {
    expect(contentTypeForFixture('a/b.WOFF2')).toBe('font/woff2');
    expect(contentTypeForFixture('a/css2.css')).toBe('text/css');
  });

  it('leaves unknown types to the browser', () => {
    expect(contentTypeForFixture('a/favicon/www.example.com')).toBeUndefined();
  });
});

describe(findFixture, () => {
  let root: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'storycap-fixtures-'));
    await fs.mkdir(path.join(root, 'avatar.example.com', 'favicon'), { recursive: true });
    await fs.writeFile(path.join(root, 'avatar.example.com', 'favicon', 'www.example.com'), 'icon');
    await fs.mkdir(path.join(root, 'fonts.example.com'), { recursive: true });
    await fs.writeFile(path.join(root, 'fonts.example.com', 'css2.json'), 'json');
    await fs.writeFile(path.join(root, 'fonts.example.com', 'css2.css'), 'css');
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('finds the exact path', async () => {
    expect(await findFixture(root, new URL('https://avatar.example.com/favicon/www.example.com'))).toBe(
      path.join(root, 'avatar.example.com', 'favicon', 'www.example.com'),
    );
  });

  it('finds a fixture with an extension added for a path without one', async () => {
    expect(await findFixture(root, new URL('https://fonts.example.com/css2?family=Material+Symbols'))).toBe(
      path.join(root, 'fonts.example.com', 'css2.css'),
    );
  });

  it('uses the alphabetically first fixture if several match', async () => {
    const readdir = jest.spyOn(fs, 'readdir').mockResolvedValue(['css2.json', 'css2.css'] as never);
    try {
      expect(await findFixture(root, new URL('https://fonts.example.com/css2'))).toBe(
        path.join(root, 'fonts.example.com', 'css2.css'),
      );
    } finally {
      readdir.mockRestore();
    }
  });

  it('returns null without a fixture', async () => {
    expect(await findFixture(root, new URL('https://fonts.example.com/missing.woff2'))).toBeNull();
    expect(await findFixture(root, new URL('https://unknown.example.com/a'))).toBeNull();
  });
});

describe(RemoteRequestInterceptor, () => {
  let root: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'storycap-fixtures-'));
    await fs.mkdir(path.join(root, 'fonts.example.com'), { recursive: true });
    await fs.writeFile(path.join(root, 'fonts.example.com', 'css2.css'), 'css');
  });

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function setup(opt: Partial<RemoteRequestOptions> = {}) {
    const browser = new EventEmitter();
    const page = Object.assign(new EventEmitter(), {
      browser: () => browser,
      setRequestInterception: jest.fn(async () => {}),
    });
    const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), color: { yellow: (text: string) => text } };
    const interceptor = await new RemoteRequestInterceptor(
      page as unknown as Page,
      'http://localhost:9001',
      { remoteFixturesDir: root, failOnRemoteRequest: true, allowRemoteHosts: [], ...opt },
      logger as unknown as Logger,
    ).init();

    /** Sends a request through the interceptor and returns how it was answered. */
    const request = async (url: string, { method = 'GET', failOn = '' } = {}) => {
      let done: (answer: unknown[]) => void;
      const answered = new Promise<unknown[]>(resolve => (done = resolve));
      const answer =
        (action: string) =>
        async (...args: unknown[]) => {
          if (action === failOn) throw new Error(`${action} failed`);
          done([action, ...args]);
        };
      page.emit('request', {
        url: () => url,
        method: () => method,
        isInterceptResolutionHandled: () => false,
        continue: answer('continue'),
        abort: answer('abort'),
        respond: answer('respond'),
      });
      return answered;
    };

    /** Sends a request of a service worker through the interceptor and returns the sent CDP commands. */
    const workerRequest = async (url: string, { failOn = '' } = {}) => {
      const sent: string[] = [];
      const session = Object.assign(new EventEmitter(), {
        send: async (command: string) => {
          sent.push(command);
          if (command === failOn) throw new Error(`${command} failed`);
        },
      });
      browser.emit('targetcreated', {
        type: () => 'service_worker',
        url: () => 'http://localhost:9001/sw.js',
        createCDPSession: async () => session,
      });
      await new Promise(resolve => setTimeout(resolve, 10));
      session.emit('Fetch.requestPaused', { requestId: '1', request: { url, method: 'GET' } });
      await new Promise(resolve => setTimeout(resolve, 50));
      return sent.slice(1);
    };
    return { interceptor, logger, request, workerRequest };
  }

  it('continues local requests', async () => {
    const { interceptor, request } = await setup();
    expect(await request('http://localhost:9001/iframe.html')).toEqual(['continue']);
    expect(interceptor.takeUnmappedUrls()).toEqual([]);
  });

  it('continues requests to allowed hosts, with or without a port', async () => {
    const { interceptor, request } = await setup({
      allowRemoteHosts: ['any.example.com', 'port.example.com:8080', 'default.example.com:443'],
    });
    expect(await request('https://any.example.com:8443/a')).toEqual(['continue']);
    expect(await request('http://port.example.com:8080/a')).toEqual(['continue']);
    expect(await request('https://default.example.com/a')).toEqual(['continue']);
    expect(interceptor.takeUnmappedUrls()).toEqual([]);
    expect((await request('http://port.example.com:9090/a'))[0]).toBe('abort');
    expect(interceptor.takeUnmappedUrls()).toEqual(['http://port.example.com:9090/a']);
  });

  it('serves fixtures', async () => {
    const { interceptor, request } = await setup();
    expect(await request('https://fonts.example.com/css2?family=A')).toEqual([
      'respond',
      expect.objectContaining({ status: 200, contentType: 'text/css', body: Buffer.from('css') }),
    ]);
    expect(interceptor.takeUnmappedUrls()).toEqual([]);
  });

  it('serves fixtures for GET requests only', async () => {
    const { request } = await setup();
    expect((await request('https://fonts.example.com/css2', { method: 'POST' }))[0]).toBe('abort');
  });

  it('aborts and records requests without a fixture in fail mode', async () => {
    const { interceptor, request } = await setup();
    expect(await request('https://example.com/a.png?v=1')).toEqual(['abort', 'blockedbyclient']);
    expect(interceptor.takeUnmappedUrls()).toEqual(['https://example.com/a.png']);
    expect(interceptor.takeUnmappedUrls()).toEqual([]);
  });

  it('warns once about requests without a fixture and continues them otherwise', async () => {
    const { interceptor, logger, request } = await setup({ failOnRemoteRequest: false });
    expect(await request('https://example.com/a.png?v=1')).toEqual(['continue']);
    expect(await request('https://example.com/a.png?v=2')).toEqual(['continue']);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(interceptor.takeUnmappedUrls()).toEqual([]);
  });

  it('aborts and records remote requests in fail mode when handling them throws', async () => {
    const { interceptor, request } = await setup();
    expect(await request('https://fonts.example.com/css2?a', { failOn: 'respond' })).toEqual([
      'abort',
      'blockedbyclient',
    ]);
    expect(interceptor.takeUnmappedUrls()).toEqual(['https://fonts.example.com/css2']);
  });

  it('continues remote requests when handling them throws otherwise', async () => {
    const { request } = await setup({ failOnRemoteRequest: false });
    expect(await request('https://fonts.example.com/css2', { failOn: 'respond' })).toEqual(['continue']);
  });

  it('blocks and records requests of service workers in fail mode when handling them throws', async () => {
    const { interceptor, workerRequest } = await setup();
    expect(await workerRequest('https://fonts.example.com/css2', { failOn: 'Fetch.fulfillRequest' })).toEqual([
      'Fetch.fulfillRequest',
      'Fetch.failRequest',
    ]);
    expect(interceptor.takeUnmappedUrls()).toEqual(['https://fonts.example.com/css2']);
  });
});
