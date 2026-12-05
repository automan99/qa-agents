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
