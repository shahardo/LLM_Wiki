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
    // PDFs are sent to Gemini as inline binary (so it can see figures and layout)
    // AND as extracted text. Embedded images are also extracted from the OCR doc
    // and saved to wiki/images/ so wiki pages can reference them.
    const baseName  = _safeBaseName_(rawFile.getName());
    Logger.log(`ingestFile_: extracting PDF text (baseName: ${baseName})`);
    const pdfBlob   = rawFile.getBlob();
    const { text: extractedText, imageResults } = extractPdfText_(
      pdfBlob, rawFile.getName(), getImagesFolder_(folders.wiki), baseName
    );
    imageBlobs = [pdfBlob];
    imageRefs  = imageResults.map(function(r) { return r.filename; });
    rawContent =
      `[Source: ${rawFile.getName()} (PDF — extracted text below; visual content attached inline)]\n\n` +
      extractedText;
    Logger.log(`ingestFile_: PDF extracted — ${extractedText.length} chars, ${imageResults.length} image(s)`);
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
    pass1Raw = callGeminiCached_(cacheName, _PASS1_TASK_);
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
    pagePlan = JSON.parse(pass1Raw);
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

  pagePlan.pages.forEach(function(page) {
    Logger.log(`ingestFile_: Pass 2 — "${page.slug}" (${page.action})`);
    try {
      const existingHtml   = readPage_(folders.wiki, page.slug);
      const variableSuffix = _buildPass2Prompt_(page, existingHtml, imageRefs);

      let updatedHtml;
      if (cacheName) {
        updatedHtml = callGeminiCached_(cacheName, variableSuffix);
      } else if (imageBlobs.length > 0) {
        const blobParts = imageBlobs.map(function(b) {
          return { inlineData: { mimeType: b.getContentType(), data: Utilities.base64Encode(b.getBytes()) } };
        });
        updatedHtml = callGeminiWithParts_(schemaText, [
          { text: _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRefs) },
        ].concat(blobParts));
      } else {
        updatedHtml = callGemini_(schemaText, _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, []));
      }

      writePage_(folders.wiki, page.slug, updatedHtml);
      touchedSlugs.push(page.slug + '.html');
      Logger.log(`ingestFile_: Pass 2 — wrote "${page.slug}.html" (${updatedHtml.length} chars)`);
    } catch (e) {
      Logger.log(`Pass 2 failed for slug "${page.slug}": ${e.message}\n${e.stack}`);
    }
  });

  // ------------------------------------------------------------------
  // Post-processing
  // ------------------------------------------------------------------
  Logger.log('ingestFile_: updating index');
  updateIndex_(folders.wiki);
  Logger.log('ingestFile_: appending to log');
  appendLog_(folders.domain, 'INGEST', rawFile.getName(), touchedSlugs, pagePlan.source_summary || '');
  Logger.log(`ingestFile_: archiving "${rawFile.getName()}"`);
  moveFile_(rawFile, folders.archive);

  if (cacheName) {
    try { deleteContentCache_(cacheName); } catch (_) {}
  }
  Logger.log(`ingestFile_: done — touched: [${touchedSlugs.join(', ')}]`);
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

// Used as the variable suffix for a cached Pass 1 call (shared context already in cache).
const _PASS1_TASK_ =
  'Based on the wiki index and source document provided, identify which wiki pages ' +
  'to create or update. Return JSON only — no markdown fences, no commentary.';

function _buildPass1Prompt_(indexHtml, rawContent) {
  // Self-contained version used when caching is unavailable.
  return `Current wiki index:\n${indexHtml}\n\n---\nNew source document:\n${rawContent}\n\n---\n${_PASS1_TASK_}`;
}

function _buildPass2Prompt_(page, existingHtml, imageRefs) {
  // Variable suffix for a cached call.
  const action = page.action === 'create' ? 'Create' : 'Update';
  let prompt =
    `Task: ${action} the wiki page for "${page.title}" (slug: ${page.slug}).\n` +
    `Reason: ${page.reason}\n`;
  if (imageRefs && imageRefs.length > 0) {
    prompt +=
      `The following images from this source are saved in the wiki:\n` +
      imageRefs.map(function(r) { return '  <img src="' + r + '" alt="…">'; }).join('\n') + '\n' +
      'Include these where relevant in the page body.\n';
  }
  prompt +=
    `\nExisting page content:\n${existingHtml || '(new page — no existing content)'}\n\n` +
    'Return the complete HTML for this page only. No commentary, no markdown.';
  return prompt;
}

function _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRefs) {
  // Self-contained version used when caching is unavailable.
  return (
    `Current wiki index:\n${indexHtml}\n\n---\n` +
    `New source document:\n${rawContent}\n\n---\n` +
    _buildPass2Prompt_(page, existingHtml, imageRefs)
  );
}
