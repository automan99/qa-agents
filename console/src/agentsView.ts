import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import type { RunStatus } from './toolPlane.js';

export interface AgentView {
  phase: string;
  agentId: string;
  name: string;
  role: string;
  status: string;
  startedAt?: string;
  finishedAt?: string;
  currentTask?: string;
  module?: string;
  modulesTotal?: number;
  modulesFinished?: number;
  skills: string[];
  ruleScopes: string[];
  outputs: string[];
}

interface DagNode {
  id: string;
  agent: string;
  outputs: string[];
  fanOut?: string;
}

interface Profile {
  name: string;
  role: string;
  skills: string[];
  ruleScopes: string[];
}

interface RunEvent {
  event?: string;
  phase?: string;
  module?: string;
  message?: string;
  [key: string]: unknown;
}

async function readDag(
  config: ConsoleConfig,
  dagName: string,
): Promise<DagNode[]> {
  const file = join(config.pluginRoot, 'orchestration', 'dag', `${dagName}.yaml`);
  let data: unknown;
  try {
    data = parseYaml(await readFile(file, 'utf8'));
  } catch {
    throw new HttpError(422, 'dag_unavailable', `cannot read DAG: ${dagName}`);
  }
  const nodes = (data as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) {
    return [];
  }
  return nodes
    .filter((node): node is Record<string, unknown> => !!node && typeof node === 'object')
    .map((node) => ({
      id: String(node.id ?? ''),
      agent: String(node.agent ?? ''),
      outputs: Array.isArray(node.outputs) ? node.outputs.map(String) : [],
      fanOut: typeof node.fan_out === 'string' ? node.fan_out : undefined,
    }));
}

async function readProfiles(config: ConsoleConfig): Promise<Map<string, Profile>> {
  const directory = join(config.pluginRoot, 'runtime', 'profiles');
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return new Map();
  }
  const profiles = new Map<string, Profile>();
  for (const name of entries.filter((entry) => entry.endsWith('.agent.yaml'))) {
    try {
      const data = parseYaml(
        await readFile(join(directory, name), 'utf8'),
      ) as { agent?: Record<string, unknown> };
      const agent = data.agent;
      if (!agent || typeof agent.id !== 'string') {
        continue;
      }
      const skills = (agent.skills as { required?: unknown } | undefined)
        ?.required;
      const scopes = (agent.rules as { scopes?: unknown } | undefined)?.scopes;
      profiles.set(agent.id, {
        name: typeof agent.name === 'string' ? agent.name : agent.id,
        role: typeof agent.role === 'string' ? agent.role : '',
        skills: Array.isArray(skills) ? skills.map(String) : [],
        ruleScopes: Array.isArray(scopes) ? scopes.map(String) : [],
      });
    } catch {
      continue;
    }
  }
  return profiles;
}

async function readEvents(runDir: string): Promise<RunEvent[]> {
  let text: string;
  try {
    text = await readFile(join(runDir, 'logs', 'audit.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const events: RunEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const event: unknown = JSON.parse(trimmed);
      if (event && typeof event === 'object') {
        events.push(event as RunEvent);
      }
    } catch {
      continue;
    }
  }
  return events;
}

async function readJsonOptional(
  path: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const data: unknown = JSON.parse(await readFile(path, 'utf8'));
    return data && typeof data === 'object'
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export async function agentsView(
  config: ConsoleConfig,
  runDir: string,
  status: RunStatus,
): Promise<{ items: AgentView[] }> {
  const nodes = await readDag(config, status.dag);
  const profiles = await readProfiles(config);
  const events = await readEvents(runDir);
  const plan = await readJsonOptional(join(runDir, 'artifacts', 'module-plan.json'));
  const progress = await readJsonOptional(
    join(runDir, 'artifacts', 'module-progress.json'),
  );
  const planModules =
    plan && plan.modules && typeof plan.modules === 'object'
      ? Object.keys(plan.modules as Record<string, unknown>)
      : [];
  const progressModules =
    progress && progress.modules && typeof progress.modules === 'object'
      ? (progress.modules as Record<string, { status?: string }>)
      : {};

  const items = nodes.map((node): AgentView => {
    const profile = profiles.get(node.agent);
    const phaseInfo = status.phases[node.id] ?? { status: 'pending' };
    const phaseEvents = events.filter((event) => event.phase === node.id);
    const lastMessage = [...phaseEvents]
      .reverse()
      .find((event) => typeof event.message === 'string' && event.message);
    const started = phaseEvents
      .filter((event) => event.event === 'module_started' && typeof event.module === 'string')
      .map((event) => event.module as string);
    const finished = new Set(
      phaseEvents
        .filter((event) => event.event === 'module_finished' && typeof event.module === 'string')
        .map((event) => event.module as string),
    );
    const runningByEvent = [...started].reverse().find((module) => !finished.has(module));
    const runningByProgress = Object.entries(progressModules)
      .filter(([, value]) => value?.status === 'running')
      .map(([module]) => module)
      .pop();
    const byModule = node.fanOut === 'by_module';
    const moduleName = byModule ? runningByEvent ?? runningByProgress : undefined;
    const currentTask = lastMessage
      ? String(lastMessage.message)
      : byModule && moduleName
        ? `module ${moduleName}`
        : undefined;
    return {
      phase: node.id,
      agentId: node.agent,
      name: profile?.name ?? node.agent,
      role: profile?.role ?? '',
      status: phaseInfo.status ?? 'pending',
      startedAt: phaseInfo.started_at,
      finishedAt: phaseInfo.finished_at,
      currentTask,
      module: moduleName,
      modulesTotal: byModule ? planModules.length : undefined,
      modulesFinished: byModule
        ? Object.values(progressModules).filter((value) => value?.status === 'passed')
            .length
        : undefined,
      skills: profile?.skills ?? [],
      ruleScopes: profile?.ruleScopes ?? [],
      outputs: node.outputs,
    };
  });
  return { items };
}
