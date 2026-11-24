import { createRedirectHandler } from '../app/redirect.mjs';
import { linkStore, rateLimitStore, clickQueue } from '../lib/store.mjs';
import { loadConfig } from '../lib/config.mjs';

export const handler = createRedirectHandler({
  links: linkStore, rateLimit: rateLimitStore, queue: clickQueue, config: loadConfig(),
});
