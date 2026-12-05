"""PDF extraction primitives. Coordinates use PyMuPDF's top-left origin."""
from __future__ import annotations

import io
import re
from dataclasses import dataclass
from typing import Any

import fitz
import pdfplumber
import pytesseract
from PIL import Image

CLAUSE_RE = re.compile(r"(?m)(?=^\s*(\d+(?:\.\d+)+)\b)")


@dataclass
class Extracted:
    pages: list[dict[str, Any]]
    chunks: list[dict[str, Any]]
    tables: list[dict[str, Any]]


def _markdown_table(rows: list[list[str | None]]) -> tuple[list[str], list[list[str]]]:
    clean = [[(cell or "").strip().replace("\n", " ") for cell in row] for row in rows]
    clean = [row for row in clean if any(row)]
    if not clean:
        return [], []
    width = max(map(len, clean))
    clean = [row + [""] * (width - len(row)) for row in clean]
    return clean[0], clean[1:]


def extract_pdf(data: bytes) -> Extracted:
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ValueError("Invalid or unreadable PDF") from exc
    if doc.is_encrypted:
        doc.close()
        raise ValueError("Encrypted PDF is not supported")
    pages: list[dict[str, Any]] = []
    chunks: list[dict[str, Any]] = []
    tables: list[dict[str, Any]] = []
    # Each text fragment carries its original page so a clause can span pages.
    fragments: list[dict[str, Any]] = []
    with pdfplumber.open(io.BytesIO(data)) as plumber:
        for index, page in enumerate(doc):
            page_no = index + 1
            page_text = page.get_text("text").strip()
            kind = "text"
            if len(page_text) < 30:
                pix = page.get_pixmap(matrix=fitz.Matrix(300 / 72, 300 / 72), alpha=False)
                image = Image.open(io.BytesIO(pix.tobytes("png")))
                try:
                    page_text = pytesseract.image_to_string(image).strip()
                except pytesseract.TesseractNotFoundError as exc:
                    raise ValueError("OCR engine missing (install tesseract-ocr)") from exc
                kind = "ocr"
            page_tables: list[dict[str, Any]] = []
            if index < len(plumber.pages):
                ppage = plumber.pages[index]
                for table_num, raw in enumerate(ppage.extract_tables() or [], start=1):
                    header, rows = _markdown_table(raw)
                    if not header:
                        continue
                    markdown = "| " + " | ".join(header) + " |\n| " + " | ".join(["---"] * len(header)) + " |\n"
                    markdown += "\n".join("| " + " | ".join(row) + " |" for row in rows)
                    bbox_plumber = (ppage.find_tables() or [])[table_num - 1].bbox if len(ppage.find_tables() or []) >= table_num else (0, 0, float(page.rect.width), float(page.rect.height))
                    bbox = [bbox_plumber[0], bbox_plumber[1], bbox_plumber[2], bbox_plumber[3]]
                    item = {"page": page_no, "tableHeader": header, "tableRows": rows, "text": markdown, "bbox": bbox, "kind": "table"}
                    page_tables.append(item)
                    tables.append(item)
                    chunks.append({**item, "pageEnd": page_no, "clauseNo": None})
            pages.append({"page": page_no, "text": page_text, "kind": kind})
            if kind == "ocr":
                # OCR text has no reliable vector text boxes; mark the whole page.
                fragments.append({"page": page_no, "text": page_text, "bbox": [0, 0, page.rect.width, page.rect.height], "kind": kind})
                continue
            # Remove detected table regions before clause splitting.
            for block in page.get_text("dict")["blocks"]:
                if "lines" not in block:
                    continue
                x0, y0, x1, y1 = block["bbox"]
                if any(not (x1 < t["bbox"][0] or x0 > t["bbox"][2] or y1 < t["bbox"][1] or y0 > t["bbox"][3]) for t in page_tables):
                    continue
                text = "\n".join("".join(span["text"] for span in line["spans"]) for line in block["lines"]).strip()
                if text:
                    fragments.append({"page": page_no, "text": text, "bbox": [x0, y0, x1, y1], "kind": "text"})
    doc.close()

    # Combine page text in reading order; clauses remain intact across page breaks.
    combined = "\n".join(f["text"] for f in fragments)
    if not combined.strip() and not tables:
        raise ValueError("No extractable text found in PDF")
    fragment_ranges: list[tuple[int, int, dict[str, Any]]] = []
    cursor = 0
    for fragment in fragments:
        end = cursor + len(fragment["text"])
        fragment_ranges.append((cursor, end, fragment))
        cursor = end + 1
    matches = list(re.finditer(r"(?m)^\s*(\d+(?:\.\d+)+)\b", combined))
    if matches:
        for i, match in enumerate(matches):
            start, end = match.start(), matches[i + 1].start() if i + 1 < len(matches) else len(combined)
            text = combined[start:end].strip()
            involved = [f for frag_start, frag_end, f in fragment_ranges if start < frag_end and end > frag_start]
            if not text:
                continue
            first_page = involved[0]["page"] if involved else 1
            last_page = involved[-1]["page"] if involved else first_page
            chunks.append({"page": first_page, "pageEnd": last_page, "clauseNo": match.group(1), "kind": "ocr" if any(f["kind"] == "ocr" for f in involved) else "text", "text": text, "bbox": [f["bbox"] for f in involved]})
    elif combined.strip():
        for f in fragments:
            chunks.append({"page": f["page"], "pageEnd": f["page"], "clauseNo": None, "kind": f["kind"], "text": f["text"], "bbox": [f["bbox"]]})
    return Extracted(pages=pages, chunks=chunks, tables=tables)
