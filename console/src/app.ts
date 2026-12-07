import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsoleConfig } from './config.js';
import { authHook } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { createOAuthClient, type OAuthClient } from './oauth.js';
import { healthRoutes } from './routes/health.js';
import { runRoutes } from './routes/runs.js';
import { decisionRoutes } from './routes/decisions.js';
import { reviewRoutes } from './routes/reviews.js';
import { artifactRoutes } from './routes/artifacts.js';
import { reportRoutes } from './routes/reports.js';
import { viewRoutes } from './routes/views.js';
import { agentRoutes } from './routes/agents.js';
import { capabilityRoutes } from './routes/capabilities.js';
import { ruleRoutes } from './routes/rules.js';
import { eventRoutes } from './routes/events.js';
import { settingsRoutes } from './routes/settings.js';
import { productRoutes } from './routes/product.js';
import { workbenchRoutes } from './routes/workbench.js';
import { waiverRoutes } from './routes/waivers.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { WorkspaceManager } from './workspaces.js';
import { HttpError } from './errors.js';
import { SessionStore } from './sessions.js';
import { KeyedLock } from './keyedLock.js';
import { GateWatcher } from './gateWatcher.js';
import { WaiverApprovalStore } from './waiverApprovals.js';
import { WaiverLinkStore } from './waiverLinks.js';
import { WaiverService } from './waiverService.js';
import {
  createWaiverToolInvoker,
  type WaiverToolInvoker,
} from './toolPlane.js';
import { waiverLinkRoutes } from './routes/waiverLinks.js';

export interface BuildServerOptions {
  workspaceStorePath?: string | null;
  rulesOverlayOverride?: string | null;
  sessions?: SessionStore;
  oauthClient?: OAuthClient | null;
  waiverInvoke?: WaiverToolInvoker;
  gateWatcher?: GateWatcher;
}

export function buildServer(
  config: ConsoleConfig,
  options: BuildServerOptions = {},
): FastifyInstance {
  const workspaces = new WorkspaceManager(config, {
    storePath: options.workspaceStorePath ?? null,
    rulesOverlayOverride: options.rulesOverlayOverride ?? null,
  });
  const sessions = options.sessions ?? new SessionStore();
  const links = new WaiverLinkStore(config.stateDir);
  const approvals = new WaiverApprovalStore(config.stateDir);
  const waiverInvoke =
    options.waiverInvoke ?? createWaiverToolInvoker(config);
  const waiverLock = new KeyedLock();
  const gateWatcher =
    options.gateWatcher ??
    new GateWatcher({
      config,
      invoke: waiverInvoke,
      lock: waiverLock,
    });
  const waiverService = new WaiverService({
    config,
    links,
    approvals,
    lock: waiverLock,
    invoke: waiverInvoke,
    onSigned: (runDir) => gateWatcher.register(runDir),
  });
  const app = Fastify({ logger: false, trustProxy: config.trustProxy });
  app.addHook('preHandler', authHook(config, sessions));
  gateWatcher.start();
  app.addHook('onClose', async () => {
    gateWatcher.stopAll();
  });
  app.register(async (instance) => {
    await authRoutes(
      instance,
      config,
      sessions,
      options.oauthClient ??
        (config.oauth ? createOAuthClient(config.oauth) : null),
    );
  });
  app.register(healthRoutes);
  app.register(async (instance) => {
    await runRoutes(instance, config);
  });
  app.register(async (instance) => {
    await decisionRoutes(instance, config);
  });
  app.register(async (instance) => {
    await reviewRoutes(instance, config);
  });
  app.register(async (instance) => {
    await artifactRoutes(instance, config);
  });
  app.register(async (instance) => {
    await reportRoutes(instance, config);
  });
  app.register(async (instance) => {
    await viewRoutes(instance, config);
  });
  app.register(async (instance) => {
    await agentRoutes(instance, config);
  });
  app.register(async (instance) => {
    await capabilityRoutes(instance, config);
  });
  app.register(async (instance) => {
    await ruleRoutes(instance, config);
  });
  app.register(async (instance) => {
    await eventRoutes(instance, config);
  });
  app.register(async (instance) => {
    await settingsRoutes(instance, config);
  });
  app.register(async (instance) => {
    await productRoutes(instance, config);
  });
  app.register(async (instance) => {
    await workbenchRoutes(instance, config);
  });
  app.register(async (instance) => {
    await waiverRoutes(instance, config, { service: waiverService });
  });
  app.register(async (instance) => {
    await waiverLinkRoutes(instance, {
      config,
      workspaces,
      links,
      approvals,
      service: waiverService,
      invoke: waiverInvoke,
    });
  });
  app.register(async (instance) => {
    await workspaceRoutes(instance, config, workspaces);
  });
  if (existsSync(config.webRoot)) {
    app.register(fastifyStatic, {
      root: config.webRoot,
      prefix: '/',
      wildcard: false,
    });
  }
  app.setNotFoundHandler((request, reply) => {
    const path = request.raw.url?.split('?')[0] ?? '';
    if (
      request.method === 'GET' &&
      !(path === '/api' || path.startsWith('/api/')) &&
      existsSync(join(config.webRoot, 'index.html'))
    ) {
      return reply.sendFile('index.html');
    }
    return reply
      .status(404)
      .send({ error: 'not_found', message: 'route not found' });
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply
        .status(error.statusCode)
        .send({
          error: error.code,
          message: error.message,
          ...(error.details ?? {}),
        });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return reply.status(status).send({
        error: 'invalid_request',
        message: error instanceof Error ? error.message : 'invalid request',
      });
    }
    return reply
      .status(500)
      .send({ error: 'internal', message: 'internal error' });
  });
  return app;
}
