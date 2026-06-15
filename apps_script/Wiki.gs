// ---------------------------------------------------------------------------
// Wiki.gs — read/write wiki pages, update index, append to log
// ---------------------------------------------------------------------------

const CSS_BASE_ = `/* wiki.css — single stylesheet for all wiki pages and lint reports */
:root {
  --text:           #1a1a1a;
  --link:           #0366d6;
  --border:         #d0d7de;
  --bg-header:      #f6f8fa;
  --warning-bg:     #fff8c5;
  --warning-border: #d29922;
  --orphan-bg:      #f0f0f0;
}

* { box-sizing: border-box; margin: 0; padding: 0; }

body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  font-size: 16px;
  line-height: 1.6;
  color: var(--text);
  max-width: 860px;
  margin: 0 auto;
  padding: 24px 16px;
}

header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--bg-header);
  border: 1px solid var(--border);
  border-radius: 6px;
  margin-bottom: 24px;
  font-size: 14px;
}

h1 { font-size: 1.75rem; margin-bottom: 16px; }
h2 { font-size: 1.3rem;  margin: 24px 0 8px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
h3 { font-size: 1.1rem;  margin: 16px 0 6px; }

p            { margin-bottom: 12px; }
ul, ol       { padding-left: 24px; margin-bottom: 12px; }
li           { margin-bottom: 4px; }
blockquote   { border-left: 4px solid var(--border); padding-left: 16px; color: #57606a; margin: 12px 0; }

a            { color: var(--link); text-decoration: none; }
a:hover      { text-decoration: underline; }

/* ---- Tables ---- */
table        { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 14px; }
th, td       { padding: 8px 12px; text-align: left; border: 1px solid var(--border); }
th           { background: var(--bg-header); font-weight: 600; }
tr:nth-child(even) td { background: #f9f9f9; }

/* ---- Metadata line ---- */
.meta { color: #57606a; font-size: 13px; }

/* ---- Images ---- */
img {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 16px 0;
  border: 1px solid var(--border);
  border-radius: 4px;
}

figure        { margin: 16px 0; }
figcaption    { font-size: 13px; color: #57606a; margin-top: 6px; text-align: center; }

/* ---- Notices (warnings, orphans) ---- */
aside.warning {
  background: var(--warning-bg);
  border: 1px solid var(--warning-border);
  border-radius: 6px;
  padding: 12px 16px;
  margin: 16px 0;
  font-size: 14px;
}

aside.warning::before {
  content: "⚠ Contradiction flagged by lint: ";
  font-weight: 600;
}

aside.orphan {
  background: var(--orphan-bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 12px 16px;
  margin: 16px 0;
  font-size: 14px;
  color: #57606a;
}

/* ---- Severity colors (lint-contradictions.html) ---- */
tr.severity-high   td { background: #ffd7d7; }
tr.severity-medium td { background: #fff3cd; }
tr.severity-low    td { background: #e8f5e9; }

.badge {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 600;
  color: #fff;
}
.badge-high   { background: #cf222e; }
.badge-medium { background: #d29922; }
.badge-low    { background: #1a7f37; }

/* ---- Logo and icons (domain icon, page icon) ---- */
.wiki-logo               { height: 24px; width: auto; max-width: none; display: inline-block; vertical-align: middle; margin: 0; border: none; border-radius: 0; flex-shrink: 0; }
.header-left             { display: flex; align-items: center; gap: 8px; }
.header-right            { display: flex; align-items: center; gap: 6px; }
.domain-icon, .page-icon { font-size: 18px; line-height: 1; }
.icon-cell               { text-align: center; font-size: 18px; width: 40px; padding: 6px 4px; }
h1 .page-icon            { font-size: 1.5rem; vertical-align: middle; }
`;

const CSS_RTL_SUPPLEMENT_ = `
/* ---- RTL language overrides ---- */
html       { direction: rtl; }
body       { text-align: right; }
ul, ol     { padding-left: 0; padding-right: 24px; }
blockquote { border-left: none; border-right: 4px solid var(--border); padding-left: 0; padding-right: 16px; }
th, td     { text-align: right; }
`;

function getWikiCss_() {
  return isRtlLanguage_() ? CSS_BASE_ + CSS_RTL_SUPPLEMENT_ : CSS_BASE_;
}

function ensureWikiCss_(wikiFolder) {
  writeFile_(wikiFolder, 'wiki.css', getWikiCss_(), 'text/css');
}

const INDEX_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Index</title>
  <link rel="stylesheet" href="wiki.css">
</head>
<body>
  <h1><img class="wiki-logo" src="logo.png" alt="LLM Wiki logo"> <span class="domain-icon">DOMAIN_EMOJI</span> Index</h1>
  <table>
    <thead>
      <tr><th>Icon</th><th>Page</th><th>Type</th><th>Summary</th><th>Updated</th></tr>
    </thead>
    <tbody>
    </tbody>
  </table>
</body>
</html>`;

const LOG_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Operations Log</title>
  <link rel="stylesheet" href="wiki.css">
</head>
<body>
  <h1><img class="wiki-logo" src="logo.png" alt="LLM Wiki logo"> <span class="domain-icon">DOMAIN_EMOJI</span> Operations Log</h1>
  <table>
    <thead>
      <tr><th>Date</th><th>Operation</th><th>Source</th><th>Pages Touched</th><th>Notes</th></tr>
    </thead>
    <tbody>
    </tbody>
  </table>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Page CRUD
// ---------------------------------------------------------------------------

// Returns the HTML string of an existing wiki page, or '' if it doesn't exist.
function readPage_(wikiFolder, slug) {
  const iter = wikiFolder.getFilesByName(slug + '.html');
  return iter.hasNext() ? readFile_(iter.next()) : '';
}

// Writes (or overwrites) a wiki page.
function writePage_(wikiFolder, slug, html) {
  writeFile_(wikiFolder, slug + '.html', html, 'text/html');
}

// ---------------------------------------------------------------------------
// Index regeneration
// Reads metadata from every .html page in wikiFolder (skipping index.html)
// and rebuilds the <tbody> of index.html.
// ---------------------------------------------------------------------------
function updateIndex_(wikiFolder, domainFolder) {
  const rows        = [];
  const domainEmoji = getDomainEmoji_(domainFolder);

  listFiles_(wikiFolder).forEach(function(file) {
    const name = file.getName();
    if (name === 'index.html' || !name.endsWith('.html')) return;

    const html    = readFile_(file);
    const icon    = _extractMeta_(html, 'icon') || '📄';
    const title   = _extractTitle_(html);
    const type    = _extractMeta_(html, 'type');
    const updated = _extractMeta_(html, 'updated');
    const summary = _extractSummary_(html);

    rows.push(
      `      <tr>\n` +
      `        <td class="icon-cell">${icon}</td>\n` +
      `        <td><a href="${name}">${_esc_(title)}</a></td>\n` +
      `        <td>${_esc_(type)}</td>\n` +
      `        <td>${_esc_(summary)}</td>\n` +
      `        <td>${_esc_(updated)}</td>\n` +
      `      </tr>`
    );
  });

  const indexFile = getOrCreateFile_(wikiFolder, 'index.html', INDEX_TEMPLATE, 'text/html');
  let   content   = readFile_(indexFile);

  // Replace the entire tbody content
  content = content.replace(
    /(<tbody>)([\s\S]*?)(<\/tbody>)/,
    `$1\n${rows.join('\n')}\n    $3`
  );
  content = content.replace('DOMAIN_EMOJI', domainEmoji);
  indexFile.setContent(content);
}

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------

// Appends a single <tr> row to log.html in the domain folder.
function appendLog_(domainFolder, operation, source, pageSlugs, notes) {
  const logFile = getOrCreateFile_(domainFolder, 'log.html', LOG_TEMPLATE, 'text/html');
  let   content = readFile_(logFile);
  const date    = new Date().toISOString();

  const row =
    `      <tr>\n` +
    `        <td>${date}</td>\n` +
    `        <td>${_esc_(operation)}</td>\n` +
    `        <td>${_esc_(source)}</td>\n` +
    `        <td>${_esc_(pageSlugs.join(', '))}</td>\n` +
    `        <td>${_esc_(notes)}</td>\n` +
    `      </tr>`;

  content = content.replace(/<\/tbody>/, `${row}\n    </tbody>`);
  content = content.replace('DOMAIN_EMOJI', getDomainEmoji_(domainFolder));
  logFile.setContent(content);
}

// ---------------------------------------------------------------------------
// Query log — cross-domain, lives at the knowledgebase root (see Query.gs)
// ---------------------------------------------------------------------------

const QUERY_LOG_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Query Log</title>
  <link rel="stylesheet" href="wiki.css">
</head>
<body>
  <h1><img class="wiki-logo" src="logo.png" alt="LLM Wiki logo"> 🔍 Query Log</h1>
  <table>
    <thead>
      <tr><th>Date</th><th>Question</th><th>Domain</th><th>Sources</th><th>Answer</th></tr>
    </thead>
    <tbody>
    </tbody>
  </table>
</body>
</html>`;

// Appends a single <tr> row to query-log.html at the knowledgebase root.
function appendQueryLog_(question, domain, sources, answerHtml) {
  const root = DriveApp.getFolderById(getKnowledgebaseFolderId_());
  if (!root.getFilesByName('wiki.css').hasNext()) ensureWikiCss_(root);
  ensureWikiLogo_(root);

  const logFile = getOrCreateFile_(root, 'query-log.html', QUERY_LOG_TEMPLATE, 'text/html');
  let   content = readFile_(logFile);
  const date    = new Date().toISOString();

  const sourcesCell = sources.length
    ? sources.map(function(s) {
        return `<a href="${_esc_(s.url)}" target="_blank" rel="noopener">${_esc_(s.domain)}/${_esc_(s.slug)}</a>`;
      }).join(', ')
    : '(none)';

  const row =
    `      <tr>\n` +
    `        <td>${date}</td>\n` +
    `        <td>${_esc_(question)}</td>\n` +
    `        <td>${_esc_(domain || 'all')}</td>\n` +
    `        <td>${sourcesCell}</td>\n` +
    `        <td>${_esc_(_extractSummary_(answerHtml) || '(empty)')}</td>\n` +
    `      </tr>`;

  content = content.replace(/<\/tbody>/, `${row}\n    </tbody>`);
  logFile.setContent(content);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function _extractMeta_(html, name) {
  // Find each <meta> tag and check its name=/content= attributes independently,
  // regardless of order — LLMs sometimes write content= before name=.
  const tagRe = /<meta\b[^>]*>/gi;
  let tag;
  while ((tag = tagRe.exec(html)) !== null) {
    const nameMatch = tag[0].match(/\bname\s*=\s*"([^"]*)"/i);
    if (!nameMatch || nameMatch[1] !== name) continue;
    const contentMatch = tag[0].match(/\bcontent\s*=\s*"([^"]*)"/i);
    return contentMatch ? contentMatch[1] : '';
  }
  return '';
}

function _extractTitle_(html) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? m[1].replace(/\s*\(Stub\)\s*$/, '').trim() : '';
}

// Extracts the first <p> tag content as a summary (max 200 chars).
function _extractSummary_(html) {
  const m = html.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  if (!m) return '';
  const plain = m[1].replace(/<[^>]+>/g, '').trim();
  return plain.length > 200 ? plain.slice(0, 199) + '…' : plain;
}

// Minimal HTML entity escaping for values inserted into HTML attributes/cells.
function _esc_(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Inverse of _esc_ — unescapes HTML entities back to their literal characters.
function _unesc_(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}
