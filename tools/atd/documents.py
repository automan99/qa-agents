"""确定性 Document IR 与 Interface IR 构建器。"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path

import yaml

from .common import sha256_file, sha256_text, slugify_identifier
from .lifecycle import seal_artifact
from .redaction import redact_text

HTTP_METHODS = {
    "get": "GET",
    "post": "POST",
    "put": "PUT",
    "patch": "PATCH",
    "delete": "DELETE",
    "head": "HEAD",
    "options": "OPTIONS",
}

SUFFIX_FORMATS = {
    ".md": "markdown",
    ".markdown": "markdown",
    ".txt": "text",
    ".text": "text",
    ".pdf": "pdf",
    ".docx": "docx",
    ".xlsx": "xlsx",
}



def _envelope(
    artifact_id: str,
    artifact_type: str,
    document_id: str,
    version: str,
    source_hash: str,
    content: dict,
    project_id: str,
    task_id: str,
    created_at: str,
) -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": artifact_type,
        "schema_version": "1.0",
        "project_id": project_id,
        "task_id": task_id,
        "source_refs": [{"document": f"{document_id}@{version}"}],
        "created_by": "atd-tool-plane",
        "created_at": created_at,
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(content, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "source_hash": source_hash,
    }


def _sections(
    text: str, document_id: str, version: str
) -> list[dict]:
    sections: list[dict] = []
    heading: str | None = None
    level = 1
    buffer: list[str] = []

    def flush() -> None:
        nonlocal heading, level, buffer
        content = "\n".join(buffer).strip()
        if heading is None and not content:
            buffer = []
            return
        section_id = f"SEC-{len(sections) + 1}"
        sections.append(
            {
                "id": section_id,
                "heading": heading,
                "level": level,
                "content": content,
                "source_ref": {
                    "document": document_id,
                    "version": version,
                    "section": heading or section_id,
                },
            }
        )
        buffer = []

    for line in text.splitlines():
        if line.startswith("#"):
            flush()
            stripped = line.lstrip("#")
            level = len(line) - len(stripped)
            heading = stripped.strip()
        else:
            buffer.append(line)
    flush()

    if not sections:
        sections.append(
            {
                "id": "SEC-1",
                "heading": None,
                "level": 1,
                "content": text.strip(),
                "source_ref": {
                    "document": document_id,
                    "version": version,
                    "section": "SEC-1",
                },
            }
        )
    return sections


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _attr(element: ET.Element, name: str) -> str | None:
    for key, value in element.attrib.items():
        if _local_name(key) == name:
            return value
    return None


def _xml_text(element: ET.Element) -> str:
    return "".join(
        node.text or ""
        for node in element.iter()
        if _local_name(node.tag) in ("t", "v")
    )


def _docx_style_names(archive: zipfile.ZipFile) -> dict[str, str]:
    try:
        root = ET.fromstring(archive.read("word/styles.xml"))
    except (KeyError, ET.ParseError):
        return {}
    styles: dict[str, str] = {}
    for style in root.iter():
        if _local_name(style.tag) != "style":
            continue
        style_id = _attr(style, "styleId")
        if not style_id:
            continue
        for child in style:
            if _local_name(child.tag) == "name":
                name = _attr(child, "val")
                if name:
                    styles[style_id] = name
    return styles


def _docx_heading_level(style_id: str | None, styles: dict[str, str]) -> int:
    if not style_id:
        return 0
    name = styles.get(style_id, style_id)
    match = re.match(r"(?i)^(?:heading|标题)\s*([1-6])$", name.strip())
    if match:
        return int(match.group(1))
    if name.strip().lower() == "title":
        return 1
    return 0


def _docx_walk(
    parent: ET.Element, styles: dict[str, str], lines: list[str]
) -> None:
    for child in list(parent):
        tag = _local_name(child.tag)
        if tag == "p":
            text = _xml_text(child).strip()
            level = 0
            for props in child:
                if _local_name(props.tag) != "pPr":
                    continue
                for prop in props:
                    if _local_name(prop.tag) == "pStyle":
                        level = _docx_heading_level(
                            _attr(prop, "val"), styles
                        )
            if level and text:
                lines.append("#" * level + " " + text)
            elif text:
                lines.append(text)
        elif tag == "tbl":
            for row in child:
                if _local_name(row.tag) != "tr":
                    continue
                cells = []
                for cell in row:
                    if _local_name(cell.tag) != "tc":
                        continue
                    cell_text = " ".join(
                        _xml_text(paragraph)
                        for paragraph in cell
                        if _local_name(paragraph.tag) == "p"
                    ).strip()
                    cells.append(cell_text)
                lines.append(" | ".join(cells))
        else:
            _docx_walk(child, styles, lines)


def _docx_lines(element: ET.Element, styles: dict[str, str]) -> list[str]:
    lines: list[str] = []
    _docx_walk(element, styles, lines)
    return lines


def _extract_docx_text(path: Path) -> tuple[str, list[str]]:
    warnings: list[str] = []
    with zipfile.ZipFile(path) as archive:
        try:
            document = ET.fromstring(archive.read("word/document.xml"))
        except (KeyError, ET.ParseError) as exc:
            return "", [f"无法读取 DOCX 正文：{exc}"]
        styles = _docx_style_names(archive)
        lines = _docx_lines(document, styles)

        for label, pattern in (
            ("页眉", "word/header*.xml"),
            ("页脚", "word/footer*.xml"),
        ):
            names = sorted(
                name
                for name in archive.namelist()
                if re.fullmatch(pattern.replace("*", "[^/]+"), name)
            )
            for index, name in enumerate(names, start=1):
                try:
                    part = ET.fromstring(archive.read(name))
                except ET.ParseError:
                    warnings.append(f"无法解析 {name}")
                    continue
                part_lines = _docx_lines(part, styles)
                if part_lines:
                    lines.append(f"# {label} {index}")
                    lines.extend(part_lines)

        for label, part_name, item_tag in (
            ("脚注", "word/footnotes.xml", "footnote"),
            ("尾注", "word/endnotes.xml", "endnote"),
        ):
            if part_name not in archive.namelist():
                continue
            try:
                part = ET.fromstring(archive.read(part_name))
            except ET.ParseError:
                warnings.append(f"无法解析 {part_name}")
                continue
            note_lines: list[str] = []
            for note in part:
                if _local_name(note.tag) != item_tag:
                    continue
                note_lines.extend(_docx_lines(note, styles))
            if note_lines:
                lines.append(f"# {label}")
                lines.extend(note_lines)

    text = "\n".join(lines).strip()
    if not text:
        warnings.append("DOCX 中没有可提取的文本")
    return text, warnings


def _xlsx_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    try:
        root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
    except (KeyError, ET.ParseError):
        return []
    return [
        _xml_text(item)
        for item in root
        if _local_name(item.tag) == "si"
    ]


def _xlsx_relationships(archive: zipfile.ZipFile) -> dict[str, str]:
    try:
        root = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    except (KeyError, ET.ParseError):
        return {}
    mapping: dict[str, str] = {}
    for item in root:
        if _local_name(item.tag) != "Relationship":
            continue
        rel_id = _attr(item, "Id")
        target = _attr(item, "Target")
        if rel_id and target:
            mapping[rel_id] = target
    return mapping


def _column_index(reference: str | None) -> int | None:
    if not reference:
        return None
    match = re.match(r"([A-Z]+)", reference.upper())
    if not match:
        return None
    index = 0
    for char in match.group(1):
        index = index * 26 + (ord(char) - ord("A") + 1)
    return index - 1


_DATE_BUILTIN_IDS = set(range(14, 23)) | set(range(27, 37)) | {
    45,
    46,
    47,
    *range(50, 59),
}


def _xlsx_styles(
    archive: zipfile.ZipFile,
) -> tuple[list[int], dict[int, str]]:
    try:
        root = ET.fromstring(archive.read("xl/styles.xml"))
    except (KeyError, ET.ParseError):
        return [], {}
    custom: dict[int, str] = {}
    for element in root.iter():
        if _local_name(element.tag) != "numFmt":
            continue
        try:
            custom[int(_attr(element, "numFmtId") or -1)] = (
                _attr(element, "formatCode") or ""
            )
        except ValueError:
            continue
    xf_formats: list[int] = []
    for element in root.iter():
        if _local_name(element.tag) != "cellXfs":
            continue
        for xf in element:
            if _local_name(xf.tag) != "xf":
                continue
            try:
                xf_formats.append(int(_attr(xf, "numFmtId") or 0))
            except ValueError:
                xf_formats.append(0)
    return xf_formats, custom


def _scrub_number_format(code: str) -> str:
    return re.sub(r'"[^"]*"|\\.|\[[^\]]*\]', "", code)


def _date_format_info(
    num_fmt_id: int, custom: dict[int, str]
) -> tuple[bool, bool]:
    code = custom.get(num_fmt_id, "")
    if num_fmt_id in _DATE_BUILTIN_IDS:
        return True, False
    if not code:
        return False, False
    scrubbed = _scrub_number_format(code)
    is_date = bool(re.search(r"[ymdhs]", scrubbed, re.I))
    has_time = bool(re.search(r"[hs]", scrubbed, re.I)) or (
        "AM/PM" in code.upper()
    )
    return is_date, has_time


def _excel_serial_to_text(
    value: str, include_time: bool, date1904: bool
) -> str:
    try:
        serial = float(value)
    except (TypeError, ValueError):
        return value
    from datetime import datetime, timedelta

    base = (
        datetime(1904, 1, 1)
        if date1904
        else datetime(1899, 12, 30)
    )
    moment = base + timedelta(days=serial)
    if include_time and abs(serial - int(serial)) > 1e-9:
        return moment.strftime("%Y-%m-%d %H:%M:%S")
    return moment.strftime("%Y-%m-%d")


def _xlsx_rows(
    archive: zipfile.ZipFile,
    sheet_path: str,
    shared: list[str],
    xf_formats: list[int],
    custom_formats: dict[int, str],
    date1904: bool,
) -> tuple[list[str], list[tuple[str, str]]]:
    try:
        root = ET.fromstring(archive.read(sheet_path))
    except (KeyError, ET.ParseError):
        return [], []
    rows: list[str] = []
    formulas: list[tuple[str, str]] = []
    for row in root.iter():
        if _local_name(row.tag) != "row":
            continue
        values: dict[int, str] = {}
        next_index = 0
        for cell in row:
            if _local_name(cell.tag) != "c":
                continue
            reference = _attr(cell, "r")
            index = _column_index(reference)
            if index is None:
                index = next_index
            next_index = index + 1
            cell_type = _attr(cell, "t")
            raw = _xml_text(cell)
            if cell_type == "s":
                try:
                    value = shared[int(raw)]
                except (ValueError, IndexError):
                    value = ""
            elif cell_type == "inlineStr":
                value = raw
            else:
                value = raw
                style_index = _attr(cell, "s")
                if cell_type not in ("str", "b", "e") and value:
                    num_fmt_id = 0
                    try:
                        num_fmt_id = xf_formats[int(style_index)]
                    except (TypeError, ValueError, IndexError):
                        num_fmt_id = 0
                    is_date, include_time = _date_format_info(
                        num_fmt_id, custom_formats
                    )
                    if is_date:
                        value = _excel_serial_to_text(
                            value, include_time, date1904
                        )
            formula = None
            for child in cell:
                if _local_name(child.tag) == "f":
                    formula = (child.text or "").strip()
                    break
            if formula:
                formulas.append((reference or f"R{index + 1}", "=" + formula))
            values[index] = value
        if values:
            width = max(values) + 1
            rows.append("\t".join(values.get(i, "") for i in range(width)))
    return rows, formulas


def _extract_xlsx_text(path: Path) -> tuple[str, list[str]]:
    with zipfile.ZipFile(path) as archive:
        shared = _xlsx_shared_strings(archive)
        relationships = _xlsx_relationships(archive)
        xf_formats, custom_formats = _xlsx_styles(archive)
        date1904 = False
        sheets: list[tuple[str, str]] = []
        try:
            workbook = ET.fromstring(archive.read("xl/workbook.xml"))
            for item in workbook.iter():
                if _local_name(item.tag) == "workbookPr":
                    flag = (_attr(item, "date1904") or "").lower()
                    date1904 = flag in ("1", "true")
                if _local_name(item.tag) != "sheet":
                    continue
                name = _attr(item, "name") or "Sheet"
                rel_id = _attr(item, "id")
                target = relationships.get(rel_id or "")
                if target:
                    target = target.lstrip("/")
                    if not target.startswith("xl/"):
                        target = "xl/" + target
                    sheets.append((name, target))
        except (KeyError, ET.ParseError):
            pass
        if not sheets:
            for candidate in sorted(archive.namelist()):
                if candidate.startswith("xl/worksheets/") and candidate.endswith(
                    ".xml"
                ):
                    sheets.append((Path(candidate).stem, candidate))

        lines: list[str] = []
        all_formulas: list[tuple[str, str, str]] = []
        for name, sheet_path in sheets:
            rows, formulas = _xlsx_rows(
                archive,
                sheet_path,
                shared,
                xf_formats,
                custom_formats,
                date1904,
            )
            lines.append("# " + name)
            lines.extend(rows)
            all_formulas.extend(
                (name, reference, formula)
                for reference, formula in formulas
            )

    if all_formulas:
        lines.append("# 公式")
        lines.extend(
            f"{name}!{reference}\t{formula}"
            for name, reference, formula in all_formulas
        )
    text = "\n".join(lines).strip()
    warnings = [] if text else ["XLSX 中没有可提取的文本"]
    return text, warnings


def _decode_pdf_hex(data: bytes) -> str:
    cleaned = re.sub(rb"\s+", b"", data)
    if len(cleaned) % 2:
        cleaned += b"0"
    try:
        raw = bytes.fromhex(cleaned.decode("ascii"))
    except (ValueError, UnicodeDecodeError):
        return ""
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", errors="replace")
    return raw.decode("latin-1")


def _decode_pdf_literal(data: bytes) -> str:
    output = bytearray()
    index = 0
    while index < len(data):
        byte = data[index]
        if byte != 0x5C:
            output.append(byte)
            index += 1
            continue
        index += 1
        if index >= len(data):
            break
        escaped = data[index]
        simple = {
            ord("n"): 10,
            ord("r"): 13,
            ord("t"): 9,
            ord("b"): 8,
            ord("f"): 12,
            ord("("): 40,
            ord(")"): 41,
            ord("\\"): 92,
        }
        if escaped in simple:
            output.append(simple[escaped])
            index += 1
        elif 0x30 <= escaped <= 0x37:
            digits = bytearray()
            while (
                index < len(data)
                and len(digits) < 3
                and 0x30 <= data[index] <= 0x37
            ):
                digits.append(data[index])
                index += 1
            output.append(int(digits.decode("ascii"), 8) & 0xFF)
        elif escaped in (10, 13):
            index += 1
            if escaped == 13 and index < len(data) and data[index] == 10:
                index += 1
        else:
            output.append(escaped)
            index += 1
    return output.decode("latin-1")


def _pdf_tokens(content: bytes) -> list[tuple[str, str]]:
    tokens: list[tuple[str, str]] = []
    index = 0
    length = len(content)
    while index < length:
        byte = content[index]
        if byte in b" \t\r\n\f\x00":
            index += 1
        elif byte == 0x28:  # (
            depth = 1
            index += 1
            start = index
            while index < length and depth:
                char = content[index]
                if char == 0x5C:
                    index += 2
                    continue
                if char == 0x28:
                    depth += 1
                elif char == 0x29:
                    depth -= 1
                    if depth == 0:
                        break
                index += 1
            raw = content[start:index]
            tokens.append(("str", _decode_pdf_literal(raw)))
            index += 1
        elif byte == 0x3C:  # <
            end = content.find(b">", index + 1)
            if end == -1:
                break
            tokens.append(("str", _decode_pdf_hex(content[index + 1:end])))
            index = end + 1
        elif 65 <= byte <= 90 or 97 <= byte <= 122 or byte in b"'\"*":
            start = index
            while index < length and (
                65 <= content[index] <= 90
                or 97 <= content[index] <= 122
                or content[index] in b"'\"*"
            ):
                index += 1
            tokens.append(("op", content[start:index].decode("latin-1")))
        elif byte == 0x5B:
            tokens.append(("arr", "["))
            index += 1
        elif byte == 0x5D:
            tokens.append(("arr", "]"))
            index += 1
        else:
            index += 1
    return tokens


def _pdf_text_from_content(content: bytes) -> str:
    lines: list[str] = []
    current: list[str] = []
    pending: list[str] = []
    for kind, value in _pdf_tokens(content):
        if kind == "str":
            pending.append(value)
        elif kind == "op":
            if value in ("Tj", "TJ"):
                current.append("".join(pending))
                pending = []
            elif value in ("'", '"'):
                current.append("".join(pending))
                pending = []
                lines.append("".join(current))
                current = []
            elif value in ("Td", "TD", "T*", "ET"):
                if current or pending:
                    current.append("".join(pending))
                    pending = []
                    lines.append("".join(current))
                    current = []
    if current or pending:
        lines.append("".join(current) + "".join(pending))
    return "\n".join(line for line in lines if line.strip())


_PDF_STREAM = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.S)


def _extract_pdf_text(path: Path) -> tuple[str, list[str]]:
    data = Path(path).read_bytes()
    pages: list[str] = []
    for match in _PDF_STREAM.finditer(data):
        raw = match.group(1)
        payload: bytes | None = None
        try:
            payload = zlib.decompress(raw)
        except zlib.error:
            payload = raw
        if payload is None:
            continue
        if b"Tj" not in payload and b"TJ" not in payload:
            continue
        text = _pdf_text_from_content(payload).strip()
        if text:
            pages.append(text)
    if not pages:
        return "", [
            "PDF 中没有可提取的文本"
            "（纯图片、加密或编码不受支持）"
        ]
    text = "\n\n".join(
        f"# 第 {index} 页\n{page}" for index, page in enumerate(pages, start=1)
    )
    return text, []


def _extract_pdf_with_pypdf(
    path: Path,
) -> tuple[str, list[str]] | None:
    try:
        import pypdf  # type: ignore[import-not-found]
    except ImportError:
        return None
    try:
        reader = pypdf.PdfReader(str(path))
    except Exception:
        return None
    if getattr(reader, "is_encrypted", False):
        password = os.environ.get("ATD_PDF_PASSWORD", "")
        try:
            if not reader.decrypt(password):
                return None
        except Exception:
            return None
    pages: list[str] = []
    try:
        for page in reader.pages:
            try:
                text = page.extract_text() or ""
            except Exception:
                text = ""
            if text.strip():
                pages.append(text.strip())
    except Exception:
        return None
    if not pages:
        return None
    return (
        "\n\n".join(
            f"# 第 {index} 页\n{page}"
            for index, page in enumerate(pages, start=1)
        ),
        [],
    )


def _extract_pdf_with_pdftotext(
    path: Path,
) -> tuple[str, list[str]] | None:
    executable = shutil.which("pdftotext")
    if not executable:
        return None
    argv = [executable, "-layout", "-enc", "UTF-8"]
    password = os.environ.get("ATD_PDF_PASSWORD")
    if password:
        argv.extend(["-upw", password])
    argv.extend([str(path), "-"])
    try:
        result = subprocess.run(
            argv,
            capture_output=True,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    text = result.stdout.decode("utf-8", errors="replace")
    pages = [part.strip() for part in text.split("\f") if part.strip()]
    if not pages:
        return None
    return (
        "\n\n".join(
            f"# 第 {index} 页\n{page}"
            for index, page in enumerate(pages, start=1)
        ),
        [],
    )


def _extract_doc_text(path: Path) -> tuple[str, list[str]]:
    executable = shutil.which("antiword")
    if not executable:
        raise ValueError(
            "当前环境不支持旧式 .doc 文档；"
            "请安装 antiword 或转换为 .docx"
        )
    try:
        result = subprocess.run(
            [executable, str(path)],
            capture_output=True,
            timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ValueError(f"无法读取旧式 .doc {path}：{exc}") from exc
    if result.returncode != 0:
        raise ValueError(
            f"无法读取旧式 .doc {path}；请转换为 .docx"
        )
    text = result.stdout.decode("utf-8", errors="replace").strip()
    warnings = [] if text else ["DOC 中没有可提取的文本"]
    return text, warnings


def _extract_xls_text(path: Path) -> tuple[str, list[str]]:
    try:
        import xlrd  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ValueError(
            "旧式 .xls 文档需要可选的 'xlrd' 包；"
            "请安装 requirements-optional.txt 或转换为 .xlsx"
        ) from exc
    try:
        workbook = xlrd.open_workbook(str(path), on_demand=True)
    except Exception as exc:
        raise ValueError(
            f"无法读取旧式 .xls {path}；请转换为 .xlsx：{exc}"
        ) from exc

    lines: list[str] = []
    try:
        for sheet in workbook.sheets():
            lines.append("# " + sheet.name)
            for row_index in range(sheet.nrows):
                values: list[str] = []
                for column_index in range(sheet.ncols):
                    cell = sheet.cell(row_index, column_index)
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        try:
                            moment = xlrd.xldate_as_datetime(
                                cell.value, workbook.datemode
                            )
                            values.append(
                                moment.strftime(
                                    "%Y-%m-%d %H:%M:%S"
                                    if cell.value % 1
                                    else "%Y-%m-%d"
                                )
                            )
                        except Exception:
                            values.append(str(cell.value))
                    elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                        values.append("TRUE" if cell.value else "FALSE")
                    elif cell.ctype == xlrd.XL_CELL_NUMBER:
                        number = cell.value
                        values.append(
                            str(int(number))
                            if float(number).is_integer()
                            else str(number)
                        )
                    else:
                        values.append(str(cell.value))
                lines.append("\t".join(values))
    finally:
        try:
            workbook.release_resources()
        except Exception:
            pass
    text = "\n".join(lines).strip()
    warnings = [] if text else ["XLS 中没有可提取的文本"]
    return text, warnings


def extract_text_detailed(
    path: Path,
) -> tuple[str, str, list[str], str]:
    """返回文本、格式、告警以及实际使用的解析引擎。"""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix == ".doc":
        text, warnings = _extract_doc_text(path)
        return text, "doc", warnings, "antiword"
    if suffix == ".xls":
        text, warnings = _extract_xls_text(path)
        return text, "xls", warnings, "xlrd"

    data_format = SUFFIX_FORMATS.get(suffix, "text")
    if data_format == "pdf":
        for extractor, engine in (
            (_extract_pdf_with_pypdf, "pypdf"),
            (_extract_pdf_with_pdftotext, "pdftotext"),
        ):
            result = extractor(path)
            if result is not None:
                return result[0], "pdf", result[1], engine
        text, warnings = _extract_pdf_text(path)
        return text, "pdf", warnings, "stdlib-pdf"
    if data_format == "docx":
        text, warnings = _extract_docx_text(path)
        return text, "docx", warnings, "stdlib-docx"
    if data_format == "xlsx":
        text, warnings = _extract_xlsx_text(path)
        return text, "xlsx", warnings, "stdlib-xlsx"
    text = path.read_text(encoding="utf-8")
    warnings = [] if text.strip() else ["文档为空"]
    return text, data_format, warnings, "stdlib-text"


def extract_text(path: Path) -> tuple[str, str, list[str]]:
    """返回规范化文本、格式名和解析告警。"""
    text, data_format, warnings, _ = extract_text_detailed(path)
    return text, data_format, warnings


def build_document_ir(
    path: Path,
    document_id: str,
    version: str,
    project_id: str = "UNKNOWN",
    task_id: str = "UNKNOWN",
    created_at: str = "1970-01-01T00:00:00Z",
    text: str | None = None,
    redact_mode: str = "none",
    redact_patterns: list[tuple[str, re.Pattern[str], str]] | None = None,
) -> dict:
    path = Path(path)
    warnings: list[str] = []
    if text is None:
        text, data_format, warnings, engine = extract_text_detailed(path)
        source_hash = sha256_file(path)
    else:
        data_format = SUFFIX_FORMATS.get(path.suffix.lower(), "text")
        source_hash = sha256_text(text)
        engine = "caller"
    redactions: list[dict] = []
    if redact_mode != "none":
        text, redactions = redact_text(
            text, redact_mode, redact_patterns
        )
    sections = _sections(text, document_id, version)
    artifact = _envelope(
        f"DOC-IR-{document_id}",
        "document_ir",
        document_id,
        version,
        source_hash,
        {"sections": sections},
        project_id,
        task_id,
        created_at,
    )
    artifact["document_id"] = document_id
    artifact["document_version"] = version
    artifact["format"] = data_format
    artifact["sections"] = sections
    artifact["redacted"] = bool(redactions)
    artifact["redactions"] = redactions
    artifact["parse_warnings"] = warnings
    artifact["parse_engine"] = engine
    return seal_artifact(artifact)


def _redact_strings(
    value: object,
    mode: str,
    findings: dict[str, int],
    patterns: list[tuple[str, re.Pattern[str], str]] | None = None,
) -> object:
    if isinstance(value, str):
        redacted, counts = redact_text(value, mode, patterns)
        for item in counts:
            findings[item["pattern"]] = (
                findings.get(item["pattern"], 0) + item["count"]
            )
        return redacted
    if isinstance(value, list):
        return [
            _redact_strings(item, mode, findings, patterns) for item in value
        ]
    if isinstance(value, dict):
        return {
            key: _redact_strings(item, mode, findings, patterns)
            for key, item in value.items()
        }
    return value


def _resolve_pointer(document: object, ref: str) -> tuple[object, bool]:
    if not ref.startswith("#/"):
        return None, False
    node = document
    for raw_token in ref[2:].split("/"):
        token = raw_token.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and token in node:
            node = node[token]
        elif isinstance(node, list):
            try:
                node = node[int(token)]
            except (ValueError, IndexError):
                return None, False
        else:
            return None, False
    return node, True


def _resolve_refs(
    value: object, document: object, stack: tuple[str, ...] = ()
) -> object:
    """解析本地 JSON-pointer $ref，并标记循环引用/外部引用。"""
    if isinstance(value, dict):
        ref = value.get("$ref")
        siblings = {
            key: item for key, item in value.items() if key != "$ref"
        }
        if isinstance(ref, str):
            if ref in stack:
                result: dict = {"$ref": ref, "circular": True}
                if siblings:
                    resolved_siblings = _resolve_refs(
                        siblings, document, stack
                    )
                    if isinstance(resolved_siblings, dict):
                        result.update(resolved_siblings)
                return result

            target, found = _resolve_pointer(document, ref)
            if not found:
                result = {"$ref": ref, "resolved": False}
            else:
                resolved_target = _resolve_refs(
                    target, document, stack + (ref,)
                )
                if isinstance(resolved_target, dict):
                    result = dict(resolved_target)
                    result["resolved_from"] = ref
                else:
                    result = {
                        "value": resolved_target,
                        "resolved_from": ref,
                    }
            if siblings:
                resolved_siblings = _resolve_refs(siblings, document, stack)
                if isinstance(resolved_siblings, dict):
                    result.update(resolved_siblings)
            return result
        return {
            key: _resolve_refs(item, document, stack)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_resolve_refs(item, document, stack) for item in value]
    return value


def _openapi_parameter_list(
    raw: object, document: object
) -> list[dict]:
    if not isinstance(raw, list):
        return []
    return [
        _resolve_refs(item, document)
        for item in raw
        if isinstance(item, dict)
    ]


def build_interface_ir(
    path: Path,
    document_id: str,
    version: str,
    project_id: str = "UNKNOWN",
    task_id: str = "UNKNOWN",
    created_at: str = "1970-01-01T00:00:00Z",
    redact_mode: str = "none",
    redact_patterns: list[tuple[str, re.Pattern[str], str]] | None = None,
) -> dict:
    path = Path(path)
    text = path.read_text(encoding="utf-8")
    data = yaml.safe_load(text)
    if not isinstance(data, dict) or not isinstance(data.get("paths"), dict):
        raise ValueError(f"不是包含 paths 的 OpenAPI 文档：{path}")

    interfaces: list[dict] = []
    for api_path, operations in sorted(data["paths"].items()):
        if not isinstance(operations, dict):
            continue
        path_parameters = _openapi_parameter_list(
            operations.get("parameters"), data
        )
        for method, operation in sorted(operations.items()):
            method_upper = HTTP_METHODS.get(method.lower())
            if not method_upper or not isinstance(operation, dict):
                continue
            parameters = path_parameters + _openapi_parameter_list(
                operation.get("parameters"), data
            )
            raw_responses = operation.get("responses", {}) or {}
            responses_by_code: dict[str, object] = {}
            if isinstance(raw_responses, dict):
                for code, detail in raw_responses.items():
                    responses_by_code[str(code)] = detail
            responses = sorted(responses_by_code)
            response_details = {
                code: _resolve_refs(responses_by_code[code], data)
                for code in responses
            }
            interface = {
                "id": (
                    f"IF-{method_upper}-"
                    f"{slugify_identifier(api_path.strip('/'))}"
                ),
                "path": api_path,
                "method": method_upper,
                "parameters": parameters,
                "responses": responses,
                "response_details": response_details,
                "source_refs": [
                    {
                        "document": document_id,
                        "version": version,
                        "path": api_path,
                        "method": method_upper,
                    }
                ],
            }
            operation_id = operation.get("operationId")
            if operation_id:
                interface["operation_id"] = str(operation_id)
            if operation.get("summary"):
                interface["summary"] = str(operation["summary"])
            if operation.get("description"):
                interface["description"] = str(operation["description"])
            tags = operation.get("tags")
            if isinstance(tags, list):
                interface["tags"] = sorted(str(tag) for tag in tags)
            if operation.get("deprecated"):
                interface["deprecated"] = True
            request_body = operation.get("requestBody")
            if isinstance(request_body, dict):
                interface["request_body"] = _resolve_refs(
                    request_body, data
                )
            security = operation.get("security")
            if security is None:
                security = data.get("security")
            if security is not None:
                interface["security"] = _resolve_refs(security, data)
            interfaces.append(interface)

    components = data.get("components")
    raw_schemas = (
        components.get("schemas")
        if isinstance(components, dict)
        else None
    )
    schemas: dict[str, object] = {}
    if isinstance(raw_schemas, dict):
        schemas = {
            str(name): _resolve_refs(
                schema,
                data,
                (f"#/components/schemas/{name}",),
            )
            for name, schema in sorted(raw_schemas.items())
        }

    info_source = data.get("info") if isinstance(data.get("info"), dict) else {}
    info = {
        key: info_source[key]
        for key in ("title", "version", "description")
        if key in info_source
    }
    servers = data.get("servers")
    resolved_servers = _resolve_refs(servers, data) if servers else []

    payload: dict = {
        "interfaces": interfaces,
        "schemas": schemas,
        "info": info,
        "servers": resolved_servers,
    }
    findings: dict[str, int] = {}
    if redact_mode != "none":
        payload = _redact_strings(
            payload, redact_mode, findings, redact_patterns
        )
    interfaces = payload["interfaces"]
    schemas = payload["schemas"]
    info = payload["info"]
    resolved_servers = payload["servers"]

    artifact = _envelope(
        f"IF-IR-{document_id}",
        "interface_ir",
        document_id,
        version,
        sha256_text(text),
        {
            "interfaces": interfaces,
            "schemas": schemas,
            "info": info,
        },
        project_id,
        task_id,
        created_at,
    )
    artifact["document_id"] = document_id
    artifact["document_version"] = version
    artifact["openapi"] = str(data.get("openapi", "") or "")
    artifact["info"] = info
    artifact["servers"] = resolved_servers
    artifact["interfaces"] = interfaces
    artifact["schemas"] = schemas
    artifact["redacted"] = bool(findings)
    artifact["redactions"] = [
        {"pattern": pattern, "count": findings[pattern]}
        for pattern in sorted(findings)
    ]
    return seal_artifact(artifact)
