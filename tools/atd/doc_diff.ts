/** 确定性文档差异与文本变更分类（TypeScript 版）。 */
import { pyJsonDumps, sha256Text } from './common.js';
import { sealArtifact } from './lifecycle.js';

const PY_WS = '\\s\\x1c-\\x1f\\x85';
const WHITESPACE = new RegExp(`[${PY_WS}]+`, 'g');
const BLOCK_SEPARATOR = new RegExp(`\\n[${PY_WS}]*\\n`);
const LINE_SEPARATOR = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
const STRIP = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g');

function pyStrip(text: string): string {
  return text.replace(STRIP, '');
}

function normalize(text: string): string {
  return pyStrip(text.replace(WHITESPACE, ' '));
}

function blocks(text: string): string[] {
  return text
    .split(BLOCK_SEPARATOR)
    .map((block) => pyStrip(block))
    .filter((block) => block.length > 0);
}

function section(block: string, index: number): string {
  const firstLine = pyStrip(block.split(LINE_SEPARATOR)[0] ?? '');
  if (firstLine.startsWith('#')) {
    const title = pyStrip(firstLine.replace(/^#+/, ''));
    if (title) return title;
  }
  return `block-${index + 1}`;
}

export function classifyTextChange(oldText: string, newText: string): string {
  if (oldText === newText) return 'NO_CHANGE';
  if (normalize(oldText) === normalize(newText)) return 'FORMAT_ONLY';
  return 'TEXT_CHANGE';
}

interface Opcode {
  tag: string;
  i1: number;
  i2: number;
  j1: number;
  j2: number;
}

class SequenceMatcher {
  private readonly b2j = new Map<string, number[]>();

  constructor(
    private readonly a: string[],
    private readonly b: string[],
  ) {
    this.b.forEach((item, index) => {
      const list = this.b2j.get(item);
      if (list) list.push(index);
      else this.b2j.set(item, [index]);
    });
  }

  private findLongestMatch(
    alo: number,
    ahi: number,
    blo: number,
    bhi: number,
  ): [number, number, number] {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i += 1) {
      const newj2len = new Map<number, number>();
      for (const j of this.b2j.get(this.a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    while (
      besti > alo &&
      bestj > blo &&
      this.a[besti - 1] === this.b[bestj - 1]
    ) {
      besti -= 1;
      bestj -= 1;
      bestsize += 1;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      this.a[besti + bestsize] === this.b[bestj + bestsize]
    ) {
      bestsize += 1;
    }
    return [besti, bestj, bestsize];
  }

  private matchingBlocks(): [number, number, number][] {
    const la = this.a.length;
    const lb = this.b.length;
    const queue: [number, number, number, number][] = [[0, la, 0, lb]];
    const matching: [number, number, number][] = [];
    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
      const [i, j, k] = this.findLongestMatch(alo, ahi, blo, bhi);
      if (k) {
        matching.push([i, j, k]);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    matching.push([la, lb, 0]);
    matching.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    return matching;
  }

  getOpcodes(): Opcode[] {
    let i = 0;
    let j = 0;
    const answer: Opcode[] = [];
    for (const [ai, bj, size] of this.matchingBlocks()) {
      let tag = '';
      if (i < ai && j < bj) tag = 'replace';
      else if (i < ai) tag = 'delete';
      else if (j < bj) tag = 'insert';
      if (tag) answer.push({ tag, i1: i, i2: ai, j1: j, j2: bj });
      i = ai + size;
      j = bj + size;
      if (size) answer.push({ tag: 'equal', i1: ai, i2: i, j1: bj, j2: j });
    }
    return answer;
  }
}

interface DiffChange {
  section: string;
  change_type: string;
  old: string;
  new: string;
}

function changeFor(oldBlock: string, newBlock: string, index: number): DiffChange {
  const classification = classifyTextChange(oldBlock, newBlock);
  const changeType = classification === 'FORMAT_ONLY' ? 'FORMAT_ONLY' : 'MODIFY';
  return {
    section: section(oldBlock, index),
    change_type: changeType,
    old: oldBlock,
    new: newBlock,
  };
}

export function diffDocuments(
  oldText: string,
  newText: string,
): {
  identical: boolean;
  old_hash: string;
  new_hash: string;
  changes: DiffChange[];
} {
  const oldBlocks = blocks(oldText);
  const newBlocks = blocks(newText);
  const changes: DiffChange[] = [];

  const matcher = new SequenceMatcher(oldBlocks, newBlocks);
  for (const { tag, i1, i2, j1, j2 } of matcher.getOpcodes()) {
    if (tag === 'equal') continue;
    if (tag === 'delete') {
      for (let index = i1; index < i2; index += 1) {
        const block = oldBlocks[index];
        changes.push({
          section: section(block, index),
          change_type: 'DELETE',
          old: block,
          new: '',
        });
      }
      continue;
    }
    if (tag === 'insert') {
      for (let index = j1; index < j2; index += 1) {
        const block = newBlocks[index];
        changes.push({
          section: section(block, index),
          change_type: 'ADD',
          old: '',
          new: block,
        });
      }
      continue;
    }

    const paired = Math.min(i2 - i1, j2 - j1);
    for (let offset = 0; offset < paired; offset += 1) {
      changes.push(
        changeFor(oldBlocks[i1 + offset], newBlocks[j1 + offset], i1 + offset),
      );
    }
    for (let index = i1 + paired; index < i2; index += 1) {
      const block = oldBlocks[index];
      changes.push({
        section: section(block, index),
        change_type: 'DELETE',
        old: block,
        new: '',
      });
    }
    for (let index = j1 + paired; index < j2; index += 1) {
      const block = newBlocks[index];
      changes.push({
        section: section(block, index),
        change_type: 'ADD',
        old: '',
        new: block,
      });
    }
  }

  return {
    identical: oldText === newText,
    old_hash: sha256Text(oldText),
    new_hash: sha256Text(newText),
    changes,
  };
}

export function buildDocumentDiffIr(
  oldText: string,
  newText: string,
  documentId: string,
  oldVersion: string,
  newVersion: string,
  projectId = 'UNKNOWN',
  taskId = 'UNKNOWN',
  createdAt = '1970-01-01T00:00:00Z',
): Record<string, unknown> {
  const diff = diffDocuments(oldText, newText);
  const changes = diff.changes.map((change, index) => ({
    change_id: `CHG-TXT-${String(index + 1).padStart(3, '0')}`,
    section: change.section,
    change_type: change.change_type,
    old_hash: sha256Text(change.old ?? ''),
    new_hash: sha256Text(change.new ?? ''),
    summary: '',
  }));

  return sealArtifact({
    artifact_id: `DD-IR-${documentId}`,
    artifact_type: 'document_diff_ir',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [
      { document: `${documentId}@${oldVersion}->${newVersion}` },
    ],
    created_by: 'atd-tool-plane',
    created_at: createdAt,
    version: 1,
    content_hash: sha256Text(pyJsonDumps(changes, { sortKeys: true })),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    document_id: documentId,
    old_version: oldVersion,
    new_version: newVersion,
    changes,
  });
}
