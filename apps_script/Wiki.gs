// ---------------------------------------------------------------------------
// Wiki.gs — read/write wiki pages, update index, append to log
// ---------------------------------------------------------------------------

const INDEX_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Index</title>
  <link rel="stylesheet" href="wiki.css">
</head>
<body>
  <h1>Index</h1>
  <table>
    <thead>
      <tr><th>Page</th><th>Type</th><th>Summary</th><th>Updated</th></tr>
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
  <h1>Operations Log</h1>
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
function updateIndex_(wikiFolder) {
  const rows = [];

  listFiles_(wikiFolder).forEach(function(file) {
    const name = file.getName();
    if (name === 'index.html' || !name.endsWith('.html')) return;

    const html    = readFile_(file);
    const title   = _extractTitle_(html);
    const type    = _extractMeta_(html, 'type');
    const updated = _extractMeta_(html, 'updated');
    const summary = _extractSummary_(html);

    rows.push(
      `      <tr>\n` +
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
  indexFile.setContent(content);
}

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------

// Appends a single <tr> row to log.html in the domain folder.
function appendLog_(domainFolder, operation, source, pageSlugs, notes) {
  const logFile = getOrCreateFile_(domainFolder, 'log.html', LOG_TEMPLATE, 'text/html');
  const content = readFile_(logFile);
  const date    = new Date().toISOString();

  const row =
    `      <tr>\n` +
    `        <td>${date}</td>\n` +
    `        <td>${_esc_(operation)}</td>\n` +
    `        <td>${_esc_(source)}</td>\n` +
    `        <td>${_esc_(pageSlugs.join(', '))}</td>\n` +
    `        <td>${_esc_(notes)}</td>\n` +
    `      </tr>`;

  logFile.setContent(content.replace('    </tbody>', `${row}\n    </tbody>`));
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function _extractMeta_(html, name) {
  const m = html.match(new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 'i'));
  return m ? m[1] : '';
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
  return plain.length > 200 ? plain.slice(0, 197) + '…' : plain;
}

// Minimal HTML entity escaping for values inserted into HTML attributes/cells.
function _esc_(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
