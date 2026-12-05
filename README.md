# Project Document Assistant

Phased implementation of a citation-grounded assistant for a fictional road project. Phases 1–10 and the Phase 12 documentation/build work are implemented. The Phase 11 dataset and evaluation runner are implemented; live evaluation results remain pending until all sample documents are indexed and the Gemini embedding quota permits the run.

## Start

```sh
cp .env.example .env
# Set LLM_API_KEY before model features are enabled.
docker compose up
```

The web app is at `http://localhost:3000`; extraction health is at `http://localhost:8000/health`. Sign in at `/signin`, then chat at `/chat`. The seed job creates `admin@demo.com`, `head@demo.com`, `eng1@demo.com`, and `eng2@demo.com`, all with password `RoadDemo2026!` (override with `DEMO_PASSWORD`). Admins can upload or replace PDFs at `/admin/documents`, review feedback at `/admin/feedback`, and see usage stats at `/admin/stats`. The sample corpus is copied into private storage and queued for indexing on first startup. Set a working model key/provider before ingestion; with default Gemini settings, set `LLM_API_KEY` in `.env`.

Generate the sample PDFs on a Python machine with the requirements installed:

```sh
python scripts/generate-sample-pdfs.py --output samples
```

The generator creates 25 fictional PDFs totaling 600 pages and writes `samples/manifest.json`. Its OCR scan pages are image-only. No real project records are included.

## Stack choices

- Next.js App Router + React + Tailwind: one TypeScript application for the future UI and route handlers.
- `react-pdf`: render cited PDF pages and show stored passage highlights in the chat viewer.
- NextAuth credentials + JWT: role and package claims can travel with each request.
- MongoDB Atlas Local / Atlas: document metadata plus Atlas Vector Search and Atlas Search.
- BullMQ + Redis: durable ingestion jobs independent of web requests.
- FastAPI with PyMuPDF, pdfplumber, and pytesseract: page text/coordinates, tables, and scanned-page OCR.
- Gemini by default and Ollama optionally behind `EmbeddingProvider` and `LLMProvider` interfaces: hosted quality with a local model option.
- Private local disk or S3-compatible storage: PDFs never enter MongoDB or a public asset directory.
- Vitest and pytest: fast TypeScript and Python unit testing.

Model defaults are `gemini-3.5-flash-lite` for query rewriting and `gemini-embedding-001` for embeddings, configured in `.env.example`; the names are environment values. Add a real `LLM_API_KEY` to `.env` for Gemini. To switch to Ollama set `LLM_PROVIDER=ollama`, `EMBED_PROVIDER=ollama`, `OLLAMA_BASE_URL`, and model names available in your Ollama instance. The providers are implemented in `packages/core/src/index.ts`.

## Architecture

```mermaid
flowchart LR
  U[Engineer / Admin] --> W[Next.js web + API]
  W --> M[(MongoDB Atlas Local / Atlas)]
  W --> R[(Redis + BullMQ)]
  R --> Q[Separate worker]
  Q --> X[FastAPI extraction sidecar]
  X --> Q
  Q --> M
  Q --> S[(Private PDF volume / S3)]
  W --> S
```

## Data model

The collections are `users` (email, password hash, role, packages), `documents` (type, issue/effective dates, package, amendment pointer, version, indexing status, private file key, checksum and page count), `chunks` (document/version, active state, page range, clause, text/table/OCR data, bounding boxes and embedding; package/type/effective date are denormalized), `amendments` (circular, target, clause, date and summary), `conversations`, `feedback`, and `queryLogs`. Phase 5 creates normal indexes and the `chunks_vector` and `chunks_search` Atlas indexes.

## Implemented features

- Admin credentials use bcrypt hashes and JWT claims for role and package membership. Admin upload fields are validated on the server; only files with PDF MIME type, PDF signature, and size at most 100 MB are accepted.
- PDFs are saved through `StorageProvider`: local private disk by default or S3-compatible storage with `STORAGE_DRIVER=s3`. The database stores metadata, checksums, and private file keys, not PDF bytes.
- BullMQ hands ingestion to the separate worker. It calls `/extract`, embeds chunks in batches, stores page/clause/table/OCR metadata and package filters, and reports ready or human-readable failed status. Failed uploads have a Retry action.
- Admin document status polls every 3.5 seconds. The initial seed queues the sample corpus and creates demo users.
- Retrieval builds filters from the authenticated session only. Engineer filters allow `package=all` or assigned packages; head office and admin see every active package. The same access conditions are included inside vector and Atlas Search stages, and exact clause lookups use the same database filter.
- Hybrid retrieval fuses vector and BM25 results with reciprocal rank fusion. Clause numbers are detected and looked up exactly. Follow-up query rewriting uses the configured LLM and recent caller-supplied conversation context; if rewriting fails, the endpoint searches the original question.
- POST `/api/search` accepts `{ question, history?, mode? }`, with mode `vector` or `hybrid`. Client input cannot supply package filters.
- POST `/api/chat` streams progress, validated answer chunks, citations, and completion over SSE. The generator receives only authorized passages. Low-score and no-answer queries return the not-found response with access-filtered closest passages.
- Amendment resolution runs before generation, applies the newest accessible circular effective on the current date, follows amendment chains, and marks the original passage superseded.
- Citation placeholders are checked against the retrieved passage map. Unknown IDs are removed; uncited sentences are omitted and flagged. The server supplies document title, page, bbox, and version.
- PDF downloads use an authorized route with byte-range support. Citation chips open the cited version and page in `react-pdf` with bbox highlighting.
- Conversations are user-owned; answer feedback and admin feedback/statistics pages are included.
- Replacement indexes inactive chunks first, then updates active chunks and document metadata in one MongoDB transaction. The previous private PDF is retained for old citation playback.
- **Variant A (exact clause response):** a query naming a clause number triggers a server-side exact clause lookup under the same access filter. Results matching a named source (such as “technical specification”) rank ahead of other documents; chat returns the stored clause passage verbatim with server-generated citations, even when vector similarity is low. If an accessible amendment chain exists, its original and circular passages are also returned verbatim with citations.

## Rules and assumptions

- **Variant choice assumption:** the brief left the assignment as `[FILL IN: A / B / C / D]`. Following its instruction to record an assumption and continue, this implementation selects **A** because the existing retrieval layer already supports exact clause lookup. The other variants are not claimed as implemented.
- Circular `effectiveDate` decides when an amendment applies.
- “Same rank” means the same `docType`.
- Package-specific documents are visible only to engineers assigned to that package; `all` documents are visible to all engineers.
- PDFs live on a private volume or S3-compatible storage and are served through an authorized route.
- The generated sample corpus is well below 100 MB; Atlas free tier is assumed sufficient for a real small corpus.
- Replacement will retain the old versioned PDF privately for audit, while deactivating and deleting its old chunks after the new version is ready.
- OCR confidence will be flagged when low; the initial sidecar marks OCR-derived text as `kind=ocr` but does not yet calculate confidence.
- The extraction API accepts multipart field `file`; it rejects invalid/encrypted PDFs and inputs larger than 100 MB.

## Tests and evaluation

Run sidecar tests with `python -m pip install -r services/extract/requirements.txt` then `python -m pytest services/extract/tests -q`. Run web tests with `npm install` then `npm test --workspace @assistant/web`; run the build/type check with `npm run build --workspace @assistant/web`. The eval dataset has 30 cases in `eval/questions.json`, including five Variant A cases. Run `npm run eval` from the repo root with a reachable MongoDB Atlas database, all sample documents indexed, and an available model quota. It runs vector-only and hybrid retrieval, checks Hit@5, cited expected page, correct refusal on restricted/no-answer cases, and package leakage, then writes JSON reports and `eval/results/summary.md`. For a quick five-question smoke run against only currently ready sample docs, set `EVAL_LIMIT=5`, `EVAL_READY_ONLY=1`, `EVAL_MODE=vector`, and `EVAL_STOP_ON_ERROR=1`; smoke reports are written separately under `eval/results/*-smoke.*`.

## Known limitations / unfinished work

The evaluator uses the seeded sample corpus and makes live model calls for answer generation; rate limits can reduce its completion rate. `EMBED_REQUESTS_PER_MINUTE` defaults to 30 text inputs per minute in the embedding provider and can be changed to match the active project quota. The current Gemini project returned HTTP 429 during sample indexing, so the live eval metrics are pending and the worker has been paused until quota is available. Clause chunking follows extracted text order and bbox blocks; OCR confidence is not calculated. Table detection works best with ruled tables. Replacement activation requires MongoDB transaction support. Atlas Search indexes must finish building before retrieval can run. The sample corpus is synthetic and does not replace validation against real project documents.
