import { createWsHandler } from '../app/ws.mjs';
import { connectionStore } from '../lib/live.mjs';
import { createCognitoVerifier } from '../lib/jwt.mjs';
import { loadConfig } from '../lib/config.mjs';

const verifyToken = createCognitoVerifier({
  region: process.env.AWS_REGION,
  userPoolId: process.env.USER_POOL_ID,
  clientId: process.env.USER_POOL_CLIENT_ID,
});

export const handler = createWsHandler({ connections: connectionStore, verifyToken, config: loadConfig() });
