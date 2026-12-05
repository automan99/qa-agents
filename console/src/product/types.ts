import type { ProductDirs } from '../config.js';

export interface CommitSummary {
  sha: string;
  shortSha: string;
  at: string;
  subject: string;
}

export interface ProductCaseSummary {
  id: string;
  caseCode: string | null;
  title: string;
  modulePath: string;
  caseType: string;
  priority: string;
  testMethod: string;
  status: string | null;
  tags: string[];
  file: string;
  legacy: boolean;
}

export interface ProductCaseStep {
  action: string;
  expected: string;
}

export interface ProductScriptLink {
  path: string;
  inferred: boolean;
}

export interface ProductCaseDetail extends ProductCaseSummary {
  requirement: string;
  preconditions: string[];
  steps: ProductCaseStep[];
  postconditions: string[];
  testData: unknown[];
  requirementIds: string[];
  testPointIds: string[];
  designMethod: string | null;
  demandId: string | null;
  extensionFields: Record<string, unknown>;
  raw: string;
  script: ProductScriptLink | null;
}

export interface ParsedCaseFile {
  cases: ProductCaseDetail[];
  errors: string[];
}

export interface ProductScriptSummary {
  path: string;
  size: number;
  modifiedAt: string;
  linkedCaseIds: string[];
  inferred: boolean;
}

export interface ProductScriptView extends ProductScriptSummary {
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

export type ProductFileKind = 'design' | 'keyword' | 'resource';

export interface ProductFileEntry {
  path: string;
  size: number;
  modifiedAt: string;
}

export interface ProductFileView extends ProductFileEntry {
  kind: ProductFileKind;
  text: string | null;
  binary: boolean;
  truncated: boolean;
}

export interface RequirementSummary {
  id: string;
  name: string;
  caseCount: number;
  draftCount: number | null;
  publishedCount: number | null;
  scriptCount: number;
  unlinkedScriptCount: number;
  designFileCount: number;
  hasDesign: boolean;
  lastCommit: CommitSummary | null;
  uncommitted: boolean;
  linkedRun: { projectId: string; runId: string } | null;
}

export interface RequirementDetail extends RequirementSummary {
  designFiles: ProductFileEntry[];
  cases: ProductCaseSummary[];
  scripts: ProductScriptSummary[];
  keywordFiles: ProductFileEntry[];
  resourceFiles: ProductFileEntry[];
  commits: CommitSummary[];
  linkedRuns: { projectId: string; runId: string }[];
}

export interface ProductOverview {
  productRoot: string;
  pluginRoot: string;
  productDirs: ProductDirs;
  branch: string | null;
  lastCommit: CommitSummary | null;
  gitAvailable: boolean;
  uncommittedCount: number;
  counts: {
    requirements: number;
    cases: number;
    scripts: number;
    designFiles: number;
    keywordFiles: number;
    resourceFiles: number;
  };
  requirements: RequirementSummary[];
  warnings: string[];
}
