import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ConsoleConfig } from './config.js';

export interface CapabilitiesView {
  pipelines: {
    id: string;
    description: string;
    phases: {
      id: string;
      name: string;
      agent: string;
      dependsOn: string[];
      gates: string[];
    }[];
  }[];
  skills: unknown[];
  methods: unknown[];
  agents: unknown[];
  rulesSummary: {
    total: number;
    byScope: Record<string, number>;
    byType: Record<string, number>;
  };
}

async function readYaml(path: string): Promise<Record<string, unknown>> {
  return (await parseYaml(await readFile(path, 'utf8'))) as Record<
    string,
    unknown
  >;
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

async function pipelines(config: ConsoleConfig): Promise<CapabilitiesView['pipelines']> {
  const directory = join(config.pluginRoot, 'orchestration', 'dag');
  let files: string[];
  try {
    files = (await readdir(directory)).filter((file) => file.endsWith('.yaml')).sort();
  } catch {
    return [];
  }
  const result: CapabilitiesView['pipelines'] = [];
  for (const file of files) {
    try {
      const data = await readYaml(join(directory, file));
      const nodes = Array.isArray(data.nodes) ? data.nodes : [];
      result.push({
        id: String(data.id ?? file.replace(/\.yaml$/, '')),
        description: String(data.description ?? ''),
        phases: nodes
          .filter(
            (node): node is Record<string, unknown> =>
              !!node && typeof node === 'object',
          )
          .map((node) => ({
            id: String(node.id ?? ''),
            name: String(node.name ?? ''),
            agent: String(node.agent ?? ''),
            dependsOn: Array.isArray(node.depends_on)
              ? node.depends_on.map(String)
              : [],
            gates:
              typeof node.gate_after === 'string' ? [node.gate_after] : [],
          })),
      });
    } catch {
      continue;
    }
  }
  return result;
}

async function skills(config: ConsoleConfig): Promise<unknown[]> {
  try {
    const data = await readYaml(join(config.pluginRoot, 'skills', 'registry.yaml'));
    return Array.isArray(data.skills) ? data.skills : [];
  } catch {
    return [];
  }
}

async function methods(config: ConsoleConfig): Promise<unknown[]> {
  try {
    const data = await readJson(join(config.pluginRoot, 'methods', 'catalog.json'));
    return Array.isArray(data.methods) ? data.methods : [];
  } catch {
    return [];
  }
}

async function agents(config: ConsoleConfig): Promise<unknown[]> {
  const directory = join(config.pluginRoot, 'runtime', 'profiles');
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }
  const result: unknown[] = [];
  for (const file of entries.filter((entry) => entry.endsWith('.agent.yaml')).sort()) {
    try {
      const data = await readYaml(join(directory, file));
      const agent = data.agent as Record<string, unknown> | undefined;
      if (!agent || typeof agent.id !== 'string') {
        continue;
      }
      const skillsList = (agent.skills as { required?: unknown } | undefined)
        ?.required;
      result.push({
        id: agent.id,
        name: typeof agent.name === 'string' ? agent.name : agent.id,
        role: typeof agent.role === 'string' ? agent.role : '',
        skills: Array.isArray(skillsList) ? skillsList.map(String) : [],
      });
    } catch {
      continue;
    }
  }
  return result;
}

async function rulesSummary(
  config: ConsoleConfig,
): Promise<CapabilitiesView['rulesSummary']> {
  const summary: CapabilitiesView['rulesSummary'] = {
    total: 0,
    byScope: {},
    byType: {},
  };
  for (const scope of ['global', 'domain', 'project', 'user']) {
    const directory = join(config.pluginRoot, 'rules', scope);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      continue;
    }
    for (const file of entries.filter((entry) => entry.endsWith('.yaml'))) {
      try {
        const data = await readYaml(join(directory, file));
        summary.total += 1;
        const ruleScope = typeof data.scope === 'string' ? data.scope : scope;
        const ruleType = typeof data.type === 'string' ? data.type : 'unknown';
        summary.byScope[ruleScope] = (summary.byScope[ruleScope] ?? 0) + 1;
        summary.byType[ruleType] = (summary.byType[ruleType] ?? 0) + 1;
      } catch {
        continue;
      }
    }
  }
  return summary;
}

export async function capabilitiesView(
  config: ConsoleConfig,
): Promise<CapabilitiesView> {
  return {
    pipelines: await pipelines(config),
    skills: await skills(config),
    methods: await methods(config),
    agents: await agents(config),
    rulesSummary: await rulesSummary(config),
  };
}
