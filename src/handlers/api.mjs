import { createApiHandler } from '../app/api.mjs';
import { linkStore, clickStore, rateLimitStore } from '../lib/store.mjs';
import { loadConfig } from '../lib/config.mjs';

export const handler = createApiHandler({
  links: linkStore, clicks: clickStore, rateLimit: rateLimitStore, config: loadConfig(),
});
