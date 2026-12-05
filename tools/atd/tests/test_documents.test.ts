import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';

import { strToU8, zipSync } from 'fflate';

import {
  buildDocumentIr,
  buildInterfaceIr,
  extractText,
} from '../documents.js';
import { validateArtifact } from '../validate.js';
import { repoPath, runCli, tempDir } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const CLI = repoPath('tools', 'atd', 'cli.ts');
const CLI_SKIP = existsSync(CLI) ? false : '依赖 W5 tools/atd/cli.ts';

function writeZip(path: string, files: Record<string, string>): void {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) {
    entries[name] = strToU8(content);
  }
  writeFileSync(path, Buffer.from(zipSync(entries)));
}

function writeDocx(path: string): void {
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/' +
    'wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
    '<w:r><w:t>Order</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>minimum 200</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>' +
    '<w:r><w:t>Cancel</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>before payment</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '</w:body></w:document>';
  const styles =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/' +
    'wordprocessingml/2006/main">' +
    '<w:style w:type="paragraph" w:styleId="Heading1">' +
    '<w:name w:val="heading 1"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2">' +
    '<w:name w:val="heading 2"/></w:style>' +
    '</w:styles>';
  writeZip(path, {
    'word/document.xml': document,
    'word/styles.xml': styles,
  });
}

function writeDocxRich(path: string): void {
  const namespace =
    'xmlns:w="http://schemas.openxmlformats.org/' +
    'wordprocessingml/2006/main"';
  const document =
    `<?xml version="1.0" encoding="UTF-8"?><w:document ${namespace}>` +
    '<w:body><w:p><w:r><w:t>Body text</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>ref</w:t></w:r>' +
    '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
    '</w:body></w:document>';
  const header =
    `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${namespace}>` +
    '<w:p><w:r><w:t>Header text</w:t></w:r></w:p></w:hdr>';
  const footer =
    `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${namespace}>` +
    '<w:p><w:r><w:t>Footer text</w:t></w:r></w:p></w:ftr>';
  const footnotes =
    `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${namespace}>` +
    '<w:footnote w:id="1"><w:p><w:r><w:t>Footnote text</w:t></w:r>' +
    '</w:p></w:footnote></w:footnotes>';
  writeZip(path, {
    'word/document.xml': document,
    'word/header1.xml': header,
    'word/footer1.xml': footer,
    'word/footnotes.xml': footnotes,
  });
}

function writeXlsx(path: string): void {
  const workbook =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/' +
    '2006/relationships"><sheets>' +
    '<sheet name="Orders" sheetId="1" r:id="rId1"/>' +
    '</sheets></workbook>';
  const relationships =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/' +
    'package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/' +
    'officeDocument/2006/relationships/worksheet" ' +
    'Target="worksheets/sheet1.xml"/>' +
    '</Relationships>';
  const shared =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main" count="2" uniqueCount="2">' +
    '<si><t>Order ID</t></si><si><t>Amount</t></si></sst>';
  const sheet =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c>' +
    '<c r="B1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>O-1</t></is></c>' +
    '<c r="B2"><v>199.99</v></c></row>' +
    '</sheetData></worksheet>';
  writeZip(path, {
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': relationships,
    'xl/sharedStrings.xml': shared,
    'xl/worksheets/sheet1.xml': sheet,
  });
}

function writeXlsxRich(path: string): void {
  const workbook =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/' +
    '2006/relationships"><sheets>' +
    '<sheet name="Orders" sheetId="1" r:id="rId1"/>' +
    '</sheets></workbook>';
  const relationships =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/' +
    'package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/' +
    'officeDocument/2006/relationships/worksheet" ' +
    'Target="worksheets/sheet1.xml"/>' +
    '</Relationships>';
  const shared =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<sst xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main" count="2" uniqueCount="2">' +
    '<si><t>Date</t></si><si><t>Total</t></si></sst>';
  const styles =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main">' +
    '<numFmts count="1"><numFmt numFmtId="164" ' +
    'formatCode="yyyy-mm-dd"/></numFmts>' +
    '<cellXfs count="2">' +
    '<xf numFmtId="0" xfId="0"/>' +
    '<xf numFmtId="164" xfId="0"/>' +
    '</cellXfs></styleSheet>';
  const sheet =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/' +
    'spreadsheetml/2006/main"><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c>' +
    '<c r="B1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" s="1"><v>44927</v></c>' +
    '<c r="B2"><v>10</v></c></row>' +
    '<row r="3"><c r="A3"><v>2</v></c>' +
    '<c r="B3"><f>SUM(B2:B3)</f><v>12</v></c></row>' +
    '</sheetData></worksheet>';
  writeZip(path, {
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': relationships,
    'xl/sharedStrings.xml': shared,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': sheet,
  });
}

function writePdf(path: string, compressed = false): void {
  const content = Buffer.from(
    'BT /F1 12 Tf 72 720 Td (Order requirements) Tj ' +
      '0 -18 Td (minimum 200) Tj ET',
    'latin1',
  );
  let stream: Buffer;
  let filterClause: string;
  if (compressed) {
    stream = deflateSync(content);
    filterClause = ' /Filter /FlateDecode';
  } else {
    stream = content;
    filterClause = '';
  }
  const objects: Buffer[] = [];
  objects.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'));
  objects.push(Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 'latin1'));
  objects.push(
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
        '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      'latin1',
    ),
  );
  objects.push(
    Buffer.concat([
      Buffer.from(`<< /Length ${stream.length}${filterClause} >>\nstream\n`, 'ascii'),
      stream,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  objects.push(
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'latin1'),
  );
  let data = Buffer.from('%PDF-1.4\n', 'latin1');
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(data.length);
    data = Buffer.concat([
      data,
      Buffer.from(`${index + 1} 0 obj\n`, 'ascii'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
  });
  const xrefStart = data.length;
  data = Buffer.concat([
    data,
    Buffer.from(`xref\n0 ${objects.length + 1}\n`, 'ascii'),
    Buffer.from('0000000000 65535 f \n', 'ascii'),
    ...offsets.map((offset) => Buffer.from(`${String(offset).padStart(10, '0')} 00000 n \n`, 'ascii')),
    Buffer.from(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
        `startxref\n${xrefStart}\n%%EOF\n`,
      'ascii',
    ),
  ]);
  writeFileSync(path, data);
}

function hasCommand(command: string): boolean {
  return spawnSync('which', [command], { stdio: 'ignore' }).status === 0;
}

test('markdown sections', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'prd.md');
  writeFileSync(path, '# Order\nminimum 200\n\n## Cancel\nbefore payment', 'utf8');
  const ir = buildDocumentIr(path, 'PRD-1', 'v1');
  const sections = ir['sections'] as Array<Record<string, unknown>>;
  assert.equal(sections.length, 2);
  assert.equal(sections[0]['heading'], 'Order');
  assert.equal(sections[1]['heading'], 'Cancel');
  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'document-ir.schema.json'), SCHEMAS),
    [],
  );
});

test('headingless document has one section', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'notes.txt');
  writeFileSync(path, 'plain text', 'utf8');
  const ir = buildDocumentIr(path, 'NOTE-1', 'v1');
  const sections = ir['sections'] as Array<Record<string, unknown>>;
  assert.equal(sections.length, 1);
  assert.ok(!sections[0]['heading']);
});

test('openapi interfaces', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'api.yaml');
  writeFileSync(
    path,
    'openapi: 3.0.0\n' +
      'info:\n  title: Orders\n  version: 1.0.0\n' +
      'paths:\n' +
      '  /orders:\n' +
      '    get:\n' +
      "      responses:\n        '200':\n          description: ok\n" +
      '    post:\n' +
      "      responses:\n        '201':\n          description: created\n",
    'utf8',
  );
  const ir = buildInterfaceIr(path, 'API-1', 'v1');
  const interfaces = ir['interfaces'] as Array<Record<string, unknown>>;
  assert.deepEqual(
    new Set(interfaces.map((item) => `${item['path']}|${item['method']}`)),
    new Set(['/orders|GET', '/orders|POST']),
  );
  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'interface-ir.schema.json'), SCHEMAS),
    [],
  );
});

test('openapi redacts parameter values', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'api.yaml');
  writeFileSync(
    path,
    'openapi: 3.0.0\n' +
      'info:\n  title: Orders\n  version: 1.0.0\n' +
      'paths:\n' +
      '  /orders:\n' +
      '    post:\n' +
      '      parameters:\n' +
      '        - name: X-Api-Key\n' +
      '          in: header\n' +
      '          example: AKIA1234567890ABCDEF\n' +
      "      responses:\n        '200':\n          description: ok\n",
    'utf8',
  );
  const ir = buildInterfaceIr(path, 'API-1', 'v1', 'UNKNOWN', 'UNKNOWN',
    '1970-01-01T00:00:00Z', 'secrets');
  const serialized = JSON.stringify(ir);
  assert.ok(!serialized.includes('AKIA1234567890ABCDEF'));
  assert.ok(ir['redacted']);
  assert.ok(Array.isArray(ir['redactions']) && (ir['redactions'] as unknown[]).length > 0);
  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'interface-ir.schema.json'), SCHEMAS),
    [],
  );
});

test('openapi resolves components and refs', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'api.yaml');
  writeFileSync(
    path,
    'openapi: 3.0.3\n' +
      'info:\n  title: Orders\n  version: 1.0.0\n' +
      'components:\n' +
      '  schemas:\n' +
      '    Money:\n' +
      '      type: object\n' +
      '      required: [amount, currency]\n' +
      '      properties:\n' +
      '        amount:\n          type: number\n          minimum: 0\n' +
      '        currency:\n          type: string\n' +
      '          enum: [CNY, USD]\n' +
      '    Order:\n' +
      '      type: object\n' +
      '      properties:\n' +
      '        id:\n          type: string\n' +
      '        total:\n' +
      "          $ref: '#/components/schemas/Money'\n" +
      '        parent:\n' +
      "          $ref: '#/components/schemas/Order'\n" +
      '  parameters:\n' +
      '    OrderId:\n' +
      '      name: order_id\n' +
      '      in: path\n' +
      '      required: true\n' +
      '      schema:\n        type: string\n' +
      '  requestBodies:\n' +
      '    CreateOrder:\n' +
      '      required: true\n' +
      '      content:\n' +
      '        application/json:\n' +
      '          schema:\n' +
      "            $ref: '#/components/schemas/Order'\n" +
      '  responses:\n' +
      '    OrderResponse:\n' +
      '      description: order detail\n' +
      '      content:\n' +
      '        application/json:\n' +
      '          schema:\n' +
      "            $ref: '#/components/schemas/Order'\n" +
      'paths:\n' +
      '  /orders/{order_id}:\n' +
      '    parameters:\n' +
      "      - $ref: '#/components/parameters/OrderId'\n" +
      '    get:\n' +
      '      operationId: getOrder\n' +
      '      summary: Get an order\n' +
      '      tags: [orders]\n' +
      '      deprecated: true\n' +
      '      responses:\n' +
      "        '200':\n" +
      "          $ref: '#/components/responses/OrderResponse'\n" +
      '    post:\n' +
      '      operationId: createOrder\n' +
      '      requestBody:\n' +
      "        $ref: '#/components/requestBodies/CreateOrder'\n" +
      '      responses:\n' +
      "        '201':\n" +
      '          description: created\n' +
      '          content:\n' +
      '            application/json:\n' +
      '              schema:\n' +
      "                $ref: '#/components/schemas/Order'\n",
    'utf8',
  );
  const ir = buildInterfaceIr(path, 'API-1', 'v1');
  const interfaces = ir['interfaces'] as Array<Record<string, unknown>>;
  const byMethod = Object.fromEntries(
    interfaces.map((item) => [String(item['method']), item]),
  );
  const schemas = ir['schemas'] as Record<string, Record<string, unknown>>;
  const orderSchema = schemas['Order'];
  const properties = orderSchema['properties'] as Record<string, Record<string, unknown>>;
  const money = properties['total'];
  assert.equal(money['resolved_from'], '#/components/schemas/Money');
  const moneyProperties = money['properties'] as Record<string, Record<string, unknown>>;
  assert.equal(moneyProperties['amount']['minimum'], 0);
  assert.ok(properties['parent']['circular']);

  const get = byMethod['GET'];
  assert.equal(get['operation_id'], 'getOrder');
  assert.equal(get['summary'], 'Get an order');
  assert.deepEqual(get['tags'], ['orders']);
  assert.ok(get['deprecated']);
  const getParameters = get['parameters'] as Array<Record<string, unknown>>;
  assert.equal(getParameters[0]['name'], 'order_id');
  const responseDetails = get['response_details'] as Record<string, Record<string, unknown>>;
  assert.equal(responseDetails['200']['description'], 'order detail');
  const responseContent = responseDetails['200']['content'] as Record<string, Record<string, unknown>>;
  const responseSchema = responseContent['application/json']['schema'] as Record<string, unknown>;
  assert.equal(responseSchema['resolved_from'], '#/components/schemas/Order');

  const post = byMethod['POST'];
  const requestBody = post['request_body'] as Record<string, unknown>;
  assert.ok(requestBody['required']);
  const bodyContent = requestBody['content'] as Record<string, Record<string, unknown>>;
  const bodySchema = bodyContent['application/json']['schema'] as Record<string, unknown>;
  assert.equal(bodySchema['resolved_from'], '#/components/schemas/Order');
  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'interface-ir.schema.json'), SCHEMAS),
    [],
  );
});

test('openapi external ref is marked unresolved', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'api.yaml');
  writeFileSync(
    path,
    'openapi: 3.0.0\n' +
      'info:\n  title: Orders\n  version: 1.0.0\n' +
      'paths:\n' +
      '  /orders:\n' +
      '    get:\n' +
      '      responses:\n' +
      "        '200':\n" +
      '          description: ok\n' +
      '          content:\n' +
      '            application/json:\n' +
      '              schema:\n' +
      "                $ref: './external.yaml#/Order'\n",
    'utf8',
  );
  const ir = buildInterfaceIr(path, 'API-1', 'v1');
  const interfaces = ir['interfaces'] as Array<Record<string, unknown>>;
  const responseDetails = interfaces[0]['response_details'] as Record<string, Record<string, unknown>>;
  const content = responseDetails['200']['content'] as Record<string, Record<string, unknown>>;
  const schema = content['application/json']['schema'] as Record<string, unknown>;
  assert.ok(!schema['resolved']);
  assert.equal(schema['$ref'], './external.yaml#/Order');
});

test('parse docs openapi redacts by default', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({ run_id: 'R1', project_id: 'P1' }));
  const doc = join(dir.path, 'api.yaml');
  writeFileSync(
    doc,
    'openapi: 3.0.0\n' +
      'info:\n  title: Orders\n  version: 1.0.0\n' +
      'paths:\n' +
      '  /orders:\n' +
      '    get:\n' +
      '      parameters:\n' +
      '        - name: X-Api-Key\n' +
      '          in: header\n' +
      '          example: AKIA1234567890ABCDEF\n' +
      "      responses:\n        '200':\n          description: ok\n",
    'utf8',
  );
  const result = await runCli([
    'parse-docs',
    '--run-dir', run,
    '--doc', doc,
    '--document-id', 'API-1',
    '--version', 'v1',
    '--format', 'openapi',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(
    readFileSync(join(run, 'artifacts', 'interface-ir.json'), 'utf8'),
  );
  assert.ok(!JSON.stringify(data).includes('AKIA1234567890ABCDEF'));
  assert.ok(data['redactions']);
});

test('parse docs cli', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({ run_id: 'R1', project_id: 'P1', task_id: 'R1' }),
  );
  const doc = join(dir.path, 'prd.md');
  writeFileSync(doc, '# Order\nminimum 200', 'utf8');
  const result = await runCli([
    'parse-docs',
    '--run-dir', run,
    '--doc', doc,
    '--document-id', 'PRD-1',
    '--version', 'v1',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(run, 'artifacts', 'document-ir.json')));
});

test('docx headings and tables', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'prd.docx');
  writeDocx(path);
  const ir = buildDocumentIr(path, 'DOCX-1', 'v1');
  assert.equal(ir['format'], 'docx');
  const sections = ir['sections'] as Array<Record<string, unknown>>;
  assert.deepEqual(
    sections.map((section) => section['heading']),
    ['Order', 'Cancel'],
  );
  assert.ok(String(sections[0]['content']).includes('minimum 200'));
  assert.ok(String(sections[1]['content']).includes('A | B'));
  assert.deepEqual(
    validateArtifact(ir, join(SCHEMAS, 'document-ir.schema.json'), SCHEMAS),
    [],
  );
});

test('xlsx sheets', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'orders.xlsx');
  writeXlsx(path);
  const ir = buildDocumentIr(path, 'XLSX-1', 'v1');
  assert.equal(ir['format'], 'xlsx');
  const sections = ir['sections'] as Array<Record<string, unknown>>;
  assert.equal(sections.length, 1);
  assert.equal(sections[0]['heading'], 'Orders');
  assert.ok(String(sections[0]['content']).includes('Order ID\tAmount'));
  assert.ok(String(sections[0]['content']).includes('O-1\t199.99'));
});

test('docx headers footers and footnotes', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'rich.docx');
  writeDocxRich(path);
  const [text, dataFormat, warnings] = extractText(path);
  assert.equal(dataFormat, 'docx');
  assert.deepEqual(warnings, []);
  for (const expected of ['Header text', 'Footer text', 'Footnote text']) {
    assert.ok(text.includes(expected), expected);
  }
});

test('xlsx date formatting and formulas', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'rich.xlsx');
  writeXlsxRich(path);
  const [text, dataFormat, warnings] = extractText(path);
  assert.equal(dataFormat, 'xlsx');
  assert.deepEqual(warnings, []);
  assert.ok(text.includes('2023-01-01\t10'));
  assert.ok(text.includes('2\t12'));
  assert.ok(text.includes('# 公式'));
  assert.ok(text.includes('Orders!B3\t=SUM(B2:B3)'));
});

test('pdf text stream', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'prd.pdf');
  writePdf(path);
  const [text, dataFormat, warnings] = extractText(path);
  assert.equal(dataFormat, 'pdf');
  assert.deepEqual(warnings, []);
  assert.ok(text.includes('Order requirements'));
  assert.ok(text.includes('minimum 200'));
});

test('legacy office formats are rejected', async (t) => {
  const dir = await tempDir(t);
  for (const [suffix, replacement] of [
    ['.doc', '.docx'],
    ['.xls', '.xlsx'],
  ] as const) {
    if (suffix === '.doc' && hasCommand('antiword')) continue;
    const path = join(dir.path, `legacy${suffix}`);
    writeFileSync(path, 'legacy');
    assert.throws(
      () => extractText(path),
      (error: unknown) =>
        error instanceof Error && error.message.includes(replacement),
    );
  }
});

test('parse docs cli rejects legacy format', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({ run_id: 'R1', project_id: 'P1' }));
  const doc = join(dir.path, 'legacy.doc');
  writeFileSync(doc, 'legacy');
  const result = await runCli([
    'parse-docs',
    '--run-dir', run,
    '--doc', doc,
    '--document-id', 'LEGACY-1',
    '--version', 'v1',
  ]);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes('转换为 .docx'));
});

test('pdf flate compressed stream', async (t) => {
  const dir = await tempDir(t);
  const path = join(dir.path, 'prd.pdf');
  writePdf(path, true);
  const ir = buildDocumentIr(path, 'PDF-1', 'v1');
  const sections = ir['sections'] as Array<Record<string, unknown>>;
  const content = sections.map((section) => section['content']).join('\n');
  assert.ok(content.includes('Order requirements'));
  assert.ok(content.includes('minimum 200'));
  assert.ok(
    ['pypdf', 'pdftotext', 'stdlib-pdf'].includes(String(ir['parse_engine'])),
  );
});

test('xls optional parser', () => {
  const [text, dataFormat, warnings] = extractText(
    repoPath('tools', 'atd', 'tests', 'fixtures', 'orders.xls'),
  );
  assert.equal(dataFormat, 'xls');
  assert.deepEqual(warnings, []);
  assert.ok(text.includes('Order ID\tAmount'));
  assert.ok(text.includes('O-1\t199.99'));
  assert.ok(text.includes('2023-01-01'));
  assert.ok(text.includes('TRUE'));
});

test(
  'encrypted pdf with password',
  { skip: hasCommand('pdftotext') ? false : '需要 pdftotext' },
  (t) => {
    const previous = process.env.ATD_PDF_PASSWORD;
    process.env.ATD_PDF_PASSWORD = 'secret';
    t.after(() => {
      if (previous === undefined) {
        delete process.env.ATD_PDF_PASSWORD;
      } else {
        process.env.ATD_PDF_PASSWORD = previous;
      }
    });
    const [text, dataFormat, warnings] = extractText(
      repoPath('tools', 'atd', 'tests', 'fixtures', 'encrypted.pdf'),
    );
    assert.equal(dataFormat, 'pdf');
    assert.deepEqual(warnings, []);
    assert.ok(text.includes('Order requirements'));
  },
);

test('parse docs cli auto detects docx', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const run = join(dir.path, 'run');
  mkdirSync(join(run, 'artifacts'), { recursive: true });
  writeFileSync(join(run, 'run.json'), JSON.stringify({ run_id: 'R1', project_id: 'P1' }));
  const doc = join(dir.path, 'prd.docx');
  writeDocx(doc);
  const result = await runCli([
    'parse-docs',
    '--run-dir', run,
    '--doc', doc,
    '--document-id', 'DOCX-1',
    '--version', 'v1',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(
    readFileSync(join(run, 'artifacts', 'document-ir.json'), 'utf8'),
  );
  assert.equal(data['format'], 'docx');
});

test('doc diff reads docx text', { skip: CLI_SKIP }, async (t) => {
  const dir = await tempDir(t);
  const old = join(dir.path, 'old.docx');
  const next = join(dir.path, 'new.docx');
  writeDocx(old);
  const document =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/' +
    'wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:r><w:t>changed rule</w:t></w:r></w:p>' +
    '</w:body></w:document>';
  writeZip(next, { 'word/document.xml': document });
  const result = await runCli([
    'doc-diff',
    '--old', old,
    '--new', next,
    '--out', join(dir.path, 'diff.json'),
    '--document-id', 'PRD-1',
    '--old-version', 'v1',
    '--new-version', 'v2',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const diff = JSON.parse(readFileSync(join(dir.path, 'diff.json'), 'utf8'));
  assert.ok(diff['changes']);
});

test('design playbook runs parse docs', () => {
  const text = readFileSync(
    repoPath('packaging', 'claude-code', 'commands', 'design.md'),
    'utf8',
  );
  assert.ok(text.includes('parse-docs'));
  assert.ok(text.includes('document-ir-'));
});
