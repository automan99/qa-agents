import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import {
  getProductCase,
  getProductCases,
  getProductFile,
  getProductOverview,
  getProductRequirement,
  getProductRequirements,
  getProductScript,
} from './endpoints';

const emptyOverview = {
  productRoot: '/product',
  pluginRoot: '/plugin',
  branch: 'main',
  lastCommit: null,
  gitAvailable: true,
  uncommittedCount: 0,
  counts: {
    requirements: 0,
    cases: 0,
    scripts: 0,
    designFiles: 0,
    keywordFiles: 0,
    resourceFiles: 0,
  },
  requirements: [],
  warnings: [],
};

const requirementDetail = {
  id: '交易/订单退款',
  name: '订单退款',
  caseCount: 0,
  draftCount: null,
  publishedCount: null,
  scriptCount: 0,
  unlinkedScriptCount: 0,
  designFileCount: 0,
  hasDesign: false,
  lastCommit: null,
  uncommitted: false,
  linkedRun: null,
  designFiles: [],
  cases: [],
  scripts: [],
  keywordFiles: [],
  resourceFiles: [],
  commits: [],
  linkedRuns: [],
};

describe('product API', () => {
  it('loads the overview and requirement list', async () => {
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(emptyOverview)),
      http.get('/api/product/requirements', () =>
        HttpResponse.json({ items: [] }),
      ),
    );
    const data = await getProductOverview();
    expect(data.productRoot).toBe('/product');
    expect(data.branch).toBe('main');
    const list = await getProductRequirements();
    expect(list.items).toEqual([]);
  });

  it('encodes Chinese requirement paths and file names', async () => {
    const seen: string[] = [];
    server.use(
      http.get('/api/product/requirement', ({ request }) => {
        seen.push(request.url);
        return HttpResponse.json(requirementDetail);
      }),
    );
    await getProductRequirement('交易/订单退款');
    expect(seen[0]).toContain(
      'path=%E4%BA%A4%E6%98%93%2F%E8%AE%A2%E5%8D%95%E9%80%80%E6%AC%BE',
    );
  });

  it('loads a case with file and id query params', async () => {
    server.use(
      http.get('/api/product/case', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('requirement')).toBe('交易/订单退款');
        expect(url.searchParams.get('file')).toBe(
          'cases/交易/订单退款/cases.yaml',
        );
        expect(url.searchParams.get('id')).toBe('TC-RF-001');
        return HttpResponse.json({
          id: 'TC-RF-001',
          caseCode: 'TC-RF-001',
          title: '退款',
          modulePath: '退款流程',
          caseType: '功能用例',
          priority: 'Level1',
          testMethod: '—',
          status: null,
          tags: [],
          file: 'cases/交易/订单退款/cases.yaml',
          legacy: false,
          requirement: '交易/订单退款',
          preconditions: [],
          steps: [],
          postconditions: [],
          testData: [],
          requirementIds: [],
          testPointIds: [],
          designMethod: null,
          demandId: null,
          extensionFields: {},
          raw: '',
          script: null,
        });
      }),
    );
    const detail = await getProductCase(
      '交易/订单退款',
      'cases/交易/订单退款/cases.yaml',
      'TC-RF-001',
    );
    expect(detail.id).toBe('TC-RF-001');
  });

  it('omits the requirement param when listing all cases', async () => {
    const seen: string[] = [];
    server.use(
      http.get('/api/product/cases', ({ request }) => {
        seen.push(request.url);
        return HttpResponse.json({ items: [], warnings: [] });
      }),
    );
    await getProductCases();
    expect(seen[0]).not.toContain('requirement=');
    await getProductCases('交易/订单退款');
    expect(seen[1]).toContain('requirement=');
  });

  it('loads scripts and product files', async () => {
    server.use(
      http.get('/api/product/script', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('file')).toBe(
          'cases/交易/订单退款/test_TC_RF_001.py',
        );
        return HttpResponse.json({
          path: 'cases/交易/订单退款/test_TC_RF_001.py',
          size: 10,
          modifiedAt: '2026-12-05T00:00:00Z',
          linkedCaseIds: ['TC-RF-001'],
          inferred: true,
          text: 'def test_refund():\n',
          binary: false,
          truncated: false,
        });
      }),
      http.get('/api/product/file', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('kind')).toBe('design');
        expect(url.searchParams.get('path')).toBe(
          'specs/交易/订单退款/design.md',
        );
        return HttpResponse.json({
          path: 'specs/交易/订单退款/design.md',
          size: 12,
          modifiedAt: '2026-12-05T00:00:00Z',
          kind: 'design',
          text: '# 退款设计\n',
          binary: false,
          truncated: false,
        });
      }),
    );
    const script = await getProductScript(
      '交易/订单退款',
      'cases/交易/订单退款/test_TC_RF_001.py',
    );
    expect(script.linkedCaseIds).toEqual(['TC-RF-001']);
    const file = await getProductFile(
      'design',
      'specs/交易/订单退款/design.md',
    );
    expect(file.kind).toBe('design');
  });
});
