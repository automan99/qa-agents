/** 追加豁免审批审计；失败不阻断主流程。 */
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export function appendWaiverAudit(
  runDir: string,
  event: Record<string, unknown>,
): void {
  const record = { at: new Date().toISOString(), ...event };
  try {
    appendFileSync(
      join(runDir, 'waiver-approvals.jsonl'),
      `${JSON.stringify(record)}\n`,
      'utf8',
    );
  } catch {
    // Best effort: audit failure must not block approval/signing.
  }
}
