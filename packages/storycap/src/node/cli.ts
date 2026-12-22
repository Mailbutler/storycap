#!/usr/bin/env node

import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { time, ChromeChannel, getDeviceDescriptors } from '@prantlf/storycrawler';
import { main } from './main.js';
import { MainOptions, ShardOptions } from './types.js';
import { CaptureStabilityStrategy } from '../shared/types.js';
import { Logger } from './logger.js';
import { parseShardOptions } from './shard-utilities.js';

async function showDevices(logger: Logger) {
  const devices = await getDeviceDescriptors();
  devices.map(device => logger.log(device.userAgent, JSON.stringify(device.viewport)));
}

async function createOptions(): Promise<MainOptions> {
  const { default: pkg } = await import('../../package.json', { with: { type: 'json' } });
  const setting = yargs(hideBin(process.argv))
    .locale('en')
    .wrap(120)
    .version(pkg.version)
    .usage('usage: storycap [options] storybook_url')
    .options({
      outDir: { string: true, alias: 'o', default: '__screenshots__', description: 'Output directory.' },
      parallel: { number: true, alias: 'p', default: 4, description: 'Number of browsers to screenshot.' },
      flat: { boolean: true, alias: 'f', default: false, description: 'Flatten output filename.' },
      include: { array: true, alias: 'i', default: [], description: 'Including stories name rule.' },
      exclude: { array: true, alias: 'e', default: [], description: 'Excluding stories name rule.' },
      delay: { number: true, default: 0, description: 'Waiting time [msec] before screenshot for each story.' },
      captureStabilityStrategy: {
        string: true,
        default: 'idle',
        choices: ['idle', 'image-stable'],
        description:
          'Screenshot stabilization strategy: "idle" waits for requestIdleCallback, "image-stable" waits for repeated identical PNGs.',
      },
      idleTimeoutMs: {
        number: true,
        default: 3000,
        description: 'Timeout [msec] used by requestIdleCallback waits in "idle" stabilization mode.',
      },
      stableScreenshotIntervalMs: {
        number: true,
        default: 250,
        description: 'Delay [msec] between attempts when captureStabilityStrategy is "image-stable".',
      },
      stableScreenshotMaxAttempts: {
        number: true,
        default: 10,
        description: 'Maximum screenshot attempts when captureStabilityStrategy is "image-stable".',
      },
      stableScreenshotConsecutiveMatches: {
        number: true,
        default: 3,
        description: 'Required number of equal consecutive screenshots to treat "image-stable" capture as converged.',
      },
      unstableScreenshotAttemptsDir: {
        string: true,
        default: 'testReports/storycap-unstable',
        description:
          'Directory where unstable image-stable attempts are stored. Set empty to disable writing unstable attempts.',
      },
      viewport: { array: true, alias: 'V', default: ['800x600'], description: 'Viewport.' },
      disableCssAnimation: { boolean: true, default: true, description: 'Disable CSS animation and transition.' },
      disableWaitAssets: { boolean: true, default: false, description: 'Disable waiting for requested assets' },
      trace: { boolean: true, default: false, description: 'Emit Chromium trace files per screenshot.' },
      silent: { boolean: true, default: false },
      verbose: { boolean: true, default: false },
      forwardConsoleLogs: {
        boolean: true,
        default: false,
        description: "Forward in-page console logs to the user's console.",
      },
      failOnStoryError: {
        boolean: true,
        default: true,
        description:
          "Fail the run if a story renders Storybook's error display instead of the story. Use --no-failOnStoryError to only warn.",
      },
      remoteFixturesDir: {
        string: true,
        default: '',
        description:
          'Directory with local copies of remote resources, laid out as <host><path>. GET requests to other hosts than Storybook are served from it.',
      },
      failOnRemoteRequest: {
        boolean: true,
        default: false,
        description: 'Fail the run if a story requests another host than Storybook and there is no fixture for it.',
      },
      allowRemoteHost: {
        array: true,
        string: true,
        default: [],
        description:
          'Host that may still be requested from the network, with a port (example.com:8080) or without (any port).',
      },
      serverCmd: { string: true, default: '', description: 'Command line to launch Storybook server.' },
      serverTimeout: { number: true, default: 60_000, description: 'Timeout [msec] for starting Storybook server.' },
      shard: {
        string: true,
        default: '1/1',
        description:
          'The sharding options for this run. In the format <shardNumber>/<totalShards>. <shardNumber> is a number between 1 and <totalShards>. <totalShards> is the total number of computers working.',
      },
      captureTimeout: { number: true, default: 5_000, description: 'Timeout [msec] for capture a story.' },
      captureMaxRetryCount: { number: true, default: 3, description: 'Number of count to retry to capture.' },
      metricsWatchRetryCount: {
        number: true,
        default: 1000,
        description: 'Number of count to retry until browser metrics stable.',
      },
      viewportDelay: {
        number: true,
        default: 300,
        description: 'Delay time [msec] between changing viewport and capturing.',
      },
      reloadAfterChangeViewport: {
        boolean: true,
        default: false,
        description: 'Whether to reload after viewport changed.',
      },
      stateChangeDelay: { number: true, default: 0, description: "Delay time [msec] after changing element's state." },
      listDevices: { boolean: true, default: false, description: 'List available device descriptors.' },
      chromiumChannel: {
        alias: 'C',
        string: true,
        default: '*',
        description: 'Channel to search local Chromium. One of "puppeteer", "canary", "stable", "*"',
      },
      chromiumPath: { string: true, default: '', description: 'Executable Chromium path.' },
      puppeteerLaunchConfig: {
        string: true,
        default: '{ "args": ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] }',
        description: 'JSON string of launch config for Puppeteer.',
      },
    })
    .example('storycap http://localhost:9009', '')
    .example('storycap http://localhost:9009 -V 1024x768 -V 320x568', '')
    .example('storycap http://localhost:9009 -i "some-kind/a-story"', '')
    .example('storycap http://example.com/your-storybook -e "**/default" -V iPad', '')
    .example('storycap --serverCmd "start-storybook -p 3000" http://localhost:3000', '');
  let storybookUrl: string;

  const argv = await setting.argv;

  if (!argv._.length) {
    storybookUrl = 'http://localhost:9001';
  } else {
    storybookUrl = `${argv._[0]}`;
  }

  const {
    outDir,
    flat,
    include,
    exclude,
    delay,
    captureStabilityStrategy,
    idleTimeoutMs,
    stableScreenshotIntervalMs,
    stableScreenshotMaxAttempts,
    stableScreenshotConsecutiveMatches,
    unstableScreenshotAttemptsDir,
    viewport,
    parallel,
    silent,
    verbose,
    forwardConsoleLogs,
    failOnStoryError,
    remoteFixturesDir,
    failOnRemoteRequest,
    allowRemoteHost,
    serverTimeout,
    serverCmd,
    shard,
    captureTimeout,
    captureMaxRetryCount,
    metricsWatchRetryCount,
    viewportDelay,
    reloadAfterChangeViewport,
    stateChangeDelay,
    disableCssAnimation,
    disableWaitAssets,
    trace,
    listDevices,
    chromiumChannel,
    chromiumPath,
    puppeteerLaunchConfig: puppeteerLaunchConfigString,
  } = argv;

  const logger = new Logger(verbose ? 'verbose' : silent ? 'silent' : 'normal');

  if (listDevices) {
    showDevices(logger);
    process.exit(0);
  }

  let puppeteerLaunchConfig: string;
  try {
    puppeteerLaunchConfig = {
      headless: process.env['STORYCAP_SHOW'] !== 'enabled',
      ...JSON.parse(puppeteerLaunchConfigString),
    };
  } catch (error) {
    logger.error(error);
    throw error;
  }

  let shardOptions: ShardOptions;
  try {
    shardOptions = parseShardOptions(shard);
  } catch (error) {
    logger.error(error);
    throw error;
  }

  const opt = {
    serverOptions: {
      storybookUrl,
      serverCmd,
      serverTimeout,
    },
    outDir,
    flat,
    include,
    exclude,
    delay,
    captureStabilityStrategy: captureStabilityStrategy as CaptureStabilityStrategy,
    idleTimeoutMs,
    stableScreenshotIntervalMs,
    stableScreenshotMaxAttempts,
    stableScreenshotConsecutiveMatches,
    unstableScreenshotAttemptsDir,
    viewports: viewport,
    parallel,
    shard: shardOptions,
    captureTimeout,
    captureMaxRetryCount,
    metricsWatchRetryCount,
    viewportDelay,
    reloadAfterChangeViewport,
    stateChangeDelay,
    disableCssAnimation,
    disableWaitAssets,
    trace,
    forwardConsoleLogs,
    failOnStoryError,
    remoteFixturesDir,
    failOnRemoteRequest,
    allowRemoteHosts: allowRemoteHost,
    chromiumChannel: chromiumChannel as ChromeChannel,
    chromiumPath,
    launchOptions: puppeteerLaunchConfig,
    logger,
  } as MainOptions;
  return opt;
}

async function cli() {
  const opt = await createOptions();
  const { logger, ...rest } = opt;

  logger.debug('Option:', rest);

  time(main(opt))
    .then(([numberOfCaptured, duration]) => {
      logger.log(
        `Screenshot was ended successfully in ${logger.color.green(duration + ' msec')} capturing ${logger.color.green(
          numberOfCaptured + '',
        )} PNGs.`,
      );
      process.exit(0);
    })
    .catch(error => {
      if (error instanceof Error) {
        logger.error(error.message);
        logger.errorStack(error.stack);
      } else {
        logger.error(error);
      }
      process.exit(1);
    });
}

cli();
