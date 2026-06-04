// ---------------------------------------------------------------------------
// Ingest.gs — process raw source files into wiki pages
// ---------------------------------------------------------------------------

// Public entry point called by the time-based trigger.
function checkAllDomains() {
  const schema = getSchemaText_();
  DOMAINS.forEach(function(domain) {
    try {
      ingestDomain_(domain, schema);
    } catch (e) {
      Logger.log(`[${domain}] ingestDomain_ failed: ${e.message}`);
    }
  });
}

// Processes all files currently in the raw/ folder for one domain.
function ingestDomain_(domain, schema) {
  const folders  = getDomainFolders_(domain);
  const rawFiles = listFiles_(folders.raw);
  if (rawFiles.length === 0) return;

  rawFiles.forEach(function(file) {
    try {
      ingestFile_(file, folders, schema);
    } catch (e) {
      Logger.log(`[${domain}] ingestFile_ failed for "${file.getName()}": ${e.message}`);
      appendLog_(folders.domain, 'INGEST', file.getName(), [], `ERROR: ${e.message}`);
    }
  });
}

// Full ingest pipeline for a single raw file.
function ingestFile_(rawFile, folders, schemaText) {
  const mimeType = rawFile.getMimeType();
  const isImage  = IMAGE_MIME_TYPES.has(mimeType);
  const isPdf    = mimeType === PDF_MIME_TYPE;
  const isDoc    = WORD_MIME_TYPES.has(mimeType) || mimeType === GOOGLE_DOC_MIME_TYPE;

  let rawContent = '';
  let imageBlob  = null;
  let imageRef   = ''; // relative path wiki pages use in <img src="…">

  if (isDoc) {
    // Word and Google Docs: extract text only. Embedded images are not extracted
    // because neither .docx nor Google Docs can be sent as Gemini inline binary.
    rawContent = extractDocText_(rawFile);
  } else if (isPdf) {
    // PDFs are sent to Gemini as inline binary (so it can see figures and layout)
    // AND as extracted text (so the full textual content is in rawContent).
    // They are not copied to images/ because PDFs cannot be embedded via <img>.
    imageBlob  = rawFile.getBlob();
    const extractedText = extractPdfText_(imageBlob, rawFile.getName());
    rawContent =
      `[Source: ${rawFile.getName()} (PDF — extracted text below; visual content attached inline)]\n\n` +
      extractedText;
  } else if (isImage) {
    // Copy the visual source file into wiki/images/ so generated pages can
    // reference it with <img src="images/filename">.
    copyFileToFolder_(rawFile, getImagesFolder_(folders.wiki), rawFile.getName());
    imageBlob  = rawFile.getBlob();
    imageRef   = `images/${rawFile.getName()}`;
    rawContent =
      `[Visual source file: ${rawFile.getName()} (${mimeType}). The image is attached inline.\n` +
      `It has been saved as "${imageRef}". Reference it in wiki pages as:\n` +
      `<img src="${imageRef}" alt="descriptive alt text">]`;
  } else {
    rawContent = readFile_(rawFile);
  }

  const indexFile = getOrCreateFile_(folders.wiki, 'index.html', INDEX_TEMPLATE, 'text/html');
  const indexHtml = readFile_(indexFile);

  // Attempt to create a shared context cache. For image files the imageBlob is
  // embedded so Gemini sees it in both Pass 1 and every Pass 2 call without
  // re-encoding the bytes each time.
  const cacheName = createContentCache_(schemaText, indexHtml, rawContent, imageBlob);

  // ------------------------------------------------------------------
  // Pass 1 — extraction: which pages to create or update?
  // ------------------------------------------------------------------
  const pass1Prompt = _buildPass1Prompt_(indexHtml, rawContent);

  let pass1Raw;
  if (cacheName) {
    pass1Raw = callGeminiCached_(cacheName, _PASS1_TASK_);
  } else if (isImage) {
    pass1Raw = callGeminiWithParts_(schemaText, [
      { text: pass1Prompt },
      { inlineData: { mimeType: mimeType, data: Utilities.base64Encode(imageBlob.getBytes()) } },
    ]);
  } else {
    pass1Raw = callGemini_(schemaText, pass1Prompt);
  }

  let pagePlan;
  try {
    pagePlan = JSON.parse(pass1Raw);
  } catch (e) {
    Logger.log(`Pass 1 JSON parse failed: ${pass1Raw}`);
    throw new Error('Failed to parse page plan from Gemini.');
  }

  if (!pagePlan.pages || pagePlan.pages.length === 0) {
    appendLog_(folders.domain, 'INGEST', rawFile.getName(), [], 'No pages identified.');
    moveFile_(rawFile, folders.archive);
    return;
  }

  // ------------------------------------------------------------------
  // Pass 2 — per-page merge
  // The shared prefix (schema + index + raw content + optional image) is
  // already in the cache; only the per-page variable suffix is sent fresh.
  // ------------------------------------------------------------------
  const touchedSlugs = [];

  pagePlan.pages.forEach(function(page) {
    try {
      const existingHtml   = readPage_(folders.wiki, page.slug);
      const variableSuffix = _buildPass2Prompt_(page, existingHtml, imageRef);

      let updatedHtml;
      if (cacheName) {
        updatedHtml = callGeminiCached_(cacheName, variableSuffix);
      } else if (isImage) {
        updatedHtml = callGeminiWithParts_(schemaText, [
          { text: _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRef) },
          { inlineData: { mimeType: mimeType, data: Utilities.base64Encode(imageBlob.getBytes()) } },
        ]);
      } else {
        updatedHtml = callGemini_(schemaText, _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, ''));
      }

      writePage_(folders.wiki, page.slug, updatedHtml);
      touchedSlugs.push(page.slug + '.html');
    } catch (e) {
      Logger.log(`Pass 2 failed for slug "${page.slug}": ${e.message}`);
    }
  });

  // ------------------------------------------------------------------
  // Post-processing
  // ------------------------------------------------------------------
  updateIndex_(folders.wiki);
  appendLog_(folders.domain, 'INGEST', rawFile.getName(), touchedSlugs, pagePlan.source_summary || '');
  moveFile_(rawFile, folders.archive);

  if (cacheName) {
    try { deleteContentCache_(cacheName); } catch (_) {}
  }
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

function _buildPass2Prompt_(page, existingHtml, imageRef) {
  // Variable suffix for a cached call.
  const action = page.action === 'create' ? 'Create' : 'Update';
  let prompt =
    `Task: ${action} the wiki page for "${page.title}" (slug: ${page.slug}).\n` +
    `Reason: ${page.reason}\n`;
  if (imageRef) {
    prompt +=
      `Image reference: the source is a visual file saved as "${imageRef}". ` +
      `Include <img src="${imageRef}" alt="…"> where relevant in the page body.\n`;
  }
  prompt +=
    `\nExisting page content:\n${existingHtml || '(new page — no existing content)'}\n\n` +
    'Return the complete HTML for this page only. No commentary, no markdown.';
  return prompt;
}

function _buildPass2FullPrompt_(indexHtml, rawContent, page, existingHtml, imageRef) {
  // Self-contained version used when caching is unavailable.
  return (
    `Current wiki index:\n${indexHtml}\n\n---\n` +
    `New source document:\n${rawContent}\n\n---\n` +
    _buildPass2Prompt_(page, existingHtml, imageRef)
  );
}
