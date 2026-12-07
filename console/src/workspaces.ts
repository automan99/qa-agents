import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';

export interface WorkspaceEntry {
  id: string;
  name: string;
  productRoot: string;
  addedAt: string;
}

export interface WorkspaceItemView extends WorkspaceEntry {
  active: boolean;
}

export interface WorkspaceListView {
  items: WorkspaceItemView[];
  activeId: string | null;
}

export interface WorkspaceManagerOptions {
  storePath?: string | null;
  rulesOverlayOverride?: string | null;
}

export interface StoredWorkspaceFile {
  version: 1;
  activeId: string | null;
  items: WorkspaceEntry[];
}

function entryName(productRoot: string): string {
  return basename(productRoot) || productRoot;
}

function makeEntry(productRoot: string, now = new Date()): WorkspaceEntry {
  return {
    id: productRoot,
    name: entryName(productRoot),
    productRoot,
    addedAt: now.toISOString(),
  };
}

function isWorkspaceEntry(value: unknown): value is WorkspaceEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    typeof record.name === 'string' &&
    record.name.length > 0 &&
    typeof record.productRoot === 'string' &&
    record.productRoot.length > 0 &&
    typeof record.addedAt === 'string'
  );
}

async function launchProductRoot(productRoot: string): Promise<string> {
  const resolved = resolve(productRoot);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

async function normalizeWorkspaceDir(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new HttpError(400, 'invalid_path', '工作区路径不能为空');
  }
  const value = raw.trim();
  if (!isAbsolute(value)) {
    throw new HttpError(400, 'invalid_path', '工作区路径必须是绝对路径');
  }
  let real: string;
  try {
    real = await realpath(value);
  } catch {
    throw new HttpError(404, 'workspace_not_found', '工作区目录不存在');
  }
  const info = await stat(real);
  if (!info.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', '工作区路径必须是目录');
  }
  return basename(real) === '.atd' ? dirname(real) : real;
}

export class WorkspaceManager {
  private readonly config: ConsoleConfig;
  private readonly storePath: string | null;
  private readonly rulesOverlayOverride: string | null;
  private entries: WorkspaceEntry[] = [];
  private activeId: string | null = null;
  private loaded: Promise<void> | null = null;

  constructor(config: ConsoleConfig, options: WorkspaceManagerOptions = {}) {
    this.config = config;
    this.storePath = options.storePath ?? null;
    this.rulesOverlayOverride = options.rulesOverlayOverride ?? null;
  }

  private ensureLoaded(): Promise<void> {
    if (this.loaded === null) {
      this.loaded = this.load();
    }
    return this.loaded;
  }

  private async load(): Promise<void> {
    const launch = await launchProductRoot(this.config.productRoot);
    const stored = await this.readStore();
    this.entries = stored?.items ?? [];
    if (!this.entries.some((entry) => entry.productRoot === launch)) {
      this.entries.push(makeEntry(launch));
    }
    this.activeId = launch;
    await this.persist();
  }

  private async readStore(): Promise<StoredWorkspaceFile | null> {
    if (this.storePath === null) {
      return null;
    }
    try {
      const data = JSON.parse(await readFile(this.storePath, 'utf8')) as unknown;
      if (typeof data !== 'object' || data === null) {
        return null;
      }
      const record = data as Record<string, unknown>;
      if (!Array.isArray(record.items)) {
        return null;
      }
      const items = record.items.filter(isWorkspaceEntry);
      return {
        version: 1,
        activeId: typeof record.activeId === 'string' ? record.activeId : null,
        items,
      };
    } catch {
      return null;
    }
  }

  private async persist(): Promise<void> {
    if (this.storePath === null) {
      return;
    }
    await mkdir(dirname(this.storePath), { recursive: true });
    const data: StoredWorkspaceFile = {
      version: 1,
      activeId: this.activeId,
      items: this.entries,
    };
    await writeFile(this.storePath, `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  private apply(productRoot: string): void {
    this.config.productRoot = productRoot;
    this.config.root = join(productRoot, '.atd');
    this.config.rulesOverlay =
      this.rulesOverlayOverride ?? join(productRoot, 'rules');
  }

  private activateEntry(entry: WorkspaceEntry): void {
    this.activeId = entry.id;
    this.apply(entry.productRoot);
  }

  list(): Promise<WorkspaceListView> {
    return this.ensureLoaded().then(() => this.view());
  }

  async productRoots(): Promise<string[]> {
    await this.ensureLoaded();
    return this.entries.map((entry) => entry.productRoot);
  }

  async add(rawPath: unknown): Promise<WorkspaceListView> {
    await this.ensureLoaded();
    const productRoot = await normalizeWorkspaceDir(rawPath);
    let entry = this.entries.find(
      (candidate) => candidate.productRoot === productRoot,
    );
    if (entry === undefined) {
      entry = makeEntry(productRoot);
      this.entries.push(entry);
    }
    this.activateEntry(entry);
    await this.persist();
    return this.view();
  }

  async activate(id: unknown): Promise<WorkspaceListView> {
    await this.ensureLoaded();
    if (typeof id !== 'string' || id === '') {
      throw new HttpError(400, 'invalid_request', '工作区 id 不能为空');
    }
    const entry = this.entries.find((candidate) => candidate.id === id);
    if (entry === undefined) {
      throw new HttpError(404, 'workspace_not_found', '工作区不存在');
    }
    const real = await launchProductRoot(entry.productRoot);
    try {
      const info = await stat(real);
      if (!info.isDirectory()) {
        throw new Error('not a directory');
      }
    } catch {
      throw new HttpError(404, 'workspace_missing', '工作区目录不存在');
    }
    this.activateEntry(entry);
    await this.persist();
    return this.view();
  }

  private view(): WorkspaceListView {
    return {
      items: this.entries.map((entry) => ({
        ...entry,
        active: entry.id === this.activeId,
      })),
      activeId: this.activeId,
    };
  }
}
