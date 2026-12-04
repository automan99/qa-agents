import { buildServer } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = buildServer(config);
await app.listen({ host: config.host, port: config.port });
console.log(`ATD console listening on http://${config.host}:${config.port}`);
