import { HttpError } from '../errors.js';

export interface TestCaseView {
  caseId: string;
  title: string;
  module: string;
  priority: string;
  testType: string;
  designMethod: string;
  preconditions: string[];
  testData: unknown[];
  steps: string[];
  expectedResults: string[];
  coverageDimensions: string[];
  interfaceRefs: unknown[];
  requirementIds: string[];
  testPointIds: string[];
  riskLevel?: string;
  version: number;
  changeStatus: string;
  status: string;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function testCasesView(
  data: Record<string, unknown>,
): { kind: 'test_cases'; items: TestCaseView[] } {
  const raw = data.test_cases;
  if (!Array.isArray(raw)) {
    throw new HttpError(
      422,
      'invalid_artifact',
      'test_case_ir.test_cases must be an array',
    );
  }
  const items = raw.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new HttpError(422, 'invalid_artifact', 'invalid test case entry');
    }
    const testCase = entry as Record<string, unknown>;
    return {
      caseId: str(testCase.case_id),
      title: str(testCase.title),
      module: str(testCase.module),
      priority: str(testCase.priority),
      testType: str(testCase.test_type),
      designMethod: str(testCase.design_method),
      preconditions: asArray(testCase.preconditions).map(String),
      testData: asArray(testCase.test_data),
      steps: asArray(testCase.steps).map(String),
      expectedResults: asArray(testCase.expected_results).map(String),
      coverageDimensions: asArray(testCase.coverage_dimensions).map(String),
      interfaceRefs: asArray(testCase.interface_refs),
      requirementIds: asArray(testCase.requirement_ids).map(String),
      testPointIds: asArray(testCase.test_point_ids).map(String),
      riskLevel:
        typeof testCase.risk_level === 'string' ? testCase.risk_level : undefined,
      version: typeof testCase.version === 'number' ? testCase.version : 0,
      changeStatus: str(testCase.change_status),
      status: str(testCase.status),
    };
  });
  return { kind: 'test_cases', items };
}
