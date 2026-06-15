# LLM Wiki for Google Workspace

A self-compounding knowledge base based on [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f). Raw source documents are automatically compiled by an LLM into a persistent, cross-linked HTML wiki that grows richer with every ingestion.

Unlike RAG (which re-derives answers at query time from raw text), this system has the model do the synthesis work **once** at ingest and stores the result as structured, browsable HTML pages that compound over time.

Supports two LLM providers out of the box: **Gemini** (default, with prompt caching) and **Groq** (OpenAI-compatible endpoint). Switch between them with a single Script Property — no code changes needed.

---

## How It Works

```
raw/          →  [LLM]  →  wiki/*.html
(source docs)              (compiled pages + index)
                   ↓
              archive/    log.html
              (processed) (audit trail)
```

**Ingest** (every 5 minutes via trigger):
1. The LLM reads the new source document and identifies which wiki pages to create or update (Pass 1)
2. For each page, the LLM merges the new information into the existing page HTML (Pass 2 — when using Gemini, the shared context is cached once so it is sent only once per ingest run)
3. `wiki/index.html` is rebuilt; the source file is moved to `archive/`; a row is appended to `log.html`

**Lint** (daily trigger):
- **Pass 1 — Contradiction scan**: detects factual conflicts, injects `<aside class="warning">` into affected pages, writes `lint-contradictions.html` with color-coded severity
- **Pass 2 — Structure review**: creates stub pages for broken links, marks orphan pages
- **Pass 3 — Lint Modify**: model-driven mutations — fixes simple contradictions, merges near-duplicate pages, splits oversized pages, repairs broken link `href` values

---

## Project Structure

```
LLM_Wiki/
├── SCHEMA.md                        ← LLM behavioral schema (uploaded to Drive)
├── README.md
├── CLAUDE.md
├── .gitignore
├── knowledgebase/
│   ├── energy_policy/
│   │   ├── raw/                     ← Drop source files here
│   │   ├── archive/                 ← Processed files moved here automatically
│   │   ├── wiki/
│   │   │   ├── wiki.css             ← Shared stylesheet
│   │   │   ├── logo.png             ← Wiki logo (written once by ensureWikiLogo_)
│   │   │   ├── index.html           ← Auto-generated page catalog
│   │   │   ├── images/              ← Images extracted from raw files
│   │   │   └── *.html               ← Wiki pages (LLM-generated)
│   │   ├── log.html                 ← Append-only operations log
│   │   └── lint-contradictions.html ← Latest contradiction report
│   ├── nuclear_energy/              (same structure)
│   └── renewable_energy/            (same structure)
└── apps_script/                     ← Google Apps Script source (deploy via clasp)
    ├── appsscript.json
    ├── Config.gs
    ├── Assets.gs
    ├── Triggers.gs
    ├── DriveUtils.gs
    ├── LLM.gs
    ├── Wiki.gs
    ├── Ingest.gs
    ├── Lint.gs
    ├── Query.gs
    └── Test.gs
```

---

## Setup

### 1. Google Drive

Create the folder structure in Google Drive mirroring `knowledgebase/`. Note the Drive folder ID of the `knowledgebase/` root folder.

Upload `SCHEMA.md` to Drive anywhere convenient and note its file ID.

### 2. Apps Script project

1. Install [clasp](https://github.com/google/clasp): `npm install --save-dev @google/clasp`
2. Log in: `npx clasp login`
3. Create a new standalone Apps Script project in Drive, note the script ID
4. In `apps_script/`, run: `npx clasp clone <scriptId>`
5. Push the code: `npx clasp push`

### 3. Enable the Advanced Drive Service

PDF text extraction uses the Drive API (v2) via Apps Script's Advanced Drive Service.

In the Apps Script editor: **Extensions → Apps Script → Services (+)** → find **Drive API** → click **Add**.

This is required for PDF processing. Text files and images work without it.

### 4. Script Properties

In the Apps Script editor → **Project Settings → Script Properties**, add:

| Property | Required | Value |
|---|---|---|
| `GEMINI_API_KEY` | Yes (if using Gemini) | Your [Google AI Studio](https://aistudio.google.com) API key |
| `KNOWLEDGEBASE_FOLDER_ID` | Yes | Drive folder ID of `knowledgebase/` |
| `SCHEMA_FILE_ID` | Yes | Drive file ID of `SCHEMA.md` |
| `GROQ_API_KEY` | Only if using Groq | Your [Groq](https://console.groq.com) API key |
| `MODEL_PROVIDER` | No | `gemini` (default) or `groq` |
| `WIKI_LANGUAGE` | No | Output language for wiki pages, e.g. `Hebrew`, `French` (default: `English`). Source documents may be in any language — the LLM will always write wiki content in the configured language. Slugs and HTML attributes remain ASCII English regardless of this setting. For RTL languages (Arabic, Hebrew, Persian, Urdu, and others), `wiki.css` is automatically updated with RTL layout overrides on the next ingest run. |
| `GITHUB_TOKEN` | No | GitHub personal access token (classic or fine-grained) with `contents: write` on the target repo. When set, newly created/updated wiki pages are pushed to GitHub after each ingest run. |
| `GITHUB_REPO` | No (required when `GITHUB_TOKEN` is set) | Target repository in `owner/repo` format (e.g. `alice/my-wiki`). Only files under `knowledgebase/` are ever written. Also used by the query endpoint to build citation links, if set. |
| `GITHUB_BRANCH` | No | Branch to commit wiki changes to (default: `main`). |
| `QUERY_API_KEY` | No (but recommended once deployed) | Shared secret for the query endpoint (see [Querying the wiki](#querying-the-wiki)). Required as `?key=...` on every request. If unset, the endpoint is unauthenticated and callable by anyone with the URL. The query form does not expose a field for this — append `&key=...` to the URL manually if set. |

### 5. Install triggers

Run `setupTriggers()` once from the Apps Script editor. This installs:
- An every-5-minute trigger for `checkAllDomains()` (ingest)
- A daily trigger at 2 AM for `lintAllDomains()` (lint)

### 6. Enable running functions from the terminal (optional)

`appsscript.json` already declares `"executionApi": {"access": "MYSELF"}`, which lets you invoke any function via `npx clasp run <functionName>` instead of using the Apps Script editor's function dropdown. This requires a one-time manual setup, because `clasp run` only works when the project is bound to a **standard GCP project** with the Apps Script API enabled (the default GCP project Apps Script creates for new projects does not support this).

1. Enable the Apps Script API for your **account** (separate from any GCP project setting): go to [script.google.com/home/usersettings](https://script.google.com/home/usersettings) and toggle **Google Apps Script API** to ON
2. In the Apps Script editor: **Project Settings** → **Google Cloud Platform (GCP) Project** → **Change project** → enter the project number of a standard GCP project (create one in the [Cloud Console](https://console.cloud.google.com) if you don't have one)
3. In that GCP project: **APIs & Services → Library** → search for **Apps Script API** → **Enable**
4. Push the updated `appsscript.json`: `npx clasp push`
5. Re-authenticate clasp so its cached token includes the `script.projects` scope: `npx clasp logout` then `npx clasp login` (use the same Google account that owns/has edit access to the script)

Then from `apps_script/`:

```bash
npx clasp run runAllTests
npx clasp run runIntegrationTests
npx clasp run lintAllDomains
npx clasp run checkAllDomains
```

`clasp run` executes the latest **saved** code (not a redeployed version) and prints `Logger.log` output plus the function's return value to your terminal. Functions that take arguments can be called with `--params '[...]'`, e.g. `npx clasp run debugIngestFile --params '["<fileId>"]'`.

#### Troubleshooting: "Unable to run script function. Please make sure you have permission to run the script function."

This generic error covers several distinct causes — work through steps 1–5 above in order; each one independently produces this exact message when missing:

- Step 1 (account-level API toggle) is the most commonly missed, since it's not part of the GCP console at all
- Step 4 must be re-run after *any* `appsscript.json` change — `clasp run` reads the manifest as last pushed
- Step 2/3 (standard GCP project + API enabled there) only need to be done once per Apps Script project
- After enabling/changing anything, redo step 5 — stale OAuth tokens cause the same error

**If you've done all of the above and `clasp run` still briefly shows `Running script <name>` before failing with this error, or fails partway through with `Exception: You do not have permission to call <Service>.<method>. Required permissions: (...)`**, the cause is that clasp's OAuth token doesn't cover the scopes declared in `appsscript.json`'s `oauthScopes` (`drive`, `documents`, `script.external_request`, `script.scriptapp`). By default, `clasp login` — even with `--creds` — requests only clasp's own fixed scope set and does **not** pick up the project manifest's `oauthScopes`. The Apps Script Execution API requires the token to include **every** scope in the manifest, so you need to authenticate with your own OAuth client from the linked GCP project, explicitly requesting the project's scopes:

In the linked standard GCP project, go to **APIs & Services → OAuth consent screen** (the current Cloud Console splits this into several tabs in the left sidebar: Overview, Branding, Audience, Clients, Data Access, Verification Center, Settings):

1. **Branding** tab — fill in the required fields (App name, User support email, Developer contact email) and save. These are usually prerequisites before the Audience tab will save
2. **Audience** tab — set **User type** to **External**, then scroll to **Test users** → **Add users** → add your Google account (the one that owns/has edit access to the script), and save
3. **Clients** tab — click **Create Client** → Application type **Desktop app** → name it (e.g. `clasp`) → **Create**, then **Download JSON** from the resulting client
4. Save the downloaded file as `apps_script/creds.json` (already gitignored — never commit this file)
5. `npx clasp logout` then, from `apps_script/`: `npx clasp login --creds creds.json --use-project-scopes --include-clasp-scopes` — `--use-project-scopes` requests the scopes from `appsscript.json` (Drive, Docs, external requests, triggers), and `--include-clasp-scopes` adds back the scopes clasp itself needs for the `run` call (script.projects, script.deployments, etc.). The consent screen should list Drive, Docs, and Apps Script scopes; approve all of them
6. Retry `npx clasp run runAllTests`

**If step 5 succeeds (the token now has the right scopes) but `clasp run` fails with `Exception: Permission denied while enabling APIs: drive for GCP project <number>`**, Apps Script is trying to auto-enable the Cloud API backing that scope on your linked GCP project and failing. Enable it manually: in that GCP project's **APIs & Services → Library**, search for and **Enable** the **Google Drive API** (and **Google Docs API**, for the `documents` scope). Then retry `npx clasp run runAllTests`.

### 7. Deploy the web app (for the query endpoint)

`npx clasp push` updates the project's code but does **not** create or update a
live web app URL — that requires `npx clasp deploy`:

```bash
cd apps_script
npx clasp push
npx clasp deploy
```

The first `clasp deploy` prints a new deployment ID and a `/exec` URL — this is
the URL used by [Querying the wiki](#querying-the-wiki). To find it again later,
or to see all deployments: `npx clasp deployments`.

After future code changes, `npx clasp push` alone is enough for `clasp run` and
the Apps Script editor, but the live `/exec` URL keeps serving the **previously
deployed** code until you redeploy to the same deployment ID:

```bash
npx clasp deploy --deploymentId <id>
```

Optionally set `QUERY_API_KEY` in Script Properties (see the Setup table above)
before sharing the URL.

---

## Usage

### Adding knowledge

Drop any supported file into a domain's `raw/` folder in Google Drive:

| File type | Handling |
|---|---|
| `.txt`, `.md`, any text | Read as text, passed to the LLM |
| `.jpg`, `.png`, `.gif`, `.webp`, `.svg` | Sent to the LLM as inline image data; copied to `wiki/images/` |
| `.pdf` | Text extracted via Drive API OCR; PDF sent inline so the LLM also sees figures and layout |
| `.doc`, `.docx` | Converted to Google Docs via Drive API, text extracted |
| Google Docs | Text extracted directly via DocumentApp |

Within 5 minutes the file will be processed: wiki pages created/updated, index rebuilt, file archived.

### Browsing the wiki

Open any domain's `wiki/index.html` in a browser. Pages are plain HTML with no server required — download the `wiki/` folder locally or view via Google Drive's HTML preview.

### Running lint manually

In the Apps Script editor, run `lintAllDomains()`. Check `lint-contradictions.html` in each domain folder for the report.

### Resetting the wiki

Run `cleanupWiki()` from the Apps Script editor to wipe all generated content and queue everything for re-ingestion. For every domain it will:

1. Trash all `.html` and `.css` files in `wiki/` (images are preserved)
2. Move all files from `archive/` back to `raw/`

The next trigger run will rebuild the wiki from scratch.

### Adding a new knowledge domain

1. Create a new folder under `knowledgebase/` in Drive with `raw/`, `archive/`, `wiki/` subfolders

No code changes or redeploy needed — domains are discovered automatically by reading subfolders of the knowledgebase root. `wiki.css` is written automatically on the first ingest run.

### Switching LLM provider

Set `MODEL_PROVIDER` in Script Properties to `groq` (or `gemini` to switch back). No redeploy needed. When using Groq, prompt caching is disabled and the pipeline falls back to a direct call per pass — all other functionality is identical.

### Querying the wiki

Once deployed (see [Setup §7](#7-deploy-the-web-app-for-the-query-endpoint)), visiting the `/exec` URL with no `q` parameter shows a simple form: a question box and one button per knowledge domain (plus a default **🤖 Let AI decide**). If `QUERY_API_KEY` is set, the form has no field for it — append `&key=...` to the URL manually.

`doGet`/`doPost` accept:

| Param | Required | Meaning |
|---|---|---|
| `q` (or `question`) | Yes | The natural-language question |
| `domain` | No | Restrict the search to one domain (one of `getDomains_()`); omit or leave empty to let the LLM pick |
| `key` | Only if `QUERY_API_KEY` is set | Must match `QUERY_API_KEY` |

Answering a question runs up to three LLM stages:
1. **Domain detection** (skipped if `domain` was given, or if there's only one domain) — the LLM picks which domain the question belongs to, based on each domain's page titles. If it can't decide, the search falls back to all domains.
2. **Page selection** — the LLM picks up to `MAX_QUERY_PAGES` relevant pages from the chosen domain's `index.html` catalog.
3. **Answer composition** — the LLM reads those pages in full and writes a cited answer.

Example:

```bash
curl "https://script.google.com/macros/s/<deployment-id>/exec?q=What+is+the+capacity+of+solar+PV%3F&key=<QUERY_API_KEY>"
```

Response shape:

```json
{
  "answer": "<p>...cited HTML answer...</p>",
  "sources": [
    { "domain": "energy_policy", "slug": "solar-pv", "title": "Solar PV", "url": "https://github.com/.../solar-pv.html" }
  ],
  "domain": "energy_policy"
}
```

`domain` reflects whichever domain was actually used — the caller's selection, the LLM's auto-detected domain, or `null` if the search spanned all domains. On error, the response is `{"error": "..."}`.

Every query (question, resolved domain, sources, and a snippet of the answer) is appended to `query-log.html` at the `knowledgebase/` root.

---

## Testing

### Unit tests

Select `runAllTests` from the function dropdown in the Apps Script editor and click **Run** (or `npx clasp run runAllTests` from the terminal — see [Setup §6](#6-enable-running-functions-from-the-terminal-optional)). Fast and free — no Drive or LLM calls. Tests cover all pure functions: HTML escaping, metadata extraction, prompt builders, stub page generation.

### Integration tests

Select `runIntegrationTests` and click **Run** (or `npx clasp run runIntegrationTests`). This:
1. Creates a `_test_` domain folder structure under `knowledgebase/` in Drive
2. Seeds `raw/` with a `.txt` file and a Google Doc
3. Optionally copies a PDF if `TEST_PDF_FILE_ID` is set in Script Properties
4. Runs the full ingest pipeline against the LLM (~30–60 seconds)
5. Verifies wiki pages were created, source files archived, `index.html` and `log.html` updated
6. Deletes the `_test_` folder (runs in `finally` — always cleaned up even on failure)

### Parsing debug helpers

To verify document parsing in isolation, paste a Drive file ID (the part after `/d/` in the Drive URL) and call from the editor:

```
debugParseDoc('<fileId>')   // Word / Google Docs → logs extracted text preview + image count
debugParsePdf('<fileId>')   // PDF → logs OCR text preview + language detected + image count
```

### Single-file ingest debug

Drop a file into any domain's `raw/` folder, then run:

```
debugIngestFile('<fileId>')
```

Runs the full pipeline on that one file, moves it to `archive/`, writes wiki pages, updates `index.html`.

---

## Key Design Decisions

- **HTML not Markdown** — pages are minimal HTML5 with a single shared CSS file; browsable without any build step
- **Provider abstraction** — `LLM.gs` routes all model calls through a single interface; switching between Gemini and Groq requires only a Script Property change
- **Prompt caching** — when using Gemini, the shared context (schema + index + raw document) is cached once per ingest run; all per-page Pass 2 calls reference the cache, reducing cost proportionally to the number of pages touched; Groq falls back gracefully to direct calls
- **No vector database** — the `index.html` of each domain fits in a single context window and serves as the navigation catalog; the LLM reads it to identify relevant pages before answering queries
- **Query-time retrieval, same pattern as ingest** — answering a question reuses the index-as-catalog idea: an optional domain-detection pass narrows the search, a page-selection pass picks candidates from `index.html`, and a final pass synthesizes a cited answer from the full pages. Citations use a `cite:domain/slug` placeholder that the server resolves to a real GitHub or Drive URL — the model never has to know real URLs
- **Append-only log** — `log.html` is never truncated; it provides a full audit trail of every ingest and lint run
- **Image wiki logo, emoji for domain/page icons** — every page carries a fixed wiki logo image (`logo.png`), a per-domain icon (chosen once by the LLM and persisted in `domain-icon.txt` inside the domain folder), and a per-page icon chosen by the LLM and stored in `<meta name="icon">`; emoji icons require no external assets, render natively everywhere, and stay legible in both LTR and RTL layouts. `logo.png` is written once per `wiki/` folder (and the knowledgebase root, for `query-log.html`) by `ensureWikiLogo_()` from the `LOGO_PNG_BASE64_` constant in `Assets.gs`. To override a domain icon, edit its `domain-icon.txt` directly in Drive; to replace the wiki logo, update `LOGO_PNG_BASE64_` and delete `logo.png` from Drive so it's regenerated on the next ingest
