import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path
from unittest import mock

try:
    import pypdf
except ImportError:  # pragma: no cover - optional development dependency
    pypdf = None

try:
    import xlrd  # noqa: F401
    import xlwt
except ImportError:  # pragma: no cover - optional development dependencies
    xlwt = None

from tools.atd.documents import (
    build_document_ir,
    build_interface_ir,
    extract_text,
)
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
SCHEMAS = ROOT / "schemas"


def write_docx(path: Path) -> None:
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main"><w:body>'
        "<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>"
        "<w:r><w:t>Order</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>minimum 200</w:t></w:r></w:p>"
        "<w:p><w:pPr><w:pStyle w:val=\"Heading2\"/></w:pPr>"
        "<w:r><w:t>Cancel</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>before payment</w:t></w:r></w:p>"
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        "</w:body></w:document>"
    )
    styles = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<w:styles xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main">'
        '<w:style w:type="paragraph" w:styleId="Heading1">'
        '<w:name w:val="heading 1"/></w:style>'
        '<w:style w:type="paragraph" w:styleId="Heading2">'
        '<w:name w:val="heading 2"/></w:style>'
        "</w:styles>"
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", document)
        archive.writestr("word/styles.xml", styles)


def write_docx_rich(path: Path) -> None:
    namespace = (
        'xmlns:w="http://schemas.openxmlformats.org/'
        'wordprocessingml/2006/main"'
    )
    document = (
        f'<?xml version="1.0" encoding="UTF-8"?><w:document {namespace}>'
        "<w:body><w:p><w:r><w:t>Body text</w:t></w:r></w:p>"
        "<w:p><w:r><w:t>ref</w:t></w:r>"
        "<w:r><w:footnoteReference w:id=\"1\"/></w:r></w:p>"
        "</w:body></w:document>"
    )
    header = (
        f'<?xml version="1.0" encoding="UTF-8"?><w:hdr {namespace}>'
        "<w:p><w:r><w:t>Header text</w:t></w:r></w:p></w:hdr>"
    )
    footer = (
        f'<?xml version="1.0" encoding="UTF-8"?><w:ftr {namespace}>'
        "<w:p><w:r><w:t>Footer text</w:t></w:r></w:p></w:ftr>"
    )
    footnotes = (
        f'<?xml version="1.0" encoding="UTF-8"?><w:footnotes {namespace}>'
        "<w:footnote w:id=\"1\"><w:p><w:r><w:t>Footnote text</w:t></w:r>"
        "</w:p></w:footnote></w:footnotes>"
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", document)
        archive.writestr("word/header1.xml", header)
        archive.writestr("word/footer1.xml", footer)
        archive.writestr("word/footnotes.xml", footnotes)


def write_xlsx(path: Path) -> None:
    workbook = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/'
        '2006/relationships"><sheets>'
        '<sheet name="Orders" sheetId="1" r:id="rId1"/>'
        "</sheets></workbook>"
    )
    relationships = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/'
        'package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/'
        'officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    shared = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main" count="2" uniqueCount="2">'
        "<si><t>Order ID</t></si><si><t>Amount</t></si></sst>"
    )
    sheet = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main"><sheetData>'
        '<row r="1"><c r="A1" t="s"><v>0</v></c>'
        '<c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" t="inlineStr"><is><t>O-1</t></is></c>'
        '<c r="B2"><v>199.99</v></c></row>'
        "</sheetData></worksheet>"
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("xl/workbook.xml", workbook)
        archive.writestr("xl/_rels/workbook.xml.rels", relationships)
        archive.writestr("xl/sharedStrings.xml", shared)
        archive.writestr("xl/worksheets/sheet1.xml", sheet)


def write_xlsx_rich(path: Path) -> None:
    workbook = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/'
        '2006/relationships"><sheets>'
        '<sheet name="Orders" sheetId="1" r:id="rId1"/>'
        "</sheets></workbook>"
    )
    relationships = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/'
        'package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/'
        'officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    shared = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main" count="2" uniqueCount="2">'
        "<si><t>Date</t></si><si><t>Total</t></si></sst>"
    )
    styles = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main">'
        '<numFmts count="1"><numFmt numFmtId="164" '
        'formatCode="yyyy-mm-dd"/></numFmts>'
        '<cellXfs count="2">'
        '<xf numFmtId="0" xfId="0"/>'
        '<xf numFmtId="164" xfId="0"/>'
        "</cellXfs></styleSheet>"
    )
    sheet = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/'
        'spreadsheetml/2006/main"><sheetData>'
        '<row r="1"><c r="A1" t="s"><v>0</v></c>'
        '<c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" s="1"><v>44927</v></c>'
        '<c r="B2"><v>10</v></c></row>'
        '<row r="3"><c r="A3"><v>2</v></c>'
        '<c r="B3"><f>SUM(B2:B3)</f><v>12</v></c></row>'
        "</sheetData></worksheet>"
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("xl/workbook.xml", workbook)
        archive.writestr("xl/_rels/workbook.xml.rels", relationships)
        archive.writestr("xl/sharedStrings.xml", shared)
        archive.writestr("xl/styles.xml", styles)
        archive.writestr("xl/worksheets/sheet1.xml", sheet)


def write_xls(path: Path) -> None:
    workbook = xlwt.Workbook()
    sheet = workbook.add_sheet("Orders")
    sheet.write(0, 0, "Order ID")
    sheet.write(0, 1, "Amount")
    sheet.write(1, 0, "O-1")
    sheet.write(1, 1, 199.99)
    date_style = xlwt.easyxf(num_format_str="YYYY-MM-DD")
    sheet.write(2, 0, 44927, date_style)
    workbook.save(str(path))


def write_pdf(path: Path, compressed: bool = False) -> None:
    content = (
        "BT /F1 12 Tf 72 720 Td (Order requirements) Tj "
        "0 -18 Td (minimum 200) Tj ET"
    ).encode("latin-1")
    if compressed:
        stream = zlib.compress(content)
        filter_clause = " /Filter /FlateDecode"
    else:
        stream = content
        filter_clause = ""
    objects = []
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objects.append(
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"
    )
    objects.append(
        f"<< /Length {len(stream)}{filter_clause} >>\nstream\n".encode("ascii")
        + stream
        + b"\nendstream"
    )
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    data = bytearray(b"%PDF-1.4\n")
    offsets = []
    for index, body in enumerate(objects, start=1):
        offsets.append(len(data))
        data += f"{index} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref_start = len(data)
    data += f"xref\n0 {len(objects) + 1}\n".encode("ascii")
    data += b"0000000000 65535 f \n"
    for offset in offsets:
        data += f"{offset:010d} 00000 n \n".encode("ascii")
    data += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_start}\n%%EOF\n"
    ).encode("ascii")
    path.write_bytes(bytes(data))


def write_encrypted_pdf(path: Path, password: str) -> None:
    plain = path.with_suffix(".plain.pdf")
    write_pdf(plain)
    reader = pypdf.PdfReader(str(plain))
    writer = pypdf.PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(password)
    writer.write(str(path))
    plain.unlink()


class DocumentIrTest(unittest.TestCase):
    def test_markdown_sections(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "prd.md"
            path.write_text(
                "# Order\nminimum 200\n\n## Cancel\nbefore payment",
                encoding="utf-8",
            )
            ir = build_document_ir(path, "PRD-1", "v1")
            self.assertEqual(len(ir["sections"]), 2)
            self.assertEqual(ir["sections"][0]["heading"], "Order")
            self.assertEqual(ir["sections"][1]["heading"], "Cancel")
            errors = validate_artifact(
                ir, SCHEMAS / "document-ir.schema.json", SCHEMAS
            )
            self.assertEqual(errors, [])

    def test_headingless_document_has_one_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "notes.txt"
            path.write_text("plain text", encoding="utf-8")
            ir = build_document_ir(path, "NOTE-1", "v1")
            self.assertEqual(len(ir["sections"]), 1)
            self.assertFalse(ir["sections"][0]["heading"])

    def test_openapi_interfaces(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "api.yaml"
            path.write_text(
                "openapi: 3.0.0\n"
                "info:\n  title: Orders\n  version: 1.0.0\n"
                "paths:\n"
                "  /orders:\n"
                "    get:\n"
                "      responses:\n        '200':\n          description: ok\n"
                "    post:\n"
                "      responses:\n        '201':\n          description: created\n",
                encoding="utf-8",
            )
            ir = build_interface_ir(path, "API-1", "v1")
            self.assertEqual(
                {(item["path"], item["method"]) for item in ir["interfaces"]},
                {("/orders", "GET"), ("/orders", "POST")},
            )
            errors = validate_artifact(
                ir, SCHEMAS / "interface-ir.schema.json", SCHEMAS
            )
            self.assertEqual(errors, [])

    def test_openapi_redacts_parameter_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "api.yaml"
            path.write_text(
                "openapi: 3.0.0\n"
                "info:\n  title: Orders\n  version: 1.0.0\n"
                "paths:\n"
                "  /orders:\n"
                "    post:\n"
                "      parameters:\n"
                "        - name: X-Api-Key\n"
                "          in: header\n"
                "          example: AKIA1234567890ABCDEF\n"
                "      responses:\n        '200':\n          description: ok\n",
                encoding="utf-8",
            )
            ir = build_interface_ir(
                path, "API-1", "v1", redact_mode="secrets"
            )
            serialized = json.dumps(ir, ensure_ascii=False)
            self.assertNotIn("AKIA1234567890ABCDEF", serialized)
            self.assertTrue(ir["redacted"])
            self.assertTrue(ir["redactions"])
            errors = validate_artifact(
                ir, SCHEMAS / "interface-ir.schema.json", SCHEMAS
            )
            self.assertEqual(errors, [])

    def test_openapi_resolves_components_and_refs(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "api.yaml"
            path.write_text(
                "openapi: 3.0.3\n"
                "info:\n  title: Orders\n  version: 1.0.0\n"
                "components:\n"
                "  schemas:\n"
                "    Money:\n"
                "      type: object\n"
                "      required: [amount, currency]\n"
                "      properties:\n"
                "        amount:\n          type: number\n          minimum: 0\n"
                "        currency:\n          type: string\n"
                "          enum: [CNY, USD]\n"
                "    Order:\n"
                "      type: object\n"
                "      properties:\n"
                "        id:\n          type: string\n"
                "        total:\n"
                "          $ref: '#/components/schemas/Money'\n"
                "        parent:\n"
                "          $ref: '#/components/schemas/Order'\n"
                "  parameters:\n"
                "    OrderId:\n"
                "      name: order_id\n"
                "      in: path\n"
                "      required: true\n"
                "      schema:\n        type: string\n"
                "  requestBodies:\n"
                "    CreateOrder:\n"
                "      required: true\n"
                "      content:\n"
                "        application/json:\n"
                "          schema:\n"
                "            $ref: '#/components/schemas/Order'\n"
                "  responses:\n"
                "    OrderResponse:\n"
                "      description: order detail\n"
                "      content:\n"
                "        application/json:\n"
                "          schema:\n"
                "            $ref: '#/components/schemas/Order'\n"
                "paths:\n"
                "  /orders/{order_id}:\n"
                "    parameters:\n"
                "      - $ref: '#/components/parameters/OrderId'\n"
                "    get:\n"
                "      operationId: getOrder\n"
                "      summary: Get an order\n"
                "      tags: [orders]\n"
                "      deprecated: true\n"
                "      responses:\n"
                "        '200':\n"
                "          $ref: '#/components/responses/OrderResponse'\n"
                "    post:\n"
                "      operationId: createOrder\n"
                "      requestBody:\n"
                "        $ref: '#/components/requestBodies/CreateOrder'\n"
                "      responses:\n"
                "        '201':\n"
                "          description: created\n"
                "          content:\n"
                "            application/json:\n"
                "              schema:\n"
                "                $ref: '#/components/schemas/Order'\n",
                encoding="utf-8",
            )
            ir = build_interface_ir(path, "API-1", "v1")
            by_method = {item["method"]: item for item in ir["interfaces"]}

            order_schema = ir["schemas"]["Order"]
            money = order_schema["properties"]["total"]
            self.assertEqual(
                money["resolved_from"], "#/components/schemas/Money"
            )
            self.assertEqual(money["properties"]["amount"]["minimum"], 0)
            self.assertTrue(order_schema["properties"]["parent"]["circular"])

            get = by_method["GET"]
            self.assertEqual(get["operation_id"], "getOrder")
            self.assertEqual(get["summary"], "Get an order")
            self.assertEqual(get["tags"], ["orders"])
            self.assertTrue(get["deprecated"])
            self.assertEqual(get["parameters"][0]["name"], "order_id")
            self.assertEqual(
                get["response_details"]["200"]["description"],
                "order detail",
            )
            self.assertEqual(
                get["response_details"]["200"]["content"]["application/json"][
                    "schema"
                ]["resolved_from"],
                "#/components/schemas/Order",
            )

            post = by_method["POST"]
            self.assertTrue(post["request_body"]["required"])
            self.assertEqual(
                post["request_body"]["content"]["application/json"]["schema"][
                    "resolved_from"
                ],
                "#/components/schemas/Order",
            )
            errors = validate_artifact(
                ir, SCHEMAS / "interface-ir.schema.json", SCHEMAS
            )
            self.assertEqual(errors, [])

    def test_openapi_external_ref_is_marked_unresolved(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "api.yaml"
            path.write_text(
                "openapi: 3.0.0\n"
                "info:\n  title: Orders\n  version: 1.0.0\n"
                "paths:\n"
                "  /orders:\n"
                "    get:\n"
                "      responses:\n"
                "        '200':\n"
                "          description: ok\n"
                "          content:\n"
                "            application/json:\n"
                "              schema:\n"
                "                $ref: './external.yaml#/Order'\n",
                encoding="utf-8",
            )
            ir = build_interface_ir(path, "API-1", "v1")
            schema = ir["interfaces"][0]["response_details"]["200"][
                "content"
            ]["application/json"]["schema"]
            self.assertFalse(schema["resolved"])
            self.assertEqual(schema["$ref"], "./external.yaml#/Order")

    def test_parse_docs_openapi_redacts_by_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}),
                encoding="utf-8",
            )
            doc = root / "api.yaml"
            doc.write_text(
                "openapi: 3.0.0\n"
                "info:\n  title: Orders\n  version: 1.0.0\n"
                "paths:\n"
                "  /orders:\n"
                "    get:\n"
                "      parameters:\n"
                "        - name: X-Api-Key\n"
                "          in: header\n"
                "          example: AKIA1234567890ABCDEF\n"
                "      responses:\n        '200':\n          description: ok\n",
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "parse-docs",
                    "--run-dir",
                    str(run),
                    "--doc",
                    str(doc),
                    "--document-id",
                    "API-1",
                    "--version",
                    "v1",
                    "--format",
                    "openapi",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(
                (run / "artifacts" / "interface-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertNotIn(
                "AKIA1234567890ABCDEF", json.dumps(data, ensure_ascii=False)
            )
            self.assertTrue(data["redactions"])

    def test_parse_docs_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps(
                    {"run_id": "R1", "project_id": "P1", "task_id": "R1"}
                ),
                encoding="utf-8",
            )
            doc = root / "prd.md"
            doc.write_text("# Order\nminimum 200", encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "parse-docs",
                    "--run-dir",
                    str(run),
                    "--doc",
                    str(doc),
                    "--document-id",
                    "PRD-1",
                    "--version",
                    "v1",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((run / "artifacts" / "document-ir.json").exists())

    def test_docx_headings_and_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "prd.docx"
            write_docx(path)
            ir = build_document_ir(path, "DOCX-1", "v1")
            self.assertEqual(ir["format"], "docx")
            self.assertEqual(
                [section["heading"] for section in ir["sections"]],
                ["Order", "Cancel"],
            )
            self.assertIn("minimum 200", ir["sections"][0]["content"])
            self.assertIn("A | B", ir["sections"][1]["content"])
            self.assertEqual(
                validate_artifact(
                    ir, SCHEMAS / "document-ir.schema.json", SCHEMAS
                ),
                [],
            )

    def test_xlsx_sheets(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orders.xlsx"
            write_xlsx(path)
            ir = build_document_ir(path, "XLSX-1", "v1")
            self.assertEqual(ir["format"], "xlsx")
            self.assertEqual(len(ir["sections"]), 1)
            self.assertEqual(ir["sections"][0]["heading"], "Orders")
            self.assertIn("Order ID\tAmount", ir["sections"][0]["content"])
            self.assertIn("O-1\t199.99", ir["sections"][0]["content"])

    def test_docx_headers_footers_and_footnotes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rich.docx"
            write_docx_rich(path)
            text, data_format, warnings = extract_text(path)
            self.assertEqual(data_format, "docx")
            self.assertEqual(warnings, [])
            for expected in ("Header text", "Footer text", "Footnote text"):
                self.assertIn(expected, text)

    def test_xlsx_date_formatting_and_formulas(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rich.xlsx"
            write_xlsx_rich(path)
            text, data_format, warnings = extract_text(path)
            self.assertEqual(data_format, "xlsx")
            self.assertEqual(warnings, [])
            self.assertIn("2023-01-01\t10", text)
            self.assertIn("2\t12", text)
            self.assertIn("# 公式", text)
            self.assertIn("Orders!B3\t=SUM(B2:B3)", text)

    def test_pdf_text_stream(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "prd.pdf"
            write_pdf(path)
            text, data_format, warnings = extract_text(path)
            self.assertEqual(data_format, "pdf")
            self.assertEqual(warnings, [])
            self.assertIn("Order requirements", text)
            self.assertIn("minimum 200", text)

    def test_legacy_office_formats_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            for suffix, replacement in ((".doc", ".docx"), (".xls", ".xlsx")):
                if suffix == ".doc" and shutil.which("antiword"):
                    continue
                path = Path(tmp) / f"legacy{suffix}"
                path.write_bytes(b"legacy")
                with self.assertRaises(ValueError) as caught:
                    extract_text(path)
                self.assertIn(replacement, str(caught.exception))

    def test_parse_docs_cli_rejects_legacy_format(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}),
                encoding="utf-8",
            )
            doc = root / "legacy.doc"
            doc.write_bytes(b"legacy")
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "parse-docs",
                    "--run-dir",
                    str(run),
                    "--doc",
                    str(doc),
                    "--document-id",
                    "LEGACY-1",
                    "--version",
                    "v1",
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("转换为 .docx", result.stderr)

    def test_pdf_flate_compressed_stream(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "prd.pdf"
            write_pdf(path, compressed=True)
            ir = build_document_ir(path, "PDF-1", "v1")
            content = "\n".join(
                section["content"] for section in ir["sections"]
            )
            self.assertIn("Order requirements", content)
            self.assertIn("minimum 200", content)
            self.assertIn(
                ir["parse_engine"],
                {"pypdf", "pdftotext", "stdlib-pdf"},
            )

    @unittest.skipUnless(xlwt is not None, "xlwt/xlrd not installed")
    def test_xls_optional_parser(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "orders.xls"
            write_xls(path)
            text, data_format, warnings = extract_text(path)
            self.assertEqual(data_format, "xls")
            self.assertEqual(warnings, [])
            self.assertIn("Order ID\tAmount", text)
            self.assertIn("O-1\t199.99", text)
            self.assertIn("2023-01-01", text)

    @unittest.skipUnless(pypdf is not None, "pypdf not installed")
    def test_encrypted_pdf_with_password(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "encrypted.pdf"
            write_encrypted_pdf(path, "secret")
            with mock.patch.dict(
                os.environ, {"ATD_PDF_PASSWORD": "secret"}, clear=False
            ):
                text, data_format, warnings = extract_text(path)
            self.assertEqual(data_format, "pdf")
            self.assertEqual(warnings, [])
            self.assertIn("Order requirements", text)

    def test_parse_docs_cli_auto_detects_docx(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1"}),
                encoding="utf-8",
            )
            doc = root / "prd.docx"
            write_docx(doc)
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "parse-docs",
                    "--run-dir",
                    str(run),
                    "--doc",
                    str(doc),
                    "--document-id",
                    "DOCX-1",
                    "--version",
                    "v1",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(
                (run / "artifacts" / "document-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(data["format"], "docx")

    def test_doc_diff_reads_docx_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "old.docx"
            new = root / "new.docx"
            write_docx(old)
            document = (
                '<w:document xmlns:w="http://schemas.openxmlformats.org/'
                'wordprocessingml/2006/main"><w:body>'
                "<w:p><w:r><w:t>changed rule</w:t></w:r></w:p>"
                "</w:body></w:document>"
            )
            with zipfile.ZipFile(new, "w") as archive:
                archive.writestr("word/document.xml", document)
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "doc-diff",
                    "--old",
                    str(old),
                    "--new",
                    str(new),
                    "--out",
                    str(root / "diff.json"),
                    "--document-id",
                    "PRD-1",
                    "--old-version",
                    "v1",
                    "--new-version",
                    "v2",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            diff = json.loads(
                (root / "diff.json").read_text(encoding="utf-8")
            )
            self.assertTrue(diff["changes"])

    def test_design_playbook_runs_parse_docs(self):
        text = (
            ROOT / "packaging/claude-code/commands/design.md"
        ).read_text(encoding="utf-8")
        self.assertIn("parse-docs", text)
        self.assertIn("document-ir-", text)


if __name__ == "__main__":
    unittest.main()
