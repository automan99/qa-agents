export interface AgentSummary {
  id: string;
  name: string;
  role: string;
  skills: string[];
}

export interface SkillSummary {
  id: string;
  category: string;
  status: string;
  phases: string[];
  description: string;
  methods: string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function readAgents(items: unknown[]): AgentSummary[] {
  const agents: AgentSummary[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const id = asString(record.id);
    if (!id) {
      continue;
    }
    agents.push({
      id,
      name: asString(record.name) || id,
      role: asString(record.role),
      skills: asStringList(record.skills),
    });
  }
  return agents;
}

export function readSkills(items: unknown[]): SkillSummary[] {
  const skills: SkillSummary[] = [];
  for (const item of items) {
    const record = asRecord(item);
    const id = asString(record.id);
    if (!id) {
      continue;
    }
    skills.push({
      id,
      category: asString(record.category),
      status: asString(record.status),
      phases: asStringList(record.applicable_phases),
      description: asString(record.description),
      methods: asStringList(record.depends_on_methods),
    });
  }
  return skills;
}
