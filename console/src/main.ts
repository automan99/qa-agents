import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './app.js';
import { parseArgs } from './args.js';
import { loadConfig } from './config.js';
import {
  removeInstanceFile,
  writeInstanceFile,
} from './instance.js';

const args = parseArgs(process.argv.slice(2));
const config = loadConfig({
  root: args.root,
  port: args.port,
  token: args.token,
  host: args.host,
  webRoot: args.webRoot,
  rulesOverlay: args.rulesRoot,
  productDirs: args.productDirs,
});
const app = buildServer(config, {
  workspaceStorePath:
    process.env.ATD_CONSOLE_WORKSPACES ??
    join(homedir(), '.atd-console', 'workspaces.json'),
  rulesOverlayOverride: args.rulesRoot ?? null,
});
await app.listen({ host: config.host, port: config.port });

const address = app.server.address();
const port =
  address && typeof address === 'object' ? address.port : config.port;

if (args.writeInstance) {
  await writeInstanceFile(config.root, {
    port,
    token: config.token,
    pid: process.pid,
    started_at: new Date().toISOString(),
  });
}

console.log(
  `ATD console listening on http://${config.host}:${port}/ ` +
    `(auth: ${config.authMode}` +
    (config.publicUrl ? `, public: ${config.publicUrl}` : '') +
    ')',
);

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  if (args.writeInstance) {
    await removeInstanceFile(config.root, process.pid);
  }
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
