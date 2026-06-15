// ---------------------------------------------------------------------------
// Ingest.gs — process raw source files into wiki pages
// ---------------------------------------------------------------------------

// Public entry point called by the time-based trigger.
function checkAllDomains() {
  const domains = getDomains_();
  Logger.log(`checkAllDomains: start — domains: [${domains.join(', ')}]`);
  const schema = getSchemaText_();
  Logger.log(`checkAllDomains: schema loaded (${schema.length} chars)`);
  domains.forEach(function(domain) {
    try {
      ingestDomain_(domain, schema);
    } catch (e) {
      Logger.log(`[${domain}] ingestDomain_ failed: ${e.message}`);
    }
  });
  Logger.log('checkAllDomains: done');
}

// Processes all files currently in the raw/ folder for one domain.
function ingestDomain_(domain, schema) {
  Logger.log(`[${domain}] ingestDomain_: start`);
  const folders  = getDomainFolders_(domain);
  ensureWikiCss_(folders.wiki);
  ensureWikiLogo_(folders.wiki);
  const rawFiles = listFiles_(folders.raw);
  Logger.log(`[${domain}] raw/ contains ${rawFiles.length} file(s)`);
  if (rawFiles.length === 0) {
    Logger.log(`[${domain}] nothing to ingest — skipping`);
    return;
  }

  rawFiles.forEach(function(file) {
    Logger.log(`[${domain}] processing file: "${file.getName()}" (${file.getMimeType()})`);
    try {
      ingestFile_(file, folders, schema);
    } catch (e) {
      Logger.log(`[${domain}] ingestFile_ failed for "${file.getName()}": ${e.message}\n${e.stack}`);
      appendLog_(folders.domain, 'INGEST', file.getName(), [], `ERROR: ${e.message}`);
    }
  });
  Logger.log(`[${domain}] ingestDomain_: done`);
}

// Full ingest pipeline for a single raw file.
function ingestFile_(rawFile, folders, schemaText) {
  const mimeType = rawFile.getMimeType();
  const isImage  = IMAGE_MIME_TYPES.has(mimeType);
  const isPdf    = mimeType === PDF_MIME_TYPE;
  const isDoc    = WORD_MIME_TYPES.has(mimeType) || mimeType === GOOGLE_DOC_MIME_TYPE;

  Logger.log(`ingestFile_: "${rawFile.getName()}" — mime: ${mimeType}, isDoc: ${isDoc}, isPdf: ${isPdf}, isImage: ${isImage}`);

  let rawContent = '';
  let imageBlobs = []; // blobs sent to Gemini inline
  let imageRefs  = []; // relative paths wiki pages use in <img src="…">

  if (isDoc) {
    // Word and Google Docs: extract text and any embedded images.
    // Extracted images are sent to Gemini inline and saved to wiki/images/.
    const baseName = _safeBaseName_(rawFile.getName());
    Logger.log(`ingestFile_: extracting Doc text (baseName: ${baseName})`);
    const { text, imageResults } = extractDocText_(rawFile, getImagesFolder_(folders.wiki), baseName);
    rawContent = text;
    imageRefs  = imageResults.map(function(r) { return r.filename; });
    imageBlobs = imageResults.map(function(r) { return r.blob; });
    Logger.log(`ingestFile_: Doc extracted — ${rawContent.length} chars, ${imageResults.length} image(s)`);
  } else if (isPdf) {
    const pdfBlob = rawFile.getBlob();
    Logger.log('ingestFile_: extracting PDF text');
    const extractedText = extractPdfText_(pdfBlob, rawFile.getName());
    rawContent = `[Source: ${rawFile.getName()} (PDF)]\n\n` + extractedText;
    Logger.log(`ingestFile_: PDF text — ${extractedText.length} chars`);
    // Gemini can also read the PDF visually as inline binary; Groq cannot.
    if (!_isGroq_()) {
      imageBlobs = [pdfBlob];
      Logger.log('ingestFile_: PDF blob attached for Gemini visual reading');
    }
    imageRefs = [];
  } else if (isImage) {
    // Copy the visual source file into wiki/images/ so generated pages can
    // reference it with <img src="images/filename">.
    Logger.log('ingestFile_: image file — copying to wiki/images/');
    copyFileToFolder_(rawFile, getImagesFolder_(folders.wiki), rawFile.getName());
    imageBlobs = [rawFile.getBlob()];
    imageRefs  = [`images/${rawFile.getName()}`];
    rawContent =
      `[Visual source file: ${rawFile.getName()} (${mimeType}). The image is attached inline.\n` +
      `It has been saved as "${imageRefs[0]}". Reference it in wiki pages as:\n` +
      `<img src="${imageRefs[0]}" alt="descriptive alt text">]`;
  } else {
    Logger.log('ingestFile_: plain text file — reading content');
    rawContent = readFile_(rawFile);
    Logger.log(`ingestFile_: read ${rawContent.length} chars`);
  }

  const indexFile = getOrCreateFile_(folders.wiki, 'index.html', INDEX_TEMPLATE, 'text/html');
  const indexHtml = readFile_(indexFile);
  Logger.log(`ingestFile_: index.html loaded (${indexHtml.length} chars)`);

  // Attempt to create a shared context cache. imageBlobs are embedded so Gemini
  // sees them in both Pass 1 and every Pass 2 call without re-encoding each time.
  Logger.log('ingestFile_: creating content cache');
  const cacheName = createContentCache_(schemaText, indexHtml, rawContent, imageBlobs);
  Logger.log(`ingestFile_: cache ${cacheName ? 'created: ' + cacheName : 'not created (content too small — will call directly)'}`);

  // ------------------------------------------------------------------
  // Pass 1 — extraction: which pages to create or update?
  // ------------------------------------------------------------------
  Logger.log('ingestFile_: Pass 1 — sending to Gemini');
  const pass1Prompt = _buildPass1Prompt_(indexHtml, rawContent);

  let pass1Raw;
  if (cacheName) {
    pass1Raw = callGeminiCached_(cacheName, _getPass1Task_());
  } else if (imageBlobs.length > 0) {
    const blobParts = imageBlobs.map(function(b) {
      return { inlineData: { mimeType: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) } };
    });
    pass1Raw = callGeminiWithParts_(schemaText, [{ text: pass1Prompt }].concat(blobParts));
  } else {
    pass1Raw = callGemini_(schemaText, pass1Prompt);
  }
  Logger.log(`ingestFile_: Pass 1 response (${pass1Raw.length} chars): ${pass1Raw.slice(0, 300)}`);

  let pagePlan;
  try {
    pagePlan = JSON.parse(_stripModelJson_(pass1Raw));
  } catch (e) {
    Logger.log(`Pass 1 JSON parse failed: ${pass1Raw}`);
    throw new Error('Failed to parse page plan from Gemini.');
  }

  if (!pagePlan.pages || pagePlan.pages.length === 0) {
    Logger.log('ingestFile_: Pass 1 returned no pages — archiving file');
    appendLog_(folders.domain, 'INGEST', rawFile.getName(), [], 'No pages identified.');
    moveFile_(rawFile, folders.archive);
    return;
  }
  Logger.log(`ingestFile_: Pass 1 identified ${pagePlan.pages.length} page(s): ${pagePlan.pages.map(function(p) { return p.slug + ' (' + p.action + ')'; }).join(', ')}`);

  // ------------------------------------------------------------------
  // Pass 2 — per-page merge
  // The shared prefix (schema + index + raw content + optional image) is
  // already in the cache; only the per-page variable suffix is sent fresh.
  // ------------------------------------------------------------------
  const touchedSlugs = [];
  const rawName      = folders.domain.getName();
  const domainLabel  = rawName.replace(/_/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
  const domainEmoji  = getDomainEmoji_(folders.domain);

  pagePlan.pages.forEach(function(page) {
    Logger.log(`ingestFile_: Pass 2 — "${page.slug}" (${page.action})`);
    try {
      const existingHtml   = readPage_(folders.wiki, page.slug);
      const variableSuffix = _buildPass2Prompt_(page, existingHtml, imageRefs, domainLabel, domainEmoji);

      let updatedHtml;
      if (cacheName) {
        updatedHtml = callGeminiCached_(cacheName, variableSuffix);
      } else if (imageBlobs.length > 0) {
        const blobParts = imageBlobs.map(function(b) {
          return { inlineData: { mimeType: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) } };
        });
        updatedHtml = callGeminiWithParts_(schemaText, [
          { text: _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRefs, domainLabel, domainEmoji) },
        ].concat(blobParts));
      } else {
        updatedHtml = callGemini_(schemaText, _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, [], domainLabel, domainEmoji));
      }

      const cleanHtml = _patchUpdatedTimestamp_(_stripModelHtml_(updatedHtml));
      _assertValidHtml_(cleanHtml, page.slug);
      writePage_(folders.wiki, page.slug, cleanHtml);
      touchedSlugs.push(page.slug + '.html');
      Logger.log(`ingestFile_: Pass 2 — wrote "${page.slug}.html" (${cleanHtml.length} chars)`);
    } catch (e) {
      Logger.log(`Pass 2 failed for slug "${page.slug}": ${e.message}\n${e.stack}`);
    }
  });

  // ------------------------------------------------------------------
  // Post-processing
  // ------------------------------------------------------------------
  Logger.log('ingestFile_: updating index');
  updateIndex_(folders.wiki, folders.domain);
  Logger.log('ingestFile_: appending to log');
  appendLog_(folders.domain, 'INGEST', rawFile.getName(), touchedSlugs, pagePlan.source_summary || '');
  Logger.log(`ingestFile_: archiving "${rawFile.getName()}"`);
  moveFile_(rawFile, folders.archive);

  if (touchedSlugs.length > 0) {
    Logger.log(`ingestFile_: pushing ${touchedSlugs.length} file(s) to GitHub`);
    pushIngestFilesToGithub_(folders.domain.getName(), touchedSlugs, folders);
  }

  if (cacheName) {
    try { deleteContentCache_(cacheName); } catch (_) {}
  }
  Logger.log(`ingestFile_: done — touched: [${touchedSlugs.join(', ')}]`);
}

// ---------------------------------------------------------------------------
// Wiki reset / cleanup
// ---------------------------------------------------------------------------

// Resets all domains to a clean state:
//   - Trashes all .html and .css files in each domain's wiki/ folder
//   - Moves all files from archive/ back to raw/ for re-ingestion
// Run manually from the Apps Script editor when you want a full wiki rebuild.
function cleanupWiki() {
  const domains = getDomains_();
  Logger.log(`cleanupWiki: start — domains: [${domains.join(', ')}]`);
  domains.forEach(function(domain) {
    try {
      _cleanupDomain_(domain);
    } catch (e) {
      Logger.log(`[${domain}] cleanupWiki failed: ${e.message}`);
    }
  });
  Logger.log('cleanupWiki: done');
}

// Deep reset — same as cleanupWiki but also deletes domain-icon.txt so the
// LLM will re-recommend an emoji on the next ingest run.
function deepCleanupWiki() {
  const domains = getDomains_();
  Logger.log(`deepCleanupWiki: start — domains: [${domains.join(', ')}]`);
  domains.forEach(function(domain) {
    try {
      _cleanupDomain_(domain);
      const iter = getDomainFolders_(domain).domain.getFilesByName('domain-icon.txt');
      if (iter.hasNext()) {
        iter.next().setTrashed(true);
        Logger.log(`[${domain}] trashed domain-icon.txt`);
      }
    } catch (e) {
      Logger.log(`[${domain}] deepCleanupWiki failed: ${e.message}`);
    }
  });
  Logger.log('deepCleanupWiki: done');
}

function _cleanupDomain_(domain) {
  const folders = getDomainFolders_(domain);
  const trashed = [];
  const restored = [];

  listFiles_(folders.wiki).forEach(function(file) {
    const name = file.getName();
    if (name.endsWith('.html') || name.endsWith('.css')) {
      file.setTrashed(true);
      trashed.push(name);
      Logger.log(`[${domain}] trashed wiki/${name}`);
    }
  });

  listFiles_(folders.archive).forEach(function(file) {
    moveFile_(file, folders.raw);
    restored.push(file.getName());
    Logger.log(`[${domain}] restored archive/${file.getName()} → raw/`);
  });

  appendLog_(
    folders.domain,
    'CLEANUP',
    'cleanupWiki',
    trashed,
    `Restored ${restored.length} file(s) to raw/: ${restored.join(', ') || 'none'}`
  );
}

// ---------------------------------------------------------------------------
// Output validation
// ---------------------------------------------------------------------------

// Overwrites whatever date the LLM wrote into <meta name="updated"> with the
// actual current timestamp (YYYY-MM-DD HH:MM), so the index always shows an
// accurate ingest time rather than whatever date the model guessed.
function _patchUpdatedTimestamp_(html) {
  const d   = new Date();
  const pad = function(n) { return n < 10 ? '0' + n : String(n); };
  const ts  = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
              ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  return html.replace(/<meta\b[^>]*\bname="updated"\b[^>]*>/i,
                      `<meta name="updated" content="${ts}">`);
}

// Throws if the model's HTML output does not look like a complete HTML document.
// Guards against garbage responses (truncated output, error messages, leftover fences).
function _assertValidHtml_(html, slug) {
  const head = html.slice(0, 200).trim().toLowerCase();
  const tail = html.slice(-200).trim().toLowerCase();
  if (!head.startsWith('<!doctype') && !head.startsWith('<html')) {
    throw new Error(
      `Pass 2 output for "${slug}" is not valid HTML — ` +
      `unexpected start: ${JSON.stringify(html.slice(0, 120))}`
    );
  }
  if (!tail.endsWith('</html>')) {
    throw new Error(
      `Pass 2 output for "${slug}" is not valid HTML — ` +
      `unexpected end: ${JSON.stringify(html.slice(-120))}`
    );
  }
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

// Returns the Pass 1 task instruction, including a language note when not English.
// Used both as the variable suffix for a cached call and embedded in the self-contained prompt.
function _getPass1Task_() {
  const lang = getWikiLanguage_();
  let task =
    'Based on the wiki index and source document provided, identify which wiki pages ' +
    'to create or update. Return JSON only — no markdown fences, no commentary.';
  if (lang.toLowerCase() !== 'english') {
    task +=
      `\nPage titles in the JSON must be written in **${lang}**. ` +
      'Slugs remain lowercase ASCII with hyphens only — do not translate slugs.';
  }
  return task;
}

function _buildPass1Prompt_(indexHtml, rawContent) {
  // Self-contained version used when caching is unavailable.
  return `Current wiki index:\n${indexHtml}\n\n---\nNew source document:\n${rawContent}\n\n---\n${_getPass1Task_()}`;
}

function _buildPass2Prompt_(page, existingHtml, imageRefs, domainLabel, domainEmoji) {
  // Variable suffix for a cached call.
  const lang   = getWikiLanguage_();
  const action = page.action === 'create' ? 'Create' : 'Update';
  const arrow  = isRtlLanguage_() ? '→' : '←'; // → for RTL, ← for LTR
  let prompt =
    `Task: ${action} the wiki page for "${page.title}" (slug: ${page.slug}).\n` +
    `Reason: ${page.reason}\n` +
    `Back-link in header-left must be exactly:\n` +
    `  <a href="index.html">${arrow} <span class="domain-icon">${domainEmoji}</span> ${domainLabel} Index</a>\n` +
    `(Do not alter the emoji, arrow, or domain name; do not add span.domain-icon anywhere else in the header.)\n`;
  if (lang.toLowerCase() !== 'english') {
    prompt += `The page <title> tag and <h1> heading must be written in **${lang}**.\n`;
  }
  if (imageRefs && imageRefs.length > 0) {
    prompt +=
      `The following images from this source are saved in the wiki:\n` +
      imageRefs.map(function(r) { return '  <img src="' + r + '" alt="…">'; }).join('\n') + '\n' +
      'Include these where relevant in the page body.\n';
  }
  prompt +=
    `\nExisting page content:\n${existingHtml || '(new page — no existing content)'}\n\n` +
    'Return the complete HTML for this page only. Be thorough and detailed — cover all relevant facts, context, and explanation from the source material. No commentary, no markdown fences.';
  return prompt;
}

function _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRefs, domainLabel, domainEmoji) {
  // Self-contained version used when caching is unavailable.
  return (
    `Current wiki index:\n${indexHtml}\n\n---\n` +
    `New source document:\n${rawContent}\n\n---\n` +
    _buildPass2Prompt_(page, existingHtml, imageRefs, domainLabel, domainEmoji)
  );
}
