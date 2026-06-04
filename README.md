# LLM Wiki for Google Workspace

A self-compounding knowledge base based on [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f). Raw source documents are automatically compiled by Gemini into a persistent, cross-linked HTML wiki that grows richer with every ingestion.

Unlike RAG (which re-derives answers at query time from raw text), this system has the model do the synthesis work **once** at ingest and stores the result as structured, browsable HTML pages that compound over time.

---

## How It Works

```
raw/          →  [Gemini]  →  wiki/*.html
(source docs)               (compiled pages + index)
                    ↓
               archive/    log.html
               (processed) (audit trail)
```

**Ingest** (every 5 minutes via trigger):
1. Gemini reads the new source document and identifies which wiki pages to create or update (Pass 1)
2. For each page, Gemini merges the new information into the existing page HTML (Pass 2 — with prompt caching so the shared context is sent once)
3. `wiki/index.html` is rebuilt; the source file is moved to `archive/`; a row is appended to `log.html`

**Lint** (daily trigger):
- **Pass 1 — Contradiction scan**: detects factual conflicts, injects `<aside class="warning">` into affected pages, writes `lint-contradictions.html` with color-coded severity
- **Pass 2 — Structure review**: creates stub pages for broken links, marks orphan pages
- **Pass 3 — Lint Modify**: model-driven mutations — fixes simple contradictions, merges near-duplicate pages, splits oversized pages, repairs broken link `href` values

---

## Project Structure

```
LLM_Wiki/
├── SCHEMA.md                        ← Gemini behavioral schema (uploaded to Drive)
├── README.md
├── CLAUDE.md
├── .gitignore
├── knowledgebase/
│   ├── energy_policy/
│   │   ├── raw/                     ← Drop source files here
│   │   ├── archive/                 ← Processed files moved here automatically
│   │   ├── wiki/
│   │   │   ├── wiki.css             ← Shared stylesheet
│   │   │   ├── index.html           ← Auto-generated page catalog
│   │   │   ├── images/              ← Images/PDFs extracted from raw files
│   │   │   └── *.html               ← Wiki pages (Gemini-generated)
│   │   ├── log.html                 ← Append-only operations log
│   │   └── lint-contradictions.html ← Latest contradiction report
│   ├── nuclear_energy/              (same structure)
│   └── renewable_energy/            (same structure)
└── apps_script/                     ← Google Apps Script source (deploy via clasp)
    ├── appsscript.json
    ├── Config.gs
    ├── Triggers.gs
    ├── DriveUtils.gs
    ├── Gemini.gs
    ├── Wiki.gs
    ├── Ingest.gs
    └── Lint.gs
```

---

## Setup

### 1. Google Drive

Create the folder structure in Google Drive mirroring `knowledgebase/`. Note the Drive folder ID of the `knowledgebase/` root folder.

Upload `SCHEMA.md` to Drive anywhere convenient and note its file ID.

### 2. Apps Script project

1. Install [clasp](https://github.com/google/clasp): `npm install -g @google/clasp`
2. Log in: `clasp login`
3. Create a new standalone Apps Script project in Drive, note the script ID
4. In `apps_script/`, run: `clasp clone <scriptId>`
5. Push the code: `clasp push`

### 3. Enable the Advanced Drive Service

PDF text extraction uses the Drive API (v2) via Apps Script's Advanced Drive Service.

In the Apps Script editor: **Extensions → Apps Script → Services (+)** → find **Drive API** → click **Add**.

This is required for PDF processing. Text files and images work without it.

### 4. Script Properties

In the Apps Script editor → **Project Settings → Script Properties**, add:

| Property | Value |
|---|---|
| `GEMINI_API_KEY` | Your [Google AI Studio](https://aistudio.google.com) API key |
| `KNOWLEDGEBASE_FOLDER_ID` | Drive folder ID of `knowledgebase/` |
| `SCHEMA_FILE_ID` | Drive file ID of `SCHEMA.md` |

### 5. Install triggers

Run `setupTriggers()` once from the Apps Script editor. This installs:
- An every-5-minute trigger for `checkAllDomains()` (ingest)
- A daily trigger at 2 AM for `lintAllDomains()` (lint)

---

## Usage

### Adding knowledge

Drop any supported file into a domain's `raw/` folder in Google Drive:

| File type | Handling |
|---|---|
| `.txt`, `.md`, any text | Read as text, passed to Gemini |
| `.jpg`, `.png`, `.gif`, `.webp`, `.svg` | Sent to Gemini as inline image data; copied to `wiki/images/` |
| `.pdf` | Text extracted via Drive API OCR (no Gemini tokens); PDF sent inline so Gemini also sees figures and layout |
| `.doc`, `.docx` | Converted to Google Docs via Drive API, text extracted (no Gemini tokens) |
| Google Docs | Text extracted directly via DocumentApp (no Gemini tokens) |

Within 5 minutes the file will be processed: wiki pages created/updated, index rebuilt, file archived.

### Browsing the wiki

Open any domain's `wiki/index.html` in a browser. Pages are plain HTML with no server required — download the `wiki/` folder locally or view via Google Drive's HTML preview.

### Running lint manually

In the Apps Script editor, run `lintAllDomains()`. Check `lint-contradictions.html` in each domain folder for the report.

### Adding a new knowledge domain

1. Create a new folder under `knowledgebase/` in Drive with `raw/`, `archive/`, `wiki/` subfolders
2. Copy `wiki.css` into the new `wiki/` subfolder
3. Add the domain name to the `DOMAINS` array in `Config.gs` and redeploy (`clasp push`)

---

## Key Design Decisions

- **HTML not Markdown** — pages are minimal HTML5 with a single shared CSS file; browsable without any build step
- **Prompt caching** — the shared context (schema + index + raw document) is cached once per ingest run; all per-page Pass 2 calls reference the cache, reducing cost proportionally to the number of pages touched
- **No vector database** — the `index.html` of each domain fits in a single context window and serves as the navigation catalog; Gemini reads it to identify relevant pages before answering queries
- **Append-only log** — `log.html` is never truncated; it provides a full audit trail of every ingest and lint run
