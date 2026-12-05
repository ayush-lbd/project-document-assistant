import io
import pytest
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from app.extractor import extract_pdf

def pdf_with(draw):
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=letter)
    draw(c)
    c.save()
    return buffer.getvalue()

def test_clause_split_and_cross_page_carry():
    def draw(c):
        c.drawString(60, 740, "4.12.3 The contractor shall perform road quality checks with sufficient detail.")
        c.showPage()
        c.drawString(60, 740, "The clause continues on this page with appropriate records and review.")
        c.drawString(60, 700, "4.12.4 A separate requirement with more than thirty characters of text.")
    result = extract_pdf(pdf_with(draw))
    clauses = [x for x in result.chunks if x["clauseNo"]]
    assert [x["clauseNo"] for x in clauses] == ["4.12.3", "4.12.4"]
    assert clauses[0]["page"] == 1 and clauses[0]["pageEnd"] == 2

def test_table_kept_as_single_structured_chunk():
    def draw(c):
        c.drawString(60, 750, "Quality control frequency table for each pavement layer")
        x, y, widths, rh = 60, 700, [130, 150], 28
        rows = [["Layer", "Frequency"], ["GSB", "One per 500 m"], ["WMM", "One per 300 m"]]
        for ri, row in enumerate(rows):
            xx = x
            for ci, value in enumerate(row):
                c.rect(xx, y-ri*rh, widths[ci], -rh)
                c.drawString(xx+5, y-ri*rh-18, value)
                xx += widths[ci]
    result = extract_pdf(pdf_with(draw))
    table_chunks = [chunk for chunk in result.chunks if chunk["kind"] == "table"]
    assert len(table_chunks) == 1
    assert table_chunks[0]["tableRows"] == [["GSB", "One per 500 m"], ["WMM", "One per 300 m"]]

def test_low_text_page_is_ocr_flagged(monkeypatch):
    from PIL import Image
    def draw(c):
        c.showPage()
    monkeypatch.setattr("app.extractor.pytesseract.image_to_string", lambda image: "OCR page content " * 4)
    result = extract_pdf(pdf_with(draw))
    assert result.pages[0]["kind"] == "ocr"
    assert any(chunk["kind"] == "ocr" for chunk in result.chunks)
