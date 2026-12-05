/** 确定性 Document IR 与 Interface IR 构建器（TypeScript 版）。 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { basename, delimiter, extname, join } from 'node:path';
import { inflateSync } from 'node:zlib';

import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import { parse as parseYaml } from 'yaml';
import * as XLSX from 'xlsx';

import {
  isDict,
  pyJsonDumps,
  sha256File,
  sha256Text,
  slugifyIdentifier,
  ValueError,
} from './common.js';
import { sealArtifact } from './lifecycle.js';
import { redactText, type RedactionFinding, type RedactionPattern } from './redaction.js';

export const HTTP_METHODS: Record<string, string> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  head: 'HEAD',
  options: 'OPTIONS',
};

export const SUFFIX_FORMATS: Record<string, string> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.text': 'text',
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
};

type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------ */
/* XML 辅助                                                            */
/* ------------------------------------------------------------------ */

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

interface XmlText {
  text: string;
}

type XmlNode = XmlElement | XmlText;

function isXmlElement(node: XmlNode): node is XmlElement {
  return (node as XmlElement).tag !== undefined;
}

function localName(tag: string): string {
  const brace = tag.lastIndexOf('}');
  if (brace >= 0) return tag.slice(brace + 1);
  const colon = tag.lastIndexOf(':');
  if (colon >= 0) return tag.slice(colon + 1);
  return tag;
}

function convertNodes(raw: unknown): XmlNode[] {
  if (!Array.isArray(raw)) return [];
  const out: XmlNode[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as JsonObject;
    const text = record['#text'];
    if (typeof text === 'string') {
      out.push({ text });
      continue;
    }
    const keys = Object.keys(record).filter(
      (key) => key !== '#text' && key !== '#comment' && key !== ':@',
    );
    if (keys.length === 0) continue;
    const tag = keys[0];
    const attrsRaw = record[':@'];
    const attrs: Record<string, string> = {};
    if (typeof attrsRaw === 'object' && attrsRaw !== null) {
      for (const [key, value] of Object.entries(attrsRaw)) {
        attrs[key] = String(value);
      }
    }
    out.push({ tag, attrs, children: convertNodes(record[tag]) });
  }
  return out;
}

function parseXml(source: string | Uint8Array): XmlNode[] {
  const text =
    typeof source === 'string'
      ? source
      : new TextDecoder('utf-8').decode(source);
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
  });
  const parsed: unknown = parser.parse(text);
  return convertNodes(parsed);
}

function firstElement(nodes: XmlNode[]): XmlElement | null {
  for (const node of nodes) {
    if (isXmlElement(node)) return node;
  }
  return null;
}

function directElements(element: XmlElement): XmlElement[] {
  return element.children.filter(isXmlElement);
}

function allElements(element: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (node: XmlElement): void => {
    out.push(node);
    for (const child of node.children) {
      if (isXmlElement(child)) walk(child);
    }
  };
  walk(element);
  return out;
}

function elementText(element: XmlElement): string {
  let out = '';
  for (const child of element.children) {
    if (isXmlElement(child)) break;
    out += child.text;
  }
  return out;
}

function attr(element: XmlElement, name: string): string | null {
  for (const [key, value] of Object.entries(element.attrs)) {
    if (localName(key) === name) return value;
  }
  return null;
}

function xmlText(element: XmlElement): string {
  return allElements(element)
    .filter((node) => ['t', 'v'].includes(localName(node.tag)))
    .map((node) => elementText(node))
    .join('');
}

/* ------------------------------------------------------------------ */
/* DOCX                                                                */
/* ------------------------------------------------------------------ */

type Archive = Record<string, Uint8Array>;

function openArchive(path: string): Archive {
  return unzipSync(readFileSync(path));
}

function docxStyleNames(archive: Archive): Record<string, string> {
  const data = archive['word/styles.xml'];
  if (data === undefined) return {};
  let nodes: XmlNode[];
  try {
    nodes = parseXml(data);
  } catch {
    return {};
  }
  const root = firstElement(nodes);
  if (!root) return {};
  const styles: Record<string, string> = {};
  for (const style of allElements(root)) {
    if (localName(style.tag) !== 'style') continue;
    const styleId = attr(style, 'styleId');
    if (!styleId) continue;
    for (const child of directElements(style)) {
      if (localName(child.tag) !== 'name') continue;
      const name = attr(child, 'val');
      if (name) styles[styleId] = name;
    }
  }
  return styles;
}

function docxHeadingLevel(
  styleId: string | null,
  styles: Record<string, string>,
): number {
  if (!styleId) return 0;
  const name = styles[styleId] ?? styleId;
  const match = /^(?:heading|标题)\s*([1-6])$/i.exec(name.trim());
  if (match) return Number(match[1]);
  if (name.trim().toLowerCase() === 'title') return 1;
  return 0;
}

function docxWalk(
  parent: XmlElement,
  styles: Record<string, string>,
  lines: string[],
): void {
  for (const child of directElements(parent)) {
    const tag = localName(child.tag);
    if (tag === 'p') {
      const text = xmlText(child).trim();
      let level = 0;
      for (const props of directElements(child)) {
        if (localName(props.tag) !== 'pPr') continue;
        for (const prop of directElements(props)) {
          if (localName(prop.tag) === 'pStyle') {
            level = docxHeadingLevel(attr(prop, 'val'), styles);
          }
        }
      }
      if (level && text) {
        lines.push('#'.repeat(level) + ' ' + text);
      } else if (text) {
        lines.push(text);
      }
    } else if (tag === 'tbl') {
      for (const row of directElements(child)) {
        if (localName(row.tag) !== 'tr') continue;
        const cells: string[] = [];
        for (const cell of directElements(row)) {
          if (localName(cell.tag) !== 'tc') continue;
          const cellText = directElements(cell)
            .filter((paragraph) => localName(paragraph.tag) === 'p')
            .map((paragraph) => xmlText(paragraph))
            .join(' ')
            .trim();
          cells.push(cellText);
        }
        lines.push(cells.join(' | '));
      }
    } else {
      docxWalk(child, styles, lines);
    }
  }
}

function docxLines(element: XmlElement, styles: Record<string, string>): string[] {
  const lines: string[] = [];
  docxWalk(element, styles, lines);
  return lines;
}

function extractDocxText(path: string): [string, string[]] {
  const warnings: string[] = [];
  const archive = openArchive(path);
  const documentBytes = archive['word/document.xml'];
  if (documentBytes === undefined) {
    return ['', ['无法读取 DOCX 正文：缺少 word/document.xml']];
  }
  let documentRoot: XmlElement | null;
  try {
    documentRoot = firstElement(parseXml(documentBytes));
  } catch (error) {
    return ['', [`无法读取 DOCX 正文：${String(error)}`]];
  }
  if (!documentRoot) {
    return ['', ['无法读取 DOCX 正文：空文档']];
  }
  const styles = docxStyleNames(archive);
  const lines = docxLines(documentRoot, styles);

  for (const [label, pattern] of [
    ['页眉', 'word/header*.xml'],
    ['页脚', 'word/footer*.xml'],
  ] as const) {
    const regex = new RegExp('^' + pattern.replace('*', '[^/]+') + '$');
    const names = Object.keys(archive)
      .filter((name) => regex.test(name))
      .sort();
    let index = 0;
    for (const name of names) {
      index += 1;
      let partNodes: XmlNode[];
      try {
        partNodes = parseXml(archive[name]);
      } catch {
        warnings.push(`无法解析 ${name}`);
        continue;
      }
      const partRoot = firstElement(partNodes);
      if (!partRoot) continue;
      const partLines = docxLines(partRoot, styles);
      if (partLines.length > 0) {
        lines.push(`# ${label} ${index}`);
        lines.push(...partLines);
      }
    }
  }

  for (const [label, partName, itemTag] of [
    ['脚注', 'word/footnotes.xml', 'footnote'],
    ['尾注', 'word/endnotes.xml', 'endnote'],
  ] as const) {
    if (!(partName in archive)) continue;
    let partNodes: XmlNode[];
    try {
      partNodes = parseXml(archive[partName]);
    } catch {
      warnings.push(`无法解析 ${partName}`);
      continue;
    }
    const partRoot = firstElement(partNodes);
    if (!partRoot) continue;
    const noteLines: string[] = [];
    for (const note of directElements(partRoot)) {
      if (localName(note.tag) !== itemTag) continue;
      noteLines.push(...docxLines(note, styles));
    }
    if (noteLines.length > 0) {
      lines.push(`# ${label}`);
      lines.push(...noteLines);
    }
  }

  const text = lines.join('\n').trim();
  if (!text) {
    warnings.push('DOCX 中没有可提取的文本');
  }
  return [text, warnings];
}

/* ------------------------------------------------------------------ */
/* XLSX                                                                */
/* ------------------------------------------------------------------ */

function xlsxSharedStrings(archive: Archive): string[] {
  const data = archive['xl/sharedStrings.xml'];
  if (data === undefined) return [];
  let root: XmlElement | null;
  try {
    root = firstElement(parseXml(data));
  } catch {
    return [];
  }
  if (!root) return [];
  return directElements(root)
    .filter((item) => localName(item.tag) === 'si')
    .map((item) => xmlText(item));
}

function xlsxRelationships(archive: Archive): Record<string, string> {
  const data = archive['xl/_rels/workbook.xml.rels'];
  if (data === undefined) return {};
  let root: XmlElement | null;
  try {
    root = firstElement(parseXml(data));
  } catch {
    return {};
  }
  if (!root) return {};
  const mapping: Record<string, string> = {};
  for (const item of directElements(root)) {
    if (localName(item.tag) !== 'Relationship') continue;
    const relId = attr(item, 'Id');
    const target = attr(item, 'Target');
    if (relId && target) mapping[relId] = target;
  }
  return mapping;
}

function columnIndex(reference: string | null): number | null {
  if (!reference) return null;
  const match = /^([A-Z]+)/.exec(reference.toUpperCase());
  if (!match) return null;
  let index = 0;
  for (const char of match[1]) {
    index = index * 26 + (char.charCodeAt(0) - 'A'.charCodeAt(0) + 1);
  }
  return index - 1;
}

const DATE_BUILTIN_IDS = new Set<number>();
for (let id = 14; id <= 22; id += 1) DATE_BUILTIN_IDS.add(id);
for (let id = 27; id <= 36; id += 1) DATE_BUILTIN_IDS.add(id);
for (const id of [45, 46, 47]) DATE_BUILTIN_IDS.add(id);
for (let id = 50; id <= 58; id += 1) DATE_BUILTIN_IDS.add(id);

function pyInt(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function xlsxStyles(archive: Archive): [number[], Record<number, string>] {
  const data = archive['xl/styles.xml'];
  if (data === undefined) return [[], {}];
  let root: XmlElement | null;
  try {
    root = firstElement(parseXml(data));
  } catch {
    return [[], {}];
  }
  if (!root) return [[], {}];
  const elements = allElements(root);
  const custom: Record<number, string> = {};
  for (const element of elements) {
    if (localName(element.tag) !== 'numFmt') continue;
    const rawId = attr(element, 'numFmtId');
    const parsed = pyInt(rawId ? rawId : '-1');
    if (parsed === null) continue;
    custom[parsed] = attr(element, 'formatCode') ?? '';
  }
  const xfFormats: number[] = [];
  for (const element of elements) {
    if (localName(element.tag) !== 'cellXfs') continue;
    for (const xf of directElements(element)) {
      if (localName(xf.tag) !== 'xf') continue;
      const parsed = pyInt(attr(xf, 'numFmtId') ?? '0');
      xfFormats.push(parsed === null ? 0 : parsed);
    }
  }
  return [xfFormats, custom];
}

function scrubNumberFormat(code: string): string {
  return code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
}

function dateFormatInfo(
  numFmtId: number,
  custom: Record<number, string>,
): [boolean, boolean] {
  const code = custom[numFmtId] ?? '';
  if (DATE_BUILTIN_IDS.has(numFmtId)) return [true, false];
  if (!code) return [false, false];
  const scrubbed = scrubNumberFormat(code);
  const isDate = /[ymdhs]/i.test(scrubbed);
  const hasTime = /[hs]/i.test(scrubbed) || code.toUpperCase().includes('AM/PM');
  return [isDate, hasTime];
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function excelSerialToText(
  value: string,
  includeTime: boolean,
  date1904: boolean,
): string {
  const serial = Number(value);
  if (Number.isNaN(serial)) return value;
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const moment = new Date(base + serial * 86_400_000);
  if (includeTime && Math.abs(serial - Math.trunc(serial)) > 1e-9) {
    return (
      `${moment.getUTCFullYear()}-${pad2(moment.getUTCMonth() + 1)}-` +
      `${pad2(moment.getUTCDate())} ${pad2(moment.getUTCHours())}:` +
      `${pad2(moment.getUTCMinutes())}:${pad2(moment.getUTCSeconds())}`
    );
  }
  return (
    `${moment.getUTCFullYear()}-${pad2(moment.getUTCMonth() + 1)}-` +
    `${pad2(moment.getUTCDate())}`
  );
}

function xlsxRows(
  archive: Archive,
  sheetPath: string,
  shared: string[],
  xfFormats: number[],
  customFormats: Record<number, string>,
  date1904: boolean,
): [string[], [string, string][]] {
  const data = archive[sheetPath];
  if (data === undefined) return [[], []];
  let root: XmlElement | null;
  try {
    root = firstElement(parseXml(data));
  } catch {
    return [[], []];
  }
  if (!root) return [[], []];
  const rows: string[] = [];
  const formulas: [string, string][] = [];
  for (const row of allElements(root)) {
    if (localName(row.tag) !== 'row') continue;
    const values = new Map<number, string>();
    let nextIndex = 0;
    for (const cell of directElements(row)) {
      if (localName(cell.tag) !== 'c') continue;
      const reference = attr(cell, 'r');
      let index = columnIndex(reference);
      if (index === null) index = nextIndex;
      nextIndex = index + 1;
      const cellType = attr(cell, 't');
      const raw = xmlText(cell);
      let value: string;
      if (cellType === 's') {
        const sharedIndex = pyInt(raw);
        if (sharedIndex === null) {
          value = '';
        } else {
          const resolved = sharedIndex < 0
            ? shared[shared.length + sharedIndex]
            : shared[sharedIndex];
          value = resolved === undefined ? '' : resolved;
        }
      } else if (cellType === 'inlineStr') {
        value = raw;
      } else {
        value = raw;
        const styleIndex = attr(cell, 's');
        if (!['str', 'b', 'e'].includes(cellType ?? '') && value) {
          let numFmtId = 0;
          if (styleIndex !== null) {
            let parsed = pyInt(styleIndex);
            if (parsed !== null) {
              if (parsed < 0) parsed = xfFormats.length + parsed;
              if (parsed >= 0 && parsed < xfFormats.length) {
                numFmtId = xfFormats[parsed];
              }
            }
          }
          const [isDate, includeTime] = dateFormatInfo(numFmtId, customFormats);
          if (isDate) {
            value = excelSerialToText(value, includeTime, date1904);
          }
        }
      }
      let formula: string | null = null;
      for (const child of directElements(cell)) {
        if (localName(child.tag) === 'f') {
          formula = elementText(child).trim();
          break;
        }
      }
      if (formula) {
        formulas.push([reference ?? `R${index + 1}`, '=' + formula]);
      }
      values.set(index, value);
    }
    if (values.size > 0) {
      const width = Math.max(...values.keys()) + 1;
      const cells: string[] = [];
      for (let i = 0; i < width; i += 1) {
        cells.push(values.get(i) ?? '');
      }
      rows.push(cells.join('\t'));
    }
  }
  return [rows, formulas];
}

function extractXlsxText(path: string): [string, string[]] {
  const archive = openArchive(path);
  const shared = xlsxSharedStrings(archive);
  const relationships = xlsxRelationships(archive);
  const [xfFormats, customFormats] = xlsxStyles(archive);
  let date1904 = false;
  const sheets: [string, string][] = [];
  const workbookBytes = archive['xl/workbook.xml'];
  if (workbookBytes !== undefined) {
    try {
      const workbook = firstElement(parseXml(workbookBytes));
      if (workbook) {
        for (const item of allElements(workbook)) {
          if (localName(item.tag) === 'workbookPr') {
            const flag = (attr(item, 'date1904') ?? '').toLowerCase();
            date1904 = flag === '1' || flag === 'true';
          }
          if (localName(item.tag) !== 'sheet') continue;
          const name = attr(item, 'name') ?? 'Sheet';
          const relId = attr(item, 'id');
          let target = relationships[relId ?? ''];
          if (target) {
            target = target.replace(/^\/+/, '');
            if (!target.startsWith('xl/')) target = 'xl/' + target;
            sheets.push([name, target]);
          }
        }
      }
    } catch {
      /* 忽略工作簿解析失败，回退到工作表猜测 */
    }
  }
  if (sheets.length === 0) {
    for (const candidate of Object.keys(archive).sort()) {
      if (
        candidate.startsWith('xl/worksheets/') &&
        candidate.endsWith('.xml')
      ) {
        const stem = basename(candidate).replace(/\.[^.]*$/, '');
        sheets.push([stem, candidate]);
      }
    }
  }

  const lines: string[] = [];
  const allFormulas: [string, string, string][] = [];
  for (const [name, sheetPath] of sheets) {
    const [rows, formulas] = xlsxRows(
      archive,
      sheetPath,
      shared,
      xfFormats,
      customFormats,
      date1904,
    );
    lines.push('# ' + name);
    lines.push(...rows);
    for (const [reference, formula] of formulas) {
      allFormulas.push([name, reference, formula]);
    }
  }

  if (allFormulas.length > 0) {
    lines.push('# 公式');
    for (const [name, reference, formula] of allFormulas) {
      lines.push(`${name}!${reference}\t${formula}`);
    }
  }
  const text = lines.join('\n').trim();
  const warnings = text ? [] : ['XLSX 中没有可提取的文本'];
  return [text, warnings];
}

/* ------------------------------------------------------------------ */
/* PDF                                                                 */
/* ------------------------------------------------------------------ */

function decodePdfHex(data: Uint8Array): string {
  const kept: number[] = [];
  for (const byte of data) {
    if ([0x20, 0x09, 0x0a, 0x0b, 0x0c, 0x0d].includes(byte)) continue;
    kept.push(byte);
  }
  let hex = Buffer.from(kept).toString('latin1');
  if (hex.length % 2 === 1) hex += '0';
  if (!/^[0-9a-fA-F]*$/.test(hex)) return '';
  const raw = Buffer.from(hex, 'hex');
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(raw.subarray(2));
  }
  return raw.toString('latin1');
}

function decodePdfLiteral(data: Uint8Array): string {
  const output: number[] = [];
  let index = 0;
  const simple: Record<number, number> = {
    0x6e: 10,
    0x72: 13,
    0x74: 9,
    0x62: 8,
    0x66: 12,
    0x28: 40,
    0x29: 41,
    0x5c: 92,
  };
  while (index < data.length) {
    const byte = data[index];
    if (byte !== 0x5c) {
      output.push(byte);
      index += 1;
      continue;
    }
    index += 1;
    if (index >= data.length) break;
    const escaped = data[index];
    if (simple[escaped] !== undefined) {
      output.push(simple[escaped]);
      index += 1;
    } else if (escaped >= 0x30 && escaped <= 0x37) {
      const digits: number[] = [];
      while (
        index < data.length &&
        digits.length < 3 &&
        data[index] >= 0x30 &&
        data[index] <= 0x37
      ) {
        digits.push(data[index]);
        index += 1;
      }
      output.push(parseInt(Buffer.from(digits).toString('ascii'), 8) & 0xff);
    } else if (escaped === 10 || escaped === 13) {
      index += 1;
      if (escaped === 13 && index < data.length && data[index] === 10) {
        index += 1;
      }
    } else {
      output.push(escaped);
      index += 1;
    }
  }
  return Buffer.from(output).toString('latin1');
}

type PdfToken = [string, string];

function pdfTokens(content: Uint8Array): PdfToken[] {
  const tokens: PdfToken[] = [];
  let index = 0;
  const length = content.length;
  const isLetter = (byte: number): boolean =>
    (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
  const isOpExtra = (byte: number): boolean =>
    byte === 0x27 || byte === 0x22 || byte === 0x2a;
  while (index < length) {
    const byte = content[index];
    if ([0x20, 0x09, 0x0d, 0x0a, 0x0c, 0x00].includes(byte)) {
      index += 1;
    } else if (byte === 0x28) {
      let depth = 1;
      index += 1;
      const start = index;
      while (index < length && depth) {
        const char = content[index];
        if (char === 0x5c) {
          index += 2;
          continue;
        }
        if (char === 0x28) {
          depth += 1;
        } else if (char === 0x29) {
          depth -= 1;
          if (depth === 0) break;
        }
        index += 1;
      }
      const raw = content.subarray(start, index);
      tokens.push(['str', decodePdfLiteral(raw)]);
      index += 1;
    } else if (byte === 0x3c) {
      const end = content.indexOf(0x3e, index + 1);
      if (end === -1) break;
      tokens.push(['str', decodePdfHex(content.subarray(index + 1, end))]);
      index = end + 1;
    } else if (isLetter(byte) || isOpExtra(byte)) {
      const start = index;
      while (
        index < length &&
        (isLetter(content[index]) || isOpExtra(content[index]))
      ) {
        index += 1;
      }
      tokens.push(['op', Buffer.from(content.subarray(start, index)).toString('latin1')]);
    } else if (byte === 0x5b) {
      tokens.push(['arr', '[']);
      index += 1;
    } else if (byte === 0x5d) {
      tokens.push(['arr', ']']);
      index += 1;
    } else {
      index += 1;
    }
  }
  return tokens;
}

function pdfTextFromContent(content: Uint8Array): string {
  const lines: string[] = [];
  let current: string[] = [];
  let pending: string[] = [];
  for (const [kind, value] of pdfTokens(content)) {
    if (kind === 'str') {
      pending.push(value);
    } else if (kind === 'op') {
      if (value === 'Tj' || value === 'TJ') {
        current.push(pending.join(''));
        pending = [];
      } else if (value === "'" || value === '"') {
        current.push(pending.join(''));
        pending = [];
        lines.push(current.join(''));
        current = [];
      } else if (value === 'Td' || value === 'TD' || value === 'T*' || value === 'ET') {
        if (current.length > 0 || pending.length > 0) {
          current.push(pending.join(''));
          pending = [];
          lines.push(current.join(''));
          current = [];
        }
      }
    }
  }
  if (current.length > 0 || pending.length > 0) {
    lines.push(current.join('') + pending.join(''));
  }
  return lines.filter((line) => line.trim()).join('\n');
}

const PDF_STREAM = /stream\r?\n([\s\S]*?)\r?\nendstream/g;

function extractPdfText(path: string): [string, string[]] {
  const data = readFileSync(path);
  const latin1 = data.toString('latin1');
  const pages: string[] = [];
  PDF_STREAM.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PDF_STREAM.exec(latin1)) !== null) {
    const raw = Buffer.from(match[1], 'latin1');
    let payload: Buffer;
    try {
      payload = inflateSync(raw);
    } catch {
      payload = raw;
    }
    if (!payload.includes('Tj') && !payload.includes('TJ')) continue;
    const text = pdfTextFromContent(payload).trim();
    if (text) pages.push(text);
  }
  if (pages.length === 0) {
    return [
      '',
      ['PDF 中没有可提取的文本（纯图片、加密或编码不受支持）'],
    ];
  }
  const text = pages
    .map((page, index) => `# 第 ${index + 1} 页\n${page}`)
    .join('\n\n');
  return [text, []];
}

function which(command: string): string | null {
  const pathValue = process.env.PATH ?? '';
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, command);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* 继续查找 */
    }
  }
  return null;
}

interface CommandOutcome {
  status: number;
  stdout: Buffer;
  error: Error | null;
}

function runCommand(
  executable: string,
  args: string[],
  timeout = 30_000,
): CommandOutcome {
  const result = spawnSync(executable, args, {
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.alloc(0);
  return {
    status: result.status ?? 1,
    stdout,
    error: result.error ?? null,
  };
}

function extractPdfWithPdftotext(path: string): [string, string[]] | null {
  const executable = which('pdftotext');
  if (!executable) return null;
  const argv = [executable, '-layout', '-enc', 'UTF-8'];
  const password = process.env.ATD_PDF_PASSWORD;
  if (password) argv.push('-upw', password);
  argv.push(path, '-');
  const result = runCommand(executable, argv.slice(1));
  if (result.error || result.status !== 0) return null;
  const text = new TextDecoder('utf-8').decode(result.stdout);
  const pages = text
    .split('\f')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (pages.length === 0) return null;
  return [
    pages.map((page, index) => `# 第 ${index + 1} 页\n${page}`).join('\n\n'),
    [],
  ];
}

function extractDocText(path: string): [string, string[]] {
  const executable = which('antiword');
  if (!executable) {
    throw new ValueError(
      '当前环境不支持旧式 .doc 文档；请安装 antiword 或转换为 .docx',
    );
  }
  const result = runCommand(executable, [path]);
  if (result.error) {
    throw new ValueError(`无法读取旧式 .doc ${path}：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new ValueError(`无法读取旧式 .doc ${path}；请转换为 .docx`);
  }
  const text = new TextDecoder('utf-8').decode(result.stdout).trim();
  const warnings = text ? [] : ['DOC 中没有可提取的文本'];
  return [text, warnings];
}

function xlsDateText(value: Date): string {
  const year = value.getUTCFullYear();
  const month = pad2(value.getUTCMonth() + 1);
  const day = pad2(value.getUTCDate());
  const date = `${year}-${month}-${day}`;
  const hours = value.getUTCHours();
  const minutes = value.getUTCMinutes();
  const seconds = value.getUTCSeconds();
  const milliseconds = value.getUTCMilliseconds();
  if (hours === 0 && minutes === 0 && seconds === 0 && milliseconds === 0) {
    return date;
  }
  return `${date} ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

function xlsCellText(cell: XLSX.CellObject | undefined): string {
  if (cell === undefined || cell.v === null || cell.v === undefined) return '';
  if (cell.t === 'd') {
    if (cell.v instanceof Date) return xlsDateText(cell.v);
    return String(cell.v);
  }
  if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
  if (cell.t === 'n') {
    const number = Number(cell.v);
    if (Number.isInteger(number)) return String(number);
    return String(cell.v);
  }
  return String(cell.v);
}

const XLS_OLE2_MAGIC = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);

function extractXlsText(path: string): [string, string[]] {
  const data = readFileSync(path);
  let workbook: XLSX.WorkBook;
  try {
    // SheetJS 会把无法识别的输入回退成 CSV；xlrd 对这类文件直接报错，
    // 因此这里先校验 OLE2 复合文档签名，保持旧式 .xls 的拒绝语义。
    if (data.length < 8 || !data.subarray(0, 8).equals(XLS_OLE2_MAGIC)) {
      throw new Error('不是 OLE2/BIFF 格式（文件可能已损坏或并非 .xls）');
    }
    workbook = XLSX.read(data, { type: 'buffer', cellDates: true });
  } catch (error) {
    throw new ValueError(
      `无法读取旧式 .xls ${path}；请转换为 .xlsx：${String(error)}`,
    );
  }

  const lines: string[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    lines.push('# ' + name);
    if (!sheet || typeof sheet['!ref'] !== 'string') continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    for (let row = range.s.r; row <= range.e.r; row += 1) {
      const values: string[] = [];
      for (let column = range.s.c; column <= range.e.c; column += 1) {
        const reference = XLSX.utils.encode_cell({ r: row, c: column });
        values.push(xlsCellText(sheet[reference]));
      }
      lines.push(values.join('\t'));
    }
  }
  const text = lines.join('\n').trim();
  const warnings = text ? [] : ['XLS 中没有可提取的文本'];
  return [text, warnings];
}

/* ------------------------------------------------------------------ */
/* 文本提取                                                            */
/* ------------------------------------------------------------------ */

export function extractTextDetailed(
  path: string,
): [string, string, string[], string] {
  const suffix = extname(path).toLowerCase();
  if (suffix === '.doc') {
    const [text, warnings] = extractDocText(path);
    return [text, 'doc', warnings, 'antiword'];
  }
  if (suffix === '.xls') {
    const [text, warnings] = extractXlsText(path);
    return [text, 'xls', warnings, 'sheetjs'];
  }

  const dataFormat = SUFFIX_FORMATS[suffix] ?? 'text';
  if (dataFormat === 'pdf') {
    const pdftotext = extractPdfWithPdftotext(path);
    if (pdftotext !== null) {
      return [pdftotext[0], 'pdf', pdftotext[1], 'pdftotext'];
    }
    const [text, warnings] = extractPdfText(path);
    return [text, 'pdf', warnings, 'stdlib-pdf'];
  }
  if (dataFormat === 'docx') {
    const [text, warnings] = extractDocxText(path);
    return [text, 'docx', warnings, 'stdlib-docx'];
  }
  if (dataFormat === 'xlsx') {
    const [text, warnings] = extractXlsxText(path);
    return [text, 'xlsx', warnings, 'stdlib-xlsx'];
  }
  const text = new TextDecoder('utf-8').decode(readFileSync(path));
  const warnings = text.trim() ? [] : ['文档为空'];
  return [text, dataFormat, warnings, 'stdlib-text'];
}

export function extractText(path: string): [string, string, string[]] {
  const [text, dataFormat, warnings] = extractTextDetailed(path);
  return [text, dataFormat, warnings];
}

/* ------------------------------------------------------------------ */
/* Document IR                                                         */
/* ------------------------------------------------------------------ */

function envelope(
  artifactId: string,
  artifactType: string,
  documentId: string,
  version: string,
  sourceHash: string,
  content: unknown,
  projectId: string,
  taskId: string,
  createdAt: string,
): JsonObject {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [{ document: `${documentId}@${version}` }],
    created_by: 'atd-tool-plane',
    created_at: createdAt,
    version: 1,
    content_hash: sha256Text(pyJsonDumps(content, { sortKeys: true })),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    source_hash: sourceHash,
  };
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
}

function buildSections(
  text: string,
  documentId: string,
  version: string,
): JsonObject[] {
  const sections: JsonObject[] = [];
  let heading: string | null = null;
  let level = 1;
  let buffer: string[] = [];

  const flush = (): void => {
    const content = buffer.join('\n').trim();
    if (heading === null && !content) {
      buffer = [];
      return;
    }
    const sectionId = `SEC-${sections.length + 1}`;
    sections.push({
      id: sectionId,
      heading,
      level,
      content,
      source_ref: {
        document: documentId,
        version,
        section: heading ?? sectionId,
      },
    });
    buffer = [];
  };

  for (const line of splitLines(text)) {
    if (line.startsWith('#')) {
      flush();
      const stripped = line.replace(/^#+/, '');
      level = line.length - stripped.length;
      heading = stripped.trim();
    } else {
      buffer.push(line);
    }
  }
  flush();

  if (sections.length === 0) {
    sections.push({
      id: 'SEC-1',
      heading: null,
      level: 1,
      content: text.trim(),
      source_ref: {
        document: documentId,
        version,
        section: 'SEC-1',
      },
    });
  }
  return sections;
}

export function buildDocumentIr(
  path: string,
  documentId: string,
  version: string,
  projectId = 'UNKNOWN',
  taskId = 'UNKNOWN',
  createdAt = '1970-01-01T00:00:00Z',
  text: string | null | undefined = null,
  redactMode = 'none',
  redactPatterns: RedactionPattern[] | null = null,
): JsonObject {
  let warnings: string[] = [];
  let resolvedText: string;
  let dataFormat: string;
  let sourceHash: string;
  let engine: string;
  if (text === null || text === undefined) {
    [resolvedText, dataFormat, warnings, engine] = extractTextDetailed(path);
    sourceHash = sha256File(path);
  } else {
    resolvedText = text;
    dataFormat = SUFFIX_FORMATS[extname(path).toLowerCase()] ?? 'text';
    sourceHash = sha256Text(text);
    engine = 'caller';
  }
  let redactions: RedactionFinding[] = [];
  if (redactMode !== 'none') {
    [resolvedText, redactions] = redactText(
      resolvedText,
      redactMode,
      redactPatterns,
    );
  }
  const sections = buildSections(resolvedText, documentId, version);
  const artifact = envelope(
    `DOC-IR-${documentId}`,
    'document_ir',
    documentId,
    version,
    sourceHash,
    { sections },
    projectId,
    taskId,
    createdAt,
  );
  artifact['document_id'] = documentId;
  artifact['document_version'] = version;
  artifact['format'] = dataFormat;
  artifact['sections'] = sections;
  artifact['redacted'] = redactions.length > 0;
  artifact['redactions'] = redactions;
  artifact['parse_warnings'] = warnings;
  artifact['parse_engine'] = engine;
  return sealArtifact(artifact);
}

/* ------------------------------------------------------------------ */
/* Interface IR                                                        */
/* ------------------------------------------------------------------ */

function redactStrings(
  value: unknown,
  mode: string,
  findings: Record<string, number>,
  patterns: RedactionPattern[] | null,
): unknown {
  if (typeof value === 'string') {
    const [redacted, counts] = redactText(value, mode, patterns);
    for (const item of counts) {
      findings[item.pattern] = (findings[item.pattern] ?? 0) + item.count;
    }
    return redacted;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStrings(item, mode, findings, patterns));
  }
  if (isDict(value)) {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redactStrings(item, mode, findings, patterns);
    }
    return out;
  }
  return value;
}

function resolvePointer(document: unknown, ref: string): [unknown, boolean] {
  if (!ref.startsWith('#/')) return [null, false];
  let node: unknown = document;
  for (const rawToken of ref.slice(2).split('/')) {
    const token = rawToken.replace(/~1/g, '/').replace(/~0/g, '~');
    if (isDict(node) && token in node) {
      node = node[token];
    } else if (Array.isArray(node)) {
      if (!/^[+-]?\d+$/.test(token)) return [null, false];
      let index = Number(token);
      if (index < 0) index = node.length + index;
      if (index < 0 || index >= node.length) return [null, false];
      node = node[index];
    } else {
      return [null, false];
    }
  }
  return [node, true];
}

function resolveRefs(
  value: unknown,
  document: unknown,
  stack: string[] = [],
): unknown {
  if (isDict(value)) {
    const ref = value['$ref'];
    const siblings: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if (key !== '$ref') siblings[key] = item;
    }
    if (typeof ref === 'string') {
      if (stack.includes(ref)) {
        const result: JsonObject = { $ref: ref, circular: true };
        if (Object.keys(siblings).length > 0) {
          const resolvedSiblings = resolveRefs(siblings, document, stack);
          if (isDict(resolvedSiblings)) Object.assign(result, resolvedSiblings);
        }
        return result;
      }

      const [target, found] = resolvePointer(document, ref);
      let result: JsonObject;
      if (!found) {
        result = { $ref: ref, resolved: false };
      } else {
        const resolvedTarget = resolveRefs(target, document, [...stack, ref]);
        if (isDict(resolvedTarget)) {
          result = { ...resolvedTarget };
          result['resolved_from'] = ref;
        } else {
          result = { value: resolvedTarget, resolved_from: ref };
        }
      }
      if (Object.keys(siblings).length > 0) {
        const resolvedSiblings = resolveRefs(siblings, document, stack);
        if (isDict(resolvedSiblings)) Object.assign(result, resolvedSiblings);
      }
      return result;
    }
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = resolveRefs(item, document, stack);
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveRefs(item, document, stack));
  }
  return value;
}

function openapiParameterList(raw: unknown, document: unknown): JsonObject[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isDict).map((item) => resolveRefs(item, document) as JsonObject);
}

function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

export function buildInterfaceIr(
  path: string,
  documentId: string,
  version: string,
  projectId = 'UNKNOWN',
  taskId = 'UNKNOWN',
  createdAt = '1970-01-01T00:00:00Z',
  redactMode = 'none',
  redactPatterns: RedactionPattern[] | null = null,
): JsonObject {
  const text = new TextDecoder('utf-8').decode(readFileSync(path));
  const data: unknown = parseYaml(text);
  if (!isDict(data) || !isDict(data['paths'])) {
    throw new ValueError(`不是包含 paths 的 OpenAPI 文档：${path}`);
  }

  const interfaces: JsonObject[] = [];
  for (const apiPath of Object.keys(data['paths']).sort()) {
    const operations = (data['paths'] as JsonObject)[apiPath];
    if (!isDict(operations)) continue;
    const pathParameters = openapiParameterList(
      operations['parameters'],
      data,
    );
    for (const method of Object.keys(operations).sort()) {
      const methodUpper = HTTP_METHODS[method.toLowerCase()];
      const operation = operations[method];
      if (!methodUpper || !isDict(operation)) continue;
      const parameters = pathParameters.concat(
        openapiParameterList(operation['parameters'], data),
      );
      const rawResponsesRaw = operation['responses'] ?? {};
      const rawResponses = truthy(rawResponsesRaw) ? rawResponsesRaw : {};
      const responsesByCode: Record<string, unknown> = {};
      if (isDict(rawResponses)) {
        for (const [code, detail] of Object.entries(rawResponses)) {
          responsesByCode[String(code)] = detail;
        }
      }
      const responses = Object.keys(responsesByCode).sort();
      const responseDetails: JsonObject = {};
      for (const code of responses) {
        responseDetails[code] = resolveRefs(responsesByCode[code], data);
      }
      const iface: JsonObject = {
        id: `IF-${methodUpper}-${slugifyIdentifier(apiPath.replace(/^\/+|\/+$/g, ''))}`,
        path: apiPath,
        method: methodUpper,
        parameters,
        responses,
        response_details: responseDetails,
        source_refs: [
          {
            document: documentId,
            version,
            path: apiPath,
            method: methodUpper,
          },
        ],
      };
      const operationId = operation['operationId'];
      if (truthy(operationId)) iface['operation_id'] = String(operationId);
      if (truthy(operation['summary'])) iface['summary'] = String(operation['summary']);
      if (truthy(operation['description'])) {
        iface['description'] = String(operation['description']);
      }
      const tags = operation['tags'];
      if (Array.isArray(tags)) {
        iface['tags'] = tags.map((tag) => String(tag)).sort();
      }
      if (truthy(operation['deprecated'])) iface['deprecated'] = true;
      const requestBody = operation['requestBody'];
      if (isDict(requestBody)) {
        iface['request_body'] = resolveRefs(requestBody, data);
      }
      let security = operation['security'];
      if (security === undefined || security === null) {
        security = data['security'];
      }
      if (security !== undefined && security !== null) {
        iface['security'] = resolveRefs(security, data);
      }
      interfaces.push(iface);
    }
  }

  let interfacesValue: unknown = interfaces;
  let schemasValue: unknown = {};
  let infoValue: unknown = {};
  let serversValue: unknown = [];

  const components = data['components'];
  const rawSchemas = isDict(components) ? components['schemas'] : undefined;
  const schemas: JsonObject = {};
  if (isDict(rawSchemas)) {
    for (const name of Object.keys(rawSchemas).sort()) {
      schemas[name] = resolveRefs(rawSchemas[name], data, [
        `#/components/schemas/${name}`,
      ]);
    }
  }

  const infoSource = isDict(data['info']) ? data['info'] : {};
  const info: JsonObject = {};
  for (const key of ['title', 'version', 'description']) {
    if (key in infoSource) info[key] = infoSource[key];
  }
  const servers = data['servers'];
  const resolvedServers = truthy(servers) ? resolveRefs(servers, data) : [];

  const findings: Record<string, number> = {};
  if (redactMode !== 'none') {
    const redacted = redactStrings(
      {
        interfaces,
        schemas,
        info,
        servers: resolvedServers,
      },
      redactMode,
      findings,
      redactPatterns,
    ) as JsonObject;
    interfacesValue = redacted['interfaces'];
    schemasValue = redacted['schemas'];
    infoValue = redacted['info'];
    serversValue = redacted['servers'];
  } else {
    interfacesValue = interfaces;
    schemasValue = schemas;
    infoValue = info;
    serversValue = resolvedServers;
  }
  const artifact = envelope(
    `IF-IR-${documentId}`,
    'interface_ir',
    documentId,
    version,
    sha256Text(text),
    {
      interfaces: interfacesValue,
      schemas: schemasValue,
      info: infoValue,
    },
    projectId,
    taskId,
    createdAt,
  );
  artifact['document_id'] = documentId;
  artifact['document_version'] = version;
  const openapiValue = data['openapi'];
  artifact['openapi'] = truthy(openapiValue) ? String(openapiValue) : '';
  artifact['info'] = infoValue;
  artifact['servers'] = serversValue;
  artifact['interfaces'] = interfacesValue;
  artifact['schemas'] = schemasValue;
  artifact['redacted'] = Object.keys(findings).length > 0;
  artifact['redactions'] = Object.keys(findings)
    .sort()
    .map((pattern) => ({ pattern, count: findings[pattern] }));
  return sealArtifact(artifact);
}
