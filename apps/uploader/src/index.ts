/** The uploader as a library, for the desktop app. `main.ts` is the command-line uploader. */
export { loadConfig, parseTimyAddress, type TimyAddress, type UploaderConfig } from './config.js';
export { DiskQueue } from './disk-queue.js';
export { gapText, GAP_KEEP_MS, type NumberGap, NumberWatch } from './number-watch.js';
export { TimyLink, type TimyLinkOptions } from './timy-link.js';
export { type Delivery, type FeedEvent, SOFTWARE, testImpulse, toImpulseInput, Uploader, type UploaderOptions, type UploaderStats } from './uploader.js';
