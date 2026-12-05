from fastapi import FastAPI, File, HTTPException, UploadFile
from .extractor import extract_pdf

app = FastAPI(title="Project document extraction", version="0.1.0")

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/extract")
async def extract(file: UploadFile = File(...)):
    if file.content_type != "application/pdf" and not (file.filename or "").lower().endswith(".pdf"):
        raise HTTPException(status_code=415, detail="Only PDF files are accepted")
    data = await file.read()
    if len(data) > 100 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="PDF exceeds 100 MB limit")
    try:
        result = extract_pdf(data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail="PDF extraction failed") from exc
    return {"pages": result.pages, "chunks": result.chunks, "tables": result.tables}
