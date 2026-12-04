import type { RuleView } from './rulesStore.js';

export function checkMandatoryGuard(
  existing: RuleView | undefined,
  proposed: Record<string, unknown>,
  confirmDowngrade: boolean,
): string[] {
  if (!existing || existing.type !== 'mandatory') {
    return [];
  }
  const conflicts: string[] = [];
  if (proposed.enabled === false) {
    conflicts.push(`cannot disable mandatory rule ${existing.id}`);
  }
  if (
    typeof proposed.type === 'string' &&
    proposed.type !== 'mandatory' &&
    !confirmDowngrade
  ) {
    conflicts.push(
      `cannot downgrade mandatory rule ${existing.id} without confirmDowngrade`,
    );
  }
  return conflicts;
}
