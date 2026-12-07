import type { FastifyInstance } from 'fastify';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { listRunReports, readRunReport, type ReportKind } from '../reports.js';
import { runDirFor } from './artifacts.js';

function parseReportKind(value: string): ReportKind {
  if (value === 'design' || value === 'automation') {
    return value;
  }
  throw new HttpError(400, 'invalid_report_kind', `invalid report kind: ${value}`);
}

export async function reportRoutes(
  app: FastifyInstance,
  config: ConsoleConfig,
): Promise<void> {
  app.get('/api/runs/:projectId/:runId/reports', async (request) => {
    const { projectId, runId } = request.params as {
      projectId: string;
      runId: string;
    };
    const runDir = await runDirFor(config, projectId, runId);
    return { items: await listRunReports(runDir) };
  });

  app.get('/api/runs/:projectId/:runId/reports/:kind', async (request) => {
    const { projectId, runId, kind } = request.params as {
      projectId: string;
      runId: string;
      kind: string;
    };
    const reportKind = parseReportKind(kind);
    const runDir = await runDirFor(config, projectId, runId);
    const report = await readRunReport(runDir, reportKind);
    if (report === null) {
      throw new HttpError(
        404,
        'report_not_expected',
        `report not expected for this run: ${reportKind}`,
      );
    }
    return report;
  });
}
