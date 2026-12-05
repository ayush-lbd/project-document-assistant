#!/usr/bin/env python3
"""Generate a repeatable fictional road-project corpus (25 PDFs, ~600 pages)."""
from __future__ import annotations
import argparse, json, re
from datetime import date
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parents[1]

def write_doc(path: Path, title: str, pages: int, *, clauses=(), table=False, scanned=False, package="all"):
    path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    for p in range(1, pages + 1):
        if scanned:
            image = Image.new("RGB", (1240, 1754), "white")
            d = ImageDraw.Draw(image)
            try: font = ImageFont.truetype("DejaVuSans.ttf", 30)
            except OSError: font = ImageFont.load_default()
            d.text((100, 120), title, fill="black", font=font)
            d.text((100, 220), f"Page {p}: Scanned field instruction for the fictional North-South Highway.", fill="black", font=font)
            d.text((100, 300), "Check the layer thickness, moisture content and compaction records.", fill="black", font=font)
            tmp = path.with_suffix(".page.png")
            image.save(tmp)
            c.drawImage(str(tmp), 0, 0, width=w, height=h)
            tmp.unlink()
        else:
            c.setFont("Helvetica-Bold", 15); c.drawString(20*mm, h-20*mm, title)
            c.setFont("Helvetica", 9); c.drawString(20*mm, h-27*mm, f"Package: {package}    Controlled sample document")
            if p == 1 and clauses:
                y = h-45*mm
                for clause_no, text in clauses:
                    c.setFont("Helvetica-Bold", 10); c.drawString(20*mm, y, clause_no); y -= 6*mm
                    c.setFont("Helvetica", 9)
                    for line in textwrap_lines(text, 90):
                        c.drawString(20*mm, y, line); y -= 5*mm
            elif p == 1 and table:
                rows = [["Layer", "Test frequency", "Acceptance"], ["Embankment", "1 per 500 m", "95% MDD"], ["Subgrade", "1 per 300 m", "97% MDD"], ["GSB", "1 per 500 m", "Gradation and density"], ["WMM", "1 per 300 m", "Gradation and density"], ["DBM", "1 per 250 t", "Marshall properties"], ["BC", "1 per 200 t", "Thickness and density"]]
                x0, y0, rh = 20*mm, h-50*mm, 10*mm
                widths = [45*mm, 45*mm, 70*mm]
                for ri, row in enumerate(rows):
                    x = x0
                    for ci, value in enumerate(row):
                        c.setFillColor(colors.lightgrey if ri == 0 else colors.white)
                        c.rect(x, y0-(ri+1)*rh, widths[ci], rh, fill=1, stroke=1)
                        c.setFillColor(colors.black); c.setFont("Helvetica-Bold" if ri == 0 else "Helvetica", 8)
                        c.drawString(x+2*mm, y0-(ri+1)*rh+3*mm, value)
                        x += widths[ci]
            else:
                c.setFont("Helvetica", 9)
                for line in range(32):
                    c.drawString(20*mm, h-(40+line*7)*mm, f"{title}: controlled project requirement and records reference {p}.{line+1}.")
            c.setFont("Helvetica", 8); c.drawCentredString(w/2, 12*mm, f"Page {p}")
        c.showPage()
    c.save()

def textwrap_lines(text, width):
    words, line, lines = text.split(), "", []
    for word in words:
        if len(line)+len(word)+1 > width: lines.append(line); line=word
        else: line = (line+" "+word).strip()
    if line: lines.append(line)
    return lines

def generate(out: Path):
    docs=[]
    def add(doc_id, title, kind, pages, *, clauses=(), table=False, scanned=False, package="all", issue="2024-01-01", effective=None, amends=None):
        fname = f"{doc_id}.pdf"
        write_doc(out/fname, title, pages, clauses=clauses, table=table, scanned=scanned, package=package)
        docs.append({"docId":doc_id,"title":title,"file":fname,"docType":kind,"issueDate":issue,"effectiveDate":effective or issue,"package":package,"pageCount":pages,"amends":amends,"contains":[x[0] for x in clauses] if clauses else (["quality-frequency-table"] if table else (["ocr-field-instruction"] if scanned else []))})
    add("contract", "North-South Highway Contract Conditions", "contract", 40, clauses=[("4.12.3", "The contractor shall maintain quality records for every pavement layer and submit them weekly."), ("13.3", "The Engineer shall approve traffic diversion plans before commencement of the work.")])
    add("spec", "Technical Specification for Road Works", "spec", 80, clauses=[("4.12.3", "Compaction shall achieve 95 percent of modified maximum dry density."), ("13.3", "Bituminous mix shall be laid at the approved temperature and compacted before cooling.")])
    add("quality", "Project Quality Manual", "quality_manual", 32, table=True)
    amendment_targets=[("spec","4.12.3","2024-06-01","Compaction requirement raised to 97 percent."),("spec","13.3","2024-07-01","Minimum laying temperature increased to 140 degrees C."),("contract","4.12.3","2024-08-01","Weekly records shall include geotagged test locations."),("spec","4.12.3","2024-09-01","Compaction requirement updated to 98 percent; this chains the earlier amendment."),("contract","13.3","2024-10-01","Traffic plans also require local authority concurrence."),("spec","7.2.1","2024-11-01","New aggregate test procedure applies to all lots.")]
    for i,(target,clause,effective,summary) in enumerate(amendment_targets,1):
        add(f"circ-{i}",f"Circular {i:02d}: Amendment to {clause}","circular",8,clauses=[(clause,summary)],issue=effective,effective=effective,amends={"docId":target,"clauseNo":clause,"changeSummary":summary})
    for i in range(1,9):
        package="Package 1" if i%2 else "Package 2"
        add(f"minutes-{i}",f"Site Meeting Minutes {i:02d}","minutes",8,package=package,issue=f"2024-{(i%12)+1:02d}-15")
    add("scan-1","Scanned Field Quality Note A","quality_manual",1,scanned=True,issue="2024-05-20")
    add("scan-2","Scanned Field Quality Note B","quality_manual",1,scanned=True,issue="2024-06-20")
    # Five supplementary registers bring the generated corpus to 25 documents and 600 pages.
    for i, pages in enumerate([12,12,12,12,11,11],1):
        add(f"register-{i}",f"Construction Register {i:02d}","minutes",pages,issue="2024-03-01")
    # Increase supplementary registers to 286 pages combined.
    for item, n in zip(docs[-6:], [48,48,48,48,47,47]):
        (out/item["file"]).unlink(missing_ok=True)
        item["pageCount"] = n
        write_doc(out/item["file"], item["title"], n, package=item["package"])
    # The corpus has 25 PDFs total and exactly 600 pages.
    total=sum(d["pageCount"] for d in docs)
    # Bring page total from current count to 600 by extending last register.
    if total < 600:
        last=docs[-1]; last["pageCount"] += 600-total
        (out/last["file"]).unlink(missing_ok=True)
        write_doc(out/last["file"],last["title"],last["pageCount"])
    manifest={"project":"North-South Highway fictional sample","generated":"2026-12-05","documents":docs,"notes":["Synthetic content for development and evaluation only.","Circular effectiveDate is the sample in-force date.","Two scan PDFs contain image-only pages."]}
    (out/"manifest.json").write_text(json.dumps(manifest,indent=2),encoding="utf-8")
    print(f"Generated {len(docs)} PDFs and {sum(d['pageCount'] for d in docs)} pages in {out}")

if __name__ == "__main__":
    parser=argparse.ArgumentParser(); parser.add_argument("--output",type=Path,default=ROOT/"samples"); args=parser.parse_args(); generate(args.output)
