# CLAUDE.md — LLM Wiki project guidance

This file provides context for AI-assisted development on this codebase.

---

## Documentation rules

Whenever you modify the ingest/lint process, add or change a setting, or change how any Script Property is used, you **must** update both:
- `README.md` — user-facing: setup table, usage sections, key design decisions
- `CLAUDE.md` — developer-facing: file responsibilities, conventions, architecture notes

Do this in the same response as the code change, not as a separate follow-up.

---

## What this project is

A Google Apps Script + Gemini pipeline that compiles raw source documents into a persistent, cross-linked HTML wiki stored in Google Drive. Based on [Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f).

The canonical runtime lives entirely in Google Drive / Google Apps Script. The local repo is a development mirror deployed via `clasp push`.

---

## Architecture at a glance

```
Google Drive                          Apps Script (this repo: apps_script/)
─────────────────────────────────     ──────────────────────────────────────
knowledgebase/<domain>/raw/      ──►  Ingest.gs   (checkAllDomains, every 5 min)
knowledgebase/<domain>/archive/       Lint.gs     (lintAllDomains, daily 2 AM)
knowledgebase/<domain>/wiki/          Wiki.gs     (readPage_, writePage_, updateIndex_)
knowledgebase/<domain>/log.html       DriveUtils.gs (Drive helpers)
knowledgebase/<domain>/               Gemini.gs   (REST calls + context caching)
  lint-contradictions.html            Config.gs   (constants + Script Properties)
knowledgebase/query-log.html    ◄──   Query.gs    (doGet/doPost — on demand)
SCHEMA.md  ←── Gemini prompt schema   Triggers.gs (setupTriggers / teardownTriggers)
                external HTTP request ──────────────────────────►  Query.gs
```

All secrets and Drive folder IDs live in **Apps Script Script Properties** — never in source files.

---

## File responsibilities

| File | What to change it for |
|---|---|
| `Config.gs` | New constants, new MIME types |
| `Assets.gs` | Embedded binary assets (e.g. the wiki logo) and the helpers that write them to Drive |
| `DriveUtils.gs` | New Drive operations (folder creation, file copy, text/image extraction from Docs and PDFs) |
| `LLM.gs` | Changes to API call structure, caching strategy, model selection |
| `Wiki.gs` | Changes to HTML template, index/log format, metadata extraction |
| `Ingest.gs` | Changes to ingest flow, prompt construction, image handling |
| `GitHub.gs` | Changes to GitHub push logic, commit message format, which files are uploaded |
| `Lint.gs` | Changes to lint passes or Lint Modify operations |
| `Query.gs` | Changes to the query endpoint, retrieval/answer prompts, domain detection, citation resolution, query auth/logging |
| `SCHEMA.md` | Changes to how Gemini should behave — edit this when prompts need updating |

---

## Conventions — do not break these

### HTML output
- Wiki pages are **minimal HTML5** — no inline styles, no `<script>` tags, no frameworks
- All formatting comes from `wiki/wiki.css` (one file per domain, identical content)
- `wiki.css` is **written programmatically** by `ensureWikiCss_()` in `Wiki.gs` at the start of every ingest run — the canonical source is the `CSS_BASE_` constant in `Wiki.gs`, not the local files in `knowledgebase/*/wiki/`
- When `WIKI_LANGUAGE` is set to an RTL language (Arabic, Hebrew, Persian/Farsi, Urdu, Yiddish, Pashto, Sindhi, Kurdish, Uyghur), `CSS_RTL_SUPPLEMENT_` is appended automatically; no manual CSS edits are needed
- Allowed content elements: `<p>`, `<h2>`, `<h3>`, `<ul>`, `<ol>`, `<li>`, `<blockquote>`, `<a>`, `<strong>`, `<em>`, `<aside>`, `<img>`, `<figure>`, `<figcaption>`
- Intra-wiki links: `<a href="slug.html">Label</a>` — relative paths, `.html` extension

### Metadata
- Every wiki page has `<meta name="type">`, `<meta name="updated">`, `<meta name="sources">`, `<meta name="icon">` in `<head>`
- These are read by `_extractMeta_()` in `Wiki.gs` to build `index.html`
- Do not change meta tag names without updating `_extractMeta_()` and `SCHEMA.md`

### Icons and logo
- Three levels: a fixed wiki logo image (`logo.png`, in `.wiki-logo`), a per-domain icon (`.domain-icon`, chosen once by the LLM and cached in `domain-icon.txt` in each domain folder), and a per-page icon (`.page-icon`, chosen by the LLM and stored in `<meta name="icon">`)
- `LOGO_PNG_BASE64_` in `Assets.gs` holds the base64-encoded logo (source: `apps_script/assets/LLM Wiki GS Logo.png`); `ensureWikiLogo_(folder)` decodes it and writes `logo.png` to a folder **only if the file doesn't already exist** — unlike `wiki.css`, it is not rewritten on every ingest
- `ensureWikiLogo_()` is called alongside `ensureWikiCss_()`: in `ingestDomain_()` (`Ingest.gs`) for each domain's `wiki/` folder, and in `appendQueryLog_()` (`Wiki.gs`) for the knowledgebase root (so `query-log.html` can load `logo.png`)
- To replace the logo: update `LOGO_PNG_BASE64_` in `Assets.gs`, redeploy, then delete `logo.png` from each Drive folder so it gets regenerated on the next ingest
- `getDomainEmoji_(domainFolder)` in `Config.gs` reads `domain-icon.txt`; if the file is absent it calls `_recommendDomainEmoji_()` (one LLM call), writes the result to `domain-icon.txt`, and returns it — all subsequent calls just read the file
- To override a domain's icon: edit or replace `domain-icon.txt` in Drive directly; the next ingest will pick up the new value
- The domain emoji is injected into the Pass 2 prompt by `_buildPass2Prompt_()` in `Ingest.gs` — the LLM pastes it verbatim into `span.domain-icon`; it does not invent it
- The page icon is chosen by the LLM per SCHEMA.md instructions and must match across `<meta name="icon">`, `span.page-icon` in the header, and `span.page-icon` in `<h1>`
- `index.html` and `log.html` headers show `DOMAIN_EMOJI` as a placeholder in `INDEX_TEMPLATE`/`LOG_TEMPLATE`; `updateIndex_()` and `appendLog_()` replace it with the resolved emoji on write
- `updateIndex_()` extracts each page's icon via `_extractMeta_(html, 'icon')` and shows it in the index table's first column; pages without the meta tag fall back to 📄
- All icon and logo styling (`.wiki-logo`, `.header-left`, `.header-right`, `.domain-icon`, `.page-icon`, `.icon-cell`) lives in `CSS_BASE_` — no per-page styling

### Prompt caching
- `createContentCache_()` in `Gemini.gs` caches the shared prefix (schema + index + raw content) **once per ingest run**
- Pass 1 and all Pass 2 calls reference this cache via `callGeminiCached_()`
- If cache creation fails (content too small for the model's minimum), code falls back to direct `callGemini_()` calls — this fallback must remain intact

### Log and index
- `log.html` is **append-only** — only `appendLog_()` in `Wiki.gs` may write to it, always inserting before `</tbody>`
- `index.html` is **fully regenerated** on every ingest by `updateIndex_()` — do not hand-edit it
- `lint-contradictions.html` is **overwritten** on every lint run — it reflects the current state only

### Global scope in Apps Script
All `.gs` files share a single global scope. Helper functions with a trailing underscore (`_`) are module-private by convention but are technically accessible everywhere. Do not add a second definition of any function.

### Query endpoint (`Query.gs`)
- The catalog is built by parsing `<tr>` rows out of each domain's `index.html` via `_parseIndexCatalog_()` — **not** by reading every wiki page — one Drive read per domain via `_buildCatalogForDomain_()`
- Three LLM stages, in order:
  1. **Stage 0 — domain detection** (`_detectDomain_()`): runs only when the caller didn't pass a `domain`, and is skipped entirely when there's only one domain total. Reuses the catalogs already built for Stage 1 (page titles only — no extra Drive reads). May return `null`, in which case the search stays cross-domain — this is intended behavior for questions that span multiple domains
  2. **Stage 1 — page selection** (`_selectRelevantPages_()`): picks up to `MAX_QUERY_PAGES` (Config.gs) pages from the catalog; results are validated against the catalog
  3. **Stage 2 — answer composition** (`_composeAnswer_()`): reads the selected pages' full HTML and writes a cited answer
- Citations use the `cite:DOMAIN/SLUG` placeholder convention — the model never sees real URLs. `_resolveCitations_()` (pure) rewrites `<a href="cite:...">` using a precomputed `urlMap`; `_sourceUrl_()` builds each URL (GitHub blob URL if `GITHUB_REPO` is set, else a Drive file URL)
- `getQueryApiKey_()` (Config.gs) is **non-throwing** — an exception to the usual "accessors throw when required-and-missing" convention. An unset `QUERY_API_KEY` means the endpoint is unauthenticated
- `_domainIconForForm_()` (Query.gs) is deliberately separate from `getDomainEmoji_()` — it only reads `domain-icon.txt` if present and never calls the LLM or writes to Drive, so rendering the query form (a GET request) has no side effects
- `query-log.html` lives at the `knowledgebase/` **root** (not per-domain, since queries can span domains), append-only via `appendQueryLog_()` in `Wiki.gs`; `wiki.css` is copied to the root the first time it's created
- Most of `Query.gs` is pure and unit-tested in `runAllTests()`: `_parseIndexCatalog_`, `_buildStage0Prompt_`/`_buildStage1Prompt_`/`_buildStage2Prompt_`, `_resolveCitations_`. Drive-dependent wrappers (`_buildCatalogForDomain_`, `_sourceUrl_`, `answerQuery_`) are exercised via `runDriveTests()` / `debugAnswerQuery_()`

---

## Lint Modify operations (Pass 3)

The four operations run in this order:

1. **Fix contradiction** — Gemini updates the `fix_page` identified by the scan; only runs when `auto_fix.fixable === true`
2. **Merge** — Gemini merges two pages into one (slug1 wins); slug2 becomes a redirect stub
3. **Split** — Three sub-calls: plan JSON → write each sub-page → rewrite original as overview
4. **Link update** — Pure string `href` replacement; no model call

Reorganize suggestions are **logged only** (Logger.log) — they require human judgment and are not executed automatically.

---

## Deploying changes

```bash
cd apps_script
npx clasp push
```

After pushing, trigger installation is preserved — no need to re-run `setupTriggers()` unless triggers were deleted.

`clasp push` updates the project's saved code (used by `clasp run` and the Apps Script editor) but does **not** update the live web app (`/exec`) URL used by `Query.gs` — that requires `npx clasp deploy` (first run creates a deployment; subsequent runs need `npx clasp deploy --deploymentId <id>`, find the ID with `npx clasp deployments`). See README.md §Setup 7.

To test a single domain manually, call `ingestDomain_('energy_policy', getSchemaText_())` or `lintDomain_('energy_policy', getSchemaText_())` directly from the Apps Script editor.

`appsscript.json` declares `"executionApi": {"access": "MYSELF"}`, so any function can also be invoked from the terminal with `npx clasp run <functionName>` (e.g. `npx clasp run runAllTests`) once the one-time GCP project linking from README.md §Setup 6 is done. This runs the latest saved code and prints `Logger.log` output to the terminal — useful for tests and debug helpers without opening the editor.

---

## Adding a new knowledge domain

1. Create the folder structure in Google Drive: `knowledgebase/<name>/raw/`, `archive/`, `wiki/`
2. On the first ingest run the LLM will automatically choose an emoji for the domain and save it to `domain-icon.txt` in the domain folder. To set it manually instead, create `domain-icon.txt` yourself with a single emoji before the first ingest.

No code changes or redeploy needed — `getDomains_()` in `Config.gs` discovers domains automatically by listing subfolders of `KNOWLEDGEBASE_FOLDER_ID`. `wiki.css` is created/updated automatically by `ensureWikiCss_()` on the first ingest run for the new domain.
