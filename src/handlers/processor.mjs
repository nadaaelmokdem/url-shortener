import { createProcessor } from '../app/processor.mjs';
import { linkStore, clickStore } from '../lib/store.mjs';
import { loadConfig } from '../lib/config.mjs';
import { liveNotifier } from '../lib/live.mjs';

export const handler = createProcessor({ links: linkStore, clicks: clickStore, config: loadConfig(), live: liveNotifier });
