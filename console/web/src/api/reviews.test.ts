import { beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import type { ReviewRecord } from './types';
import {
  getProjectHitl,
  getReview,
  getReviews,
  markReviewItem,
  setProjectHitl,
  submitReview,
  unmarkReviewItem,
} from './endpoints';

function reviewRecord(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    schema_version: '1.0',
    review_id: 'REV-cases-20261205T101500Z-1a2b',
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    stage: 'cases',
    phase: 'A8',
    round: 1,
    previous_review_id: null,
    status: 'open',
    targets: [],
    item_hashes: {},
    marks: [],
    changed_items: [],
    created_at: '2026-12-05T10:15:00Z',
    created_by: 'local:session',
    submitted_at: null,
    submitted_by: null,
    approved_at: null,
    approved_by: null,
    cancelled_at: null,
    cancel_reason: null,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.setItem('atd-token', 't1');
});

describe('review endpoints', () => {
  it('builds the review query with all_rounds', async () => {
    let url = '';
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews', ({ request }) => {
        url = request.url;
        return HttpResponse.json({ items: [], errors: [] });
      }),
    );

    await getReviews('P1', 'RUN-1', { allRounds: true });

    expect(url).toContain('all_rounds=1');
  });

  it('includes stage and status filters', async () => {
    let url = '';
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews', ({ request }) => {
        url = request.url;
        return HttpResponse.json({ items: [], errors: [] });
      }),
    );

    await getReviews('P1', 'RUN-1', { stage: 'cases', status: 'open' });

    expect(url).toContain('stage=cases');
    expect(url).toContain('status=open');
  });

  it('reads a single review by id', async () => {
    let url = '';
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews/REV-1', ({ request }) => {
        url = request.url;
        return HttpResponse.json({ ...reviewRecord(), stale: false, active: true });
      }),
    );

    const view = await getReview('P1', 'RUN-1', 'REV-1');

    expect(url).toContain('/api/runs/P1/RUN-1/reviews/REV-1');
    expect(view.stale).toBe(false);
  });

  it('posts marks and submits the review', async () => {
    const posted: unknown[] = [];
    const submitted: string[] = [];
    server.use(
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-1/marks',
        async ({ request }) => {
          posted.push(await request.json());
          return HttpResponse.json(reviewRecord());
        },
      ),
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-1/submit',
        ({ request }) => {
          submitted.push(request.url);
          return HttpResponse.json({
            ok: true,
            review: reviewRecord({ status: 'approved' }),
          });
        },
      ),
    );

    await markReviewItem('P1', 'RUN-1', 'REV-1', {
      item_id: 'TC-001',
      note: '步骤不清',
      suggestion: '补充预期结果',
    });
    const result = await submitReview('P1', 'RUN-1', 'REV-1');

    expect(posted).toEqual([
      { item_id: 'TC-001', note: '步骤不清', suggestion: '补充预期结果' },
    ]);
    expect(submitted).toHaveLength(1);
    expect(result.review.status).toBe('approved');
  });

  it('deletes a mark for an item', async () => {
    let method = '';
    let url = '';
    server.use(
      http.delete(
        '/api/runs/P1/RUN-1/reviews/REV-1/marks/TC-001',
        ({ request }) => {
          method = request.method;
          url = request.url;
          return HttpResponse.json(reviewRecord());
        },
      ),
    );

    await unmarkReviewItem('P1', 'RUN-1', 'REV-1', 'TC-001');

    expect(method).toBe('DELETE');
    expect(url).toContain('/api/runs/P1/RUN-1/reviews/REV-1/marks/TC-001');
  });

  it('reads and writes the project hitl config', async () => {
    let body: unknown = null;
    server.use(
      http.get('/api/projects/P1/hitl', () =>
        HttpResponse.json({
          config: {
            requirement: false,
            strategy: false,
            test_points: false,
            cases: true,
          },
          exists: true,
          path: '/tmp/projects/P1/config.json',
        }),
      ),
      http.put('/api/projects/P1/hitl', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          config: {
            requirement: true,
            strategy: false,
            test_points: false,
            cases: true,
          },
        });
      }),
    );

    const read = await getProjectHitl('P1');
    const written = await setProjectHitl('P1', { requirement: true });

    expect(read.config.cases).toBe(true);
    expect(body).toEqual({ requirement: true });
    expect(written.config.requirement).toBe(true);
  });
});
