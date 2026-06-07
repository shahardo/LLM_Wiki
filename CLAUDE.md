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
SCHEMA.md  ←── Gemini prompt schema   Triggers.gs (setupTriggers / teardownTriggers)
```

All secrets and Drive folder IDs live in **Apps Script Script Properties** — never in source files.

---

## File responsibilities

| File | What to change it for |
|---|---|
| `Config.gs` | New constants, new MIME types |
| `DriveUtils.gs` | New Drive operations (folder creation, file copy, text/image extraction from Docs and PDFs) |
| `LLM.gs` | Changes to API call structure, caching strategy, model selection |
| `Wiki.gs` | Changes to HTML template, index/log format, metadata extraction |
| `Ingest.gs` | Changes to ingest flow, prompt construction, image handling |
| `GitHub.gs` | Changes to GitHub push logic, commit message format, which files are uploaded |
| `Lint.gs` | Changes to lint passes or Lint Modify operations |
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
- Every wiki page has `<meta name="type">`, `<meta name="updated">`, `<meta name="sources">` in `<head>`
- These are read by `_extractMeta_()` in `Wiki.gs` to build `index.html`
- Do not change meta tag names without updating `_extractMeta_()` and `SCHEMA.md`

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

To test a single domain manually, call `ingestDomain_('energy_policy', getSchemaText_())` or `lintDomain_('energy_policy', getSchemaText_())` directly from the Apps Script editor.

---

## Adding a new knowledge domain

1. Create the folder structure in Google Drive: `knowledgebase/<name>/raw/`, `archive/`, `wiki/`

No code changes or redeploy needed — `getDomains_()` in `Config.gs` discovers domains automatically by listing subfolders of `KNOWLEDGEBASE_FOLDER_ID`. `wiki.css` is created/updated automatically by `ensureWikiCss_()` on the first ingest run for the new domain.
