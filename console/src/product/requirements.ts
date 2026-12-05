import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { listCaseRequirementIds, listCases } from './cases.js';
import {
  listDesignFiles,
  listKeywordFiles,
  listResourceFiles,
} from './files.js';
import {
  gitBranch,
  gitChangedFiles,
  gitLastCommit,
  gitLog,
} from './git.js';
import { normalizeProductRelative } from './paths.js';
import { listScripts } from './scripts.js';
import type {
  ProductCaseSummary,
  ProductFileEntry,
  ProductOverview,
  ProductScriptSummary,
  RequirementDetail,
  RequirementSummary,
} from './types.js';
import { productPathExists, walkFiles } from './walk.js';

export async function listRequirementIds(
  config: ConsoleConfig,
): Promise<string[]> {
  const ids = new Set(await listCaseRequirementIds(config));
  const prefix = `${config.productDirs.specs}/`;
  const specFiles = await walkFiles(
    config.productRoot,
    config.productDirs.specs,
  );
  for (const file of specFiles) {
    const withoutPrefix = file.path.startsWith(prefix)
      ? file.path.slice(prefix.length)
      : file.path;
    const directory = withoutPrefix.split('/').slice(0, -1).join('/');
    if (directory !== '') {
      ids.add(directory);
    }
  }
  return [...ids].sort((left, right) => left.localeCompare(right, 'zh-CN'));
}

function matchesPrefix(path: string, prefixes: string[]): boolean {
  return prefixes.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

interface RequirementRead {
  summary: RequirementSummary;
  cases: ProductCaseSummary[];
  scripts: ProductScriptSummary[];
  designFiles: ProductFileEntry[];
  warnings: string[];
}

function requirementPaths(config: ConsoleConfig, id: string): string[] {
  return [
    `${config.productDirs.cases}/${id}`,
    `${config.productDirs.specs}/${id}`,
  ];
}

async function readRequirement(
  config: ConsoleConfig,
  id: string,
  changedPaths?: string[],
): Promise<RequirementRead> {
  const caseResult = await listCases(config, id);
  const scripts = await listScripts(config, id);
  const designFiles = await listDesignFiles(config, id);
  const paths = requirementPaths(config, id);

  let uncommitted: boolean;
  if (changedPaths !== undefined) {
    uncommitted = changedPaths.some((path) => matchesPrefix(path, paths));
  } else {
    const changes = await gitChangedFiles(config.productRoot, paths);
    uncommitted = changes.paths.length > 0;
  }

  const lastCommit = await gitLastCommit(config.productRoot, paths);
  const summary: RequirementSummary = {
    id,
    name: id.split('/').pop() ?? id,
    caseCount: caseResult.items.length,
    draftCount: null,
    publishedCount: null,
    scriptCount: scripts.length,
    unlinkedScriptCount: scripts.filter(
      (item) => item.linkedCaseIds.length === 0,
    ).length,
    designFileCount: designFiles.length,
    hasDesign: designFiles.length > 0,
    lastCommit,
    uncommitted,
    linkedRun: null,
  };
  return {
    summary,
    cases: caseResult.items,
    scripts,
    designFiles,
    warnings: caseResult.warnings,
  };
}

export async function listRequirements(
  config: ConsoleConfig,
  changedPaths?: string[],
): Promise<{ items: RequirementSummary[]; warnings: string[] }> {
  const ids = await listRequirementIds(config);
  const items: RequirementSummary[] = [];
  const warnings: string[] = [];
  for (const id of ids) {
    const read = await readRequirement(config, id, changedPaths);
    items.push(read.summary);
    warnings.push(...read.warnings);
  }
  return { items, warnings };
}

export async function getRequirement(
  config: ConsoleConfig,
  id: string,
): Promise<RequirementDetail> {
  const normalized = normalizeProductRelative(id);
  const ids = await listRequirementIds(config);
  if (!ids.includes(normalized)) {
    throw new HttpError(
      404,
      'requirement_not_found',
      `requirement not found: ${id}`,
    );
  }
  const read = await readRequirement(config, normalized);
  const paths = requirementPaths(config, normalized);
  const keywordFiles = await listKeywordFiles(config);
  const resourceFiles = await listResourceFiles(config);
  const commits = await gitLog(config.productRoot, paths, 20);
  return {
    ...read.summary,
    designFiles: read.designFiles,
    cases: read.cases,
    scripts: read.scripts,
    keywordFiles,
    resourceFiles,
    commits,
    linkedRuns: [],
  };
}

export async function productOverview(
  config: ConsoleConfig,
): Promise<ProductOverview> {
  const warnings: string[] = [];
  const existing: string[] = [];
  for (const dir of Object.values(config.productDirs)) {
    if (await productPathExists(config.productRoot, dir)) {
      existing.push(dir);
    } else {
      warnings.push(`缺少产品目录 ${dir}/`);
    }
  }

  const branch = await gitBranch(config.productRoot);
  if (!branch.available) {
    warnings.push(`git 不可用：${branch.error ?? 'unknown'}`);
  }
  const lastCommit = await gitLastCommit(config.productRoot, []);
  const changed = await gitChangedFiles(
    config.productRoot,
    Object.values(config.productDirs),
  );

  const listed = await listRequirements(config, changed.paths);
  warnings.push(...listed.warnings);

  const keywordFiles = await listKeywordFiles(config);
  const resourceFiles = await listResourceFiles(config);

  return {
    productRoot: config.productRoot,
    pluginRoot: config.pluginRoot,
    productDirs: config.productDirs,
    branch: branch.branch,
    lastCommit,
    gitAvailable: branch.available,
    uncommittedCount: changed.paths.length,
    counts: {
      requirements: listed.items.length,
      cases: listed.items.reduce((total, item) => total + item.caseCount, 0),
      scripts: listed.items.reduce((total, item) => total + item.scriptCount, 0),
      designFiles: listed.items.reduce(
        (total, item) => total + item.designFileCount,
        0,
      ),
      keywordFiles: keywordFiles.length,
      resourceFiles: resourceFiles.length,
    },
    requirements: listed.items,
    warnings,
  };
}
