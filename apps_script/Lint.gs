// ---------------------------------------------------------------------------
// Lint.gs — daily wiki health check
//
//   Pass 1 — Contradiction scan  → inline warnings + lint-contradictions.html
//   Pass 2 — Structure review    → stubs for missing pages, orphan notices
//   Pass 3 — Lint Modify         → model-driven mutations:
//               • fix simple contradictions
//               • merge near-duplicate pages
//               • split oversized pages
//               • repair broken / missing links
// ---------------------------------------------------------------------------

// Public entry point called by the daily trigger.
function lintAllDomains() {
  const schema  = getSchemaText_();
  getDomains_().forEach(function(domain) {
    try {
      lintDomain_(domain, schema);
    } catch (e) {
      Logger.log(`[${domain}] lintDomain_ failed: ${e.message}`);
    }
  });
}

// Full lint pipeline for one knowledge domain.
function lintDomain_(domain, schemaText) {
  const folders   = getDomainFolders_(domain);
  const wikiFiles = listFiles_(folders.wiki).filter(function(f) {
    const n = f.getName();
    return n.endsWith('.html') && n !== 'index.html';
  });

  if (wikiFiles.length === 0) {
    Logger.log(`[${domain}] No wiki pages to lint.`);
    return;
  }

  const allSlugs = wikiFiles.map(f => f.getName());

  // ------------------------------------------------------------------
  // Pass 1 — Contradiction scan
  // ------------------------------------------------------------------
  const allPagesHtml = wikiFiles
    .map(f => `<!-- PAGE: ${f.getName()} -->\n${readFile_(f)}`)
    .join('\n\n');

  const contradictions = _runContradictionScan_(schemaText, allPagesHtml);

  if (contradictions.length > 0) {
    _applyContradictionWarnings_(contradictions, folders.wiki);
  }
  _writeContradictionReport_(contradictions, folders.domain, domain);
  Logger.log(`[${domain}] ${contradictions.length} contradiction(s) flagged.`);

  // ------------------------------------------------------------------
  // Pass 2 — Structure review
  // ------------------------------------------------------------------
  const indexFile = getOrCreateFile_(folders.wiki, 'index.html', INDEX_TEMPLATE, 'text/html');
  const indexHtml = readFile_(indexFile);
  const structure = _runStructureReview_(schemaText, indexHtml, allSlugs);

  _applyStructuralFixes_(structure, folders.wiki);

  // ------------------------------------------------------------------
  // Pass 3 — Lint Modify
  // ------------------------------------------------------------------
  _applyLintModify_(contradictions, structure, folders.wiki, schemaText, indexHtml);

  // Rebuild index after all mutations.
  updateIndex_(folders.wiki, folders.domain);

  // ------------------------------------------------------------------
  // Log
  // ------------------------------------------------------------------
  const fixable   = contradictions.filter(c => c.auto_fix && c.auto_fix.fixable).length;
  const notes = [
    `${contradictions.length} contradiction(s), ${fixable} auto-fixed`,
    `${(structure.orphans || []).length} orphan(s)`,
    `${(structure.missing_pages || []).length} missing link(s) stubbed`,
    `${(structure.merge_suggestions || []).length} merge(s)`,
    `${(structure.split_suggestions || []).length} split(s)`,
    `${(structure.link_fixes || []).length} link fix(es)`,
  ].join('; ');

  appendLog_(folders.domain, 'LINT', '(all pages)', allSlugs, notes);
}

// ---------------------------------------------------------------------------
// Pass 1 — Contradiction scan
// ---------------------------------------------------------------------------

function _runContradictionScan_(schemaText, allPagesHtml) {
  const prompt =
    'Scan the following wiki pages for factual contradictions. ' +
    'Return JSON only — no markdown fences, no commentary.\n\n' +
    allPagesHtml;
  try {
    return JSON.parse(_stripModelJson_(callGemini_(schemaText, prompt))).contradictions || [];
  } catch (e) {
    Logger.log(`Contradiction scan failed: ${e.message}`);
    return [];
  }
}

// Injects an inline <aside class="warning"> after </h1> in each affected page.
function _applyContradictionWarnings_(contradictions, wikiFolder) {
  contradictions.forEach(function(c) {
    (c.pages || []).forEach(function(filename) {
      const iter = wikiFolder.getFilesByName(filename);
      if (!iter.hasNext()) return;
      const file    = iter.next();
      let   content = readFile_(file);

      // Avoid injecting duplicate warnings across lint runs.
      const warningId = `data-contradiction="${_fingerprint_(c.claim_a + c.claim_b)}"`;
      if (content.includes(warningId)) return;

      const warning =
        `  <aside class="warning" ${warningId}>\n` +
        `    <strong>Severity: ${_esc_(c.severity || 'unknown')}</strong> — ` +
        `${_esc_(c.claim_a)} / ${_esc_(c.claim_b)}\n` +
        `  </aside>`;

      file.setContent(content.replace(/<\/h1>/, `</h1>\n${warning}`));
    });
  });
}

// Writes (or overwrites) lint-contradictions.html in the domain folder.
// Rows are color-coded: high = red, medium = amber, low = green.
function _writeContradictionReport_(contradictions, domainFolder, domain) {
  const date  = new Date().toISOString();
  const title = `Contradiction Report — ${domain.replace(/_/g, ' ')}`;

  let bodyContent;
  if (contradictions.length === 0) {
    bodyContent = `  <p class="meta">No contradictions found in this run.</p>\n`;
  } else {
    const rows = contradictions.map(function(c) {
      const sev       = (c.severity || 'low').toLowerCase();
      const label     = sev.charAt(0).toUpperCase() + sev.slice(1);
      const pageLinks = (c.pages || [])
        .map(p => `<a href="wiki/${_esc_(p)}">${_esc_(p)}</a>`)
        .join(', ');
      const autoFix   = c.auto_fix && c.auto_fix.fixable
        ? `<br><em>Auto-fix queued: ${_esc_(c.auto_fix.resolution || '')}</em>`
        : '';
      return (
        `      <tr class="severity-${_esc_(sev)}">\n` +
        `        <td><span class="badge badge-${_esc_(sev)}">${_esc_(label)}</span></td>\n` +
        `        <td>${pageLinks}</td>\n` +
        `        <td>${_esc_(c.claim_a || '')}</td>\n` +
        `        <td>${_esc_(c.claim_b || '')}${autoFix}</td>\n` +
        `      </tr>`
      );
    });

    bodyContent =
      `  <p class="meta">${contradictions.length} contradiction(s) found.</p>\n` +
      `  <table>\n` +
      `    <thead>\n` +
      `      <tr><th>Severity</th><th>Affected Pages</th><th>Claim A</th><th>Claim B</th></tr>\n` +
      `    </thead>\n` +
      `    <tbody>\n${rows.join('\n')}\n    </tbody>\n` +
      `  </table>\n`;
  }

  const html =
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n` +
    `  <meta charset="UTF-8">\n` +
    `  <title>${_esc_(title)}</title>\n` +
    `  <link rel="stylesheet" href="wiki/wiki.css">\n` +
    `</head>\n<body>\n` +
    `  <header>\n` +
    `    <a href="wiki/index.html">← Wiki Index</a>\n` +
    `    <span class="meta">Generated: ${_esc_(date)}</span>\n` +
    `  </header>\n` +
    `  <h1>${_esc_(title)}</h1>\n` +
    bodyContent +
    `</body>\n</html>`;

  writeFile_(domainFolder, 'lint-contradictions.html', html, 'text/html');
}

// ---------------------------------------------------------------------------
// Pass 2 — Structure review
// ---------------------------------------------------------------------------

function _runStructureReview_(schemaText, indexHtml, allSlugs) {
  const prompt =
    'Review the wiki structure. Return JSON only — no markdown fences, no commentary.\n\n' +
    `Current index:\n${indexHtml}\n\n---\nAll page slugs:\n${allSlugs.join('\n')}`;
  try {
    return JSON.parse(_stripModelJson_(callGemini_(schemaText, prompt)));
  } catch (e) {
    Logger.log(`Structure review failed: ${e.message}`);
    return {};
  }
}

// Creates stubs for broken links and adds orphan notices to un-linked pages.
function _applyStructuralFixes_(structure, wikiFolder) {
  (structure.missing_pages || []).forEach(function(item) {
    if (!item.missing_slug) return;
    const slug = item.missing_slug.replace(/\.html$/, '');
    if (readPage_(wikiFolder, slug)) return; // already exists
    writePage_(wikiFolder, slug, _buildStubPage_(item.suggested_title || slug, item.linked_from || ''));
    Logger.log(`Stub created: ${slug}.html`);
  });

  (structure.orphans || []).forEach(function(filename) {
    const iter = wikiFolder.getFilesByName(filename);
    if (!iter.hasNext()) return;
    const file    = iter.next();
    let   content = readFile_(file);
    if (content.includes('class="orphan"')) return;
    file.setContent(content.replace(
      /<\/h1>/,
      `</h1>\n  <aside class="orphan">This page has no inbound links from other wiki pages.</aside>`
    ));
  });

  // Reorganize observations require human judgment — log only.
  (structure.reorganize || []).forEach(r => Logger.log(`REORGANIZE: ${r.observation}`));
}

// ---------------------------------------------------------------------------
// Pass 3 — Lint Modify
// Orchestrates all model-driven mutations in priority order.
// ---------------------------------------------------------------------------

function _applyLintModify_(contradictions, structure, wikiFolder, schemaText, indexHtml) {
  // 1. Fix simple, auto-resolvable contradictions
  const fixable = contradictions.filter(c => c.auto_fix && c.auto_fix.fixable);
  if (fixable.length > 0) {
    _fixSimpleContradictions_(fixable, wikiFolder, schemaText);
  }

  // 2. Merge near-duplicate pages
  (structure.merge_suggestions || []).forEach(function(suggestion) {
    _executeMerge_(suggestion, wikiFolder, schemaText, indexHtml);
  });

  // 3. Split oversized / overly complex pages
  (structure.split_suggestions || []).forEach(function(suggestion) {
    _executeSplit_(suggestion, wikiFolder, schemaText, indexHtml);
  });

  // 4. Repair broken or missing links (string-level replacements — no model needed)
  if ((structure.link_fixes || []).length > 0) {
    _executeLinksUpdates_(structure.link_fixes, wikiFolder);
  }
}

// ---------------------------------------------------------------------------
// Lint Modify — Fix simple contradictions
// ---------------------------------------------------------------------------

function _fixSimpleContradictions_(fixable, wikiFolder, schemaText) {
  fixable.forEach(function(c) {
    const slug = (c.auto_fix.fix_page || '').replace(/\.html$/, '');
    if (!slug) return;

    const existingHtml = readPage_(wikiFolder, slug);
    if (!existingHtml) return;

    const prompt =
      `A factual contradiction has been detected in the page "${slug}.html".\n` +
      `Contradiction: ${c.claim_a} vs ${c.claim_b}\n` +
      `Resolution: ${c.auto_fix.resolution}\n\n` +
      `Current page content:\n${existingHtml}\n\n` +
      `Apply the resolution to fix the contradiction. ` +
      `Return the complete updated HTML only. No commentary, no markdown.`;

    try {
      writePage_(wikiFolder, slug, callGemini_(schemaText, prompt));
      Logger.log(`Contradiction fixed: ${slug}.html`);
    } catch (e) {
      Logger.log(`Contradiction fix failed (${slug}): ${e.message}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Lint Modify — Merge near-duplicate pages
// ---------------------------------------------------------------------------

function _executeMerge_(suggestion, wikiFolder, schemaText, indexHtml) {
  if (!suggestion.pages || suggestion.pages.length < 2) return;

  const slug1 = suggestion.pages[0].replace(/\.html$/, '');
  const slug2 = suggestion.pages[1].replace(/\.html$/, '');

  const page1Html = readPage_(wikiFolder, slug1);
  const page2Html = readPage_(wikiFolder, slug2);

  if (!page1Html || !page2Html) {
    Logger.log(`Merge skipped (missing page): ${slug1} + ${slug2}`);
    return;
  }

  const prompt =
    `These two wiki pages cover overlapping topics and should be merged.\n` +
    `Keep the slug "${slug1}" for the merged result.\n` +
    `Reason: ${suggestion.reason}\n\n` +
    `--- Page 1 (${slug1}.html) ---\n${page1Html}\n\n` +
    `--- Page 2 (${slug2}.html) ---\n${page2Html}\n\n` +
    `Wiki index for cross-link context:\n${indexHtml}\n\n` +
    `Return the complete HTML for the merged page only. No commentary, no markdown.`;

  try {
    writePage_(wikiFolder, slug1, callGemini_(schemaText, prompt));
    writePage_(wikiFolder, slug2, _buildRedirectStub_(slug2, slug1, suggestion.reason));
    Logger.log(`Merged: ${slug2}.html → ${slug1}.html`);
  } catch (e) {
    Logger.log(`Merge failed (${slug1} + ${slug2}): ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Lint Modify — Split oversized pages
// ---------------------------------------------------------------------------

function _executeSplit_(suggestion, wikiFolder, schemaText, indexHtml) {
  if (!suggestion.slug) return;
  const slug        = suggestion.slug.replace(/\.html$/, '');
  const originalHtml = readPage_(wikiFolder, slug);
  if (!originalHtml) return;

  // Sub-pass A: plan the split — what pages should be created?
  const planPrompt =
    `This wiki page is too large or complex and should be split into focused sub-pages.\n` +
    `Reason: ${suggestion.reason}\n` +
    `Suggested splits from structure review: ${JSON.stringify(suggestion.proposed_splits || [])}\n\n` +
    `Original page (${slug}.html):\n${originalHtml}\n\n` +
    `Return JSON only — list the pages to create:\n` +
    `{"pages":[{"slug":"new-slug","title":"Title","scope":"what content goes here"}]}`;

  let splitPlan;
  try {
    splitPlan = JSON.parse(_stripModelJson_(callGemini_(schemaText, planPrompt)));
  } catch (e) {
    Logger.log(`Split plan failed (${slug}): ${e.message}`);
    return;
  }

  if (!splitPlan.pages || splitPlan.pages.length < 2) return;

  // Sub-pass B: write each sub-page
  const createdSlugs = [];
  splitPlan.pages.forEach(function(page) {
    const pagePrompt =
      `Write the HTML for the "${page.title}" sub-page, split from "${slug}.html".\n` +
      `Content scope: ${page.scope}\n\n` +
      `Source page to extract from:\n${originalHtml}\n\n` +
      `Wiki index:\n${indexHtml}\n\n` +
      `Slug for this page: ${page.slug}\n` +
      `Include a back-link to the overview: <a href="${slug}.html">← ${slug}</a>\n\n` +
      `Return the complete HTML only. No commentary, no markdown.`;
    try {
      writePage_(wikiFolder, page.slug, callGemini_(schemaText, pagePrompt));
      createdSlugs.push(page.slug + '.html');
    } catch (e) {
      Logger.log(`Split sub-page failed (${page.slug}): ${e.message}`);
    }
  });

  if (createdSlugs.length < 2) return;

  // Sub-pass C: rewrite the original page as a brief overview linking to the sub-pages
  const overviewPrompt =
    `The page "${slug}.html" has been split. Rewrite it as a short overview page ` +
    `that introduces the topic and links to the new sub-pages.\n` +
    `Sub-pages: ${createdSlugs.join(', ')}\n\n` +
    `Original page:\n${originalHtml}\n\n` +
    `Return the complete HTML for the overview page only. No commentary, no markdown.`;

  try {
    writePage_(wikiFolder, slug, callGemini_(schemaText, overviewPrompt));
    Logger.log(`Split ${slug}.html → ${createdSlugs.join(', ')}`);
  } catch (e) {
    Logger.log(`Overview rewrite failed (${slug}): ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Lint Modify — Repair broken / missing links
// ---------------------------------------------------------------------------

// Applies href replacements grouped by page. No model call needed — the
// structure review already identified the correct target slug.
function _executeLinksUpdates_(linkFixes, wikiFolder) {
  const byFile = {};
  linkFixes.forEach(function(fix) {
    if (!fix.slug || !fix.broken_href || !fix.correct_href) return;
    (byFile[fix.slug] = byFile[fix.slug] || []).push(fix);
  });

  Object.keys(byFile).forEach(function(filename) {
    const iter = wikiFolder.getFilesByName(filename);
    if (!iter.hasNext()) return;

    const file  = iter.next();
    let content = readFile_(file);

    byFile[filename].forEach(function(fix) {
      const escaped = fix.broken_href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      content = content.replace(
        new RegExp(`href="${escaped}"`, 'g'),
        `href="${fix.correct_href}"`
      );
    });

    file.setContent(content);
    Logger.log(`Link fixes applied to ${filename}: ${byFile[filename].length} fix(es)`);
  });
}

// ---------------------------------------------------------------------------
// Shared page-building helpers
// ---------------------------------------------------------------------------

function _buildStubPage_(title, linkedFrom) {
  const date = new Date().toISOString().slice(0, 10);
  return (
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n` +
    `  <meta charset="UTF-8">\n` +
    `  <meta name="type" content="stub">\n` +
    `  <meta name="updated" content="${date}">\n` +
    `  <meta name="sources" content="">\n` +
    `  <title>${_esc_(title)} (Stub)</title>\n` +
    `  <link rel="stylesheet" href="wiki.css">\n` +
    `</head>\n<body>\n` +
    `  <header><a href="index.html">← Index</a></header>\n` +
    `  <h1>${_esc_(title)}</h1>\n` +
    `  <aside class="orphan">This stub was created automatically by lint.` +
    (linkedFrom ? ` Referenced from <a href="${_esc_(linkedFrom)}">${_esc_(linkedFrom)}</a>.` : '') +
    ` Drop a source file in raw/ to populate this page.</aside>\n` +
    `</body>\n</html>`
  );
}

function _buildRedirectStub_(fromSlug, toSlug, reason) {
  const date = new Date().toISOString().slice(0, 10);
  return (
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n` +
    `  <meta charset="UTF-8">\n` +
    `  <meta name="type" content="redirect">\n` +
    `  <meta name="updated" content="${date}">\n` +
    `  <title>Merged — see ${_esc_(toSlug)}</title>\n` +
    `  <link rel="stylesheet" href="wiki.css">\n` +
    `</head>\n<body>\n` +
    `  <header><a href="index.html">← Index</a></header>\n` +
    `  <h1>Page Merged</h1>\n` +
    `  <aside class="orphan">This page was merged into ` +
    `<a href="${_esc_(toSlug)}.html">${_esc_(toSlug)}</a> during lint. ` +
    `Reason: ${_esc_(reason)}</aside>\n` +
    `</body>\n</html>`
  );
}

function _fingerprint_(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}
