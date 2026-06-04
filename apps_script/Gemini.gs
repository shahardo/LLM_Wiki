// ---------------------------------------------------------------------------
// Gemini.gs — Gemini REST API calls with context caching and multimodal support
// ---------------------------------------------------------------------------

// Text-only generate call. Shorthand for callGeminiWithParts_ with a single text part.
function callGemini_(systemPrompt, userPrompt) {
  return callGeminiWithParts_(systemPrompt, [{ text: userPrompt }]);
}

// Generate call accepting an arbitrary parts array.
// userParts examples:
//   [{ text: "describe this" }]
//   [{ text: "describe this" }, { inlineData: { mimeType: "image/jpeg", data: "<base64>" } }]
function callGeminiWithParts_(systemPrompt, userParts) {
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents         : [{ role: 'user', parts: userParts }],
    generationConfig : { temperature: 0.1, maxOutputTokens: 8192 },
  };
  return _fetchGenerate_(body);
}

// ---------------------------------------------------------------------------
// Context caching — shared prefix computed once, reused across all per-page
// Pass 2 calls in the same ingest run. Falls back gracefully if cache
// creation fails (e.g. content below the model's minimum token threshold).
// ---------------------------------------------------------------------------

// Creates a cached content object from the shared ingest prefix.
// imageBlobs is an optional array of blobs; each is embedded as inlineData so
// Gemini sees them in both Pass 1 and every Pass 2 call without re-sending bytes.
// Returns the cache name ("cachedContents/…") or null on failure.
function createContentCache_(schemaText, indexHtml, rawContent, imageBlobs) {
  const apiKey = getApiKey_();
  const url    = `${GEMINI_CACHE_URL}?key=${apiKey}`;

  const userParts = [{
    text: `Current wiki index:\n${indexHtml}\n\n---\nNew source document:\n${rawContent}`,
  }];

  (imageBlobs || []).forEach(function(blob) {
    userParts.push({
      inlineData: {
        mimeType: blob.getContentType(),
        data    : Utilities.base64Encode(blob.getBytes()),
      },
    });
  });

  const body = {
    model            : `models/${GEMINI_MODEL}`,
    systemInstruction: { parts: [{ text: schemaText }] },
    contents         : [{ role: 'user', parts: userParts }],
    ttl              : CACHE_TTL,
  };

  const response = UrlFetchApp.fetch(url, {
    method            : 'POST',
    contentType       : 'application/json',
    payload           : JSON.stringify(body),
    muteHttpExceptions: true,
  });

  if (response.getResponseCode() !== 200) {
    Logger.log(`Cache creation failed (${response.getResponseCode()}): ${response.getContentText()}`);
    return null;
  }

  return JSON.parse(response.getContentText()).name || null;
}

// Generate using a previously created cache plus a per-call variable suffix (text only).
function callGeminiCached_(cacheName, variableSuffix) {
  const body = {
    cachedContent   : cacheName,
    contents        : [{ role: 'user', parts: [{ text: variableSuffix }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 8192 },
  };
  return _fetchGenerate_(body);
}

// Extracts text (and optionally embedded images) from a PDF via Drive API OCR.
// Pass 1: convert without a language hint; images are always extracted here.
// Pass 2: if non-English is detected, redo OCR with a language hint for better
//         accuracy — images from pass 1 are reused (OCR language doesn't affect them).
// imagesFolder and baseName are optional; omit to skip image extraction.
// Returns {text, imageResults} where imageResults = [{filename, blob}].
function extractPdfText_(pdfBlob, filename, imagesFolder, baseName) {
  const title = filename || 'temp-pdf';

  function _convert(ocrLanguage, extractImages) {
    const opts = { convert: true, ocr: true };
    if (ocrLanguage) opts.ocrLanguage = ocrLanguage;
    const f = Drive.Files.insert(
      { title: title, mimeType: MimeType.GOOGLE_DOCS },
      pdfBlob,
      opts
    );
    try {
      const text         = DocumentApp.openById(f.id).getBody().getText();
      const imageResults = (extractImages && imagesFolder)
        ? extractImagesFromDoc_(f.id, imagesFolder, baseName)
        : [];
      return { text, imageResults };
    } finally {
      try { Drive.Files.remove(f.id); } catch (_) {}
    }
  }

  try {
    const first = _convert(null, true);
    const lang  = _detectOcrLang_(first.text);
    if (lang === 'en') return first;

    // Non-English detected — redo with language hint for higher OCR accuracy.
    // Reuse images already extracted from the first pass.
    Logger.log(`PDF OCR: detected "${lang}", rerunning with language hint.`);
    const second = _convert(lang, false);
    return { text: second.text, imageResults: first.imageResults };
  } catch (e) {
    Logger.log(`PDF text extraction failed: ${e.message}`);
    return { text: '[PDF text extraction failed — visual content still attached inline.]', imageResults: [] };
  }
}

// Detects the dominant language of a text sample and returns a BCP-47 code
// suitable for the Drive API ocrLanguage parameter. Defaults to 'en'.
function _detectOcrLang_(text) {
  if (!text || text.trim().length < 20) return 'en';
  try {
    return LanguageApp.detect(text.substring(0, 500)) || 'en';
  } catch (e) {
    return 'en';
  }
}

// Extracts text (and optionally embedded images) from a Word (.doc/.docx) or
// Google Doc file. Google Docs are read directly; Word files are converted to a
// temp Google Doc first, then the temp copy is deleted.
// imagesFolder and baseName are optional; omit to skip image extraction.
// Returns {text, imageResults} where imageResults = [{filename, blob}].
function extractDocText_(file, imagesFolder, baseName) {
  if (file.getMimeType() === GOOGLE_DOC_MIME_TYPE) {
    try {
      const docId        = file.getId();
      const text         = DocumentApp.openById(docId).getBody().getText();
      const imageResults = imagesFolder ? extractImagesFromDoc_(docId, imagesFolder, baseName) : [];
      return { text, imageResults };
    } catch (e) {
      Logger.log(`Google Doc text extraction failed: ${e.message}`);
      return { text: '[Google Doc text extraction failed.]', imageResults: [] };
    }
  }

  let convertedId = null;
  try {
    const converted = Drive.Files.insert(
      { title: file.getName(), mimeType: MimeType.GOOGLE_DOCS },
      file.getBlob(),
      { convert: true }
    );
    convertedId = converted.id;
    const text         = DocumentApp.openById(convertedId).getBody().getText();
    const imageResults = imagesFolder ? extractImagesFromDoc_(convertedId, imagesFolder, baseName) : [];
    return { text, imageResults };
  } catch (e) {
    Logger.log(`Word doc text extraction failed: ${e.message}`);
    return { text: '[Word document text extraction failed.]', imageResults: [] };
  } finally {
    if (convertedId) {
      try { Drive.Files.remove(convertedId); } catch (_) {}
    }
  }
}

// Delete a cached content object to avoid lingering costs after an ingest run.
function deleteContentCache_(cacheName) {
  const apiKey = getApiKey_();
  const url    = `https://generativelanguage.googleapis.com/v1beta/${cacheName}?key=${apiKey}`;
  UrlFetchApp.fetch(url, { method: 'DELETE', muteHttpExceptions: true });
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function _fetchGenerate_(body) {
  const apiKey = getApiKey_();
  const url    = `${GEMINI_GENERATE_URL}?key=${apiKey}`;

  const response = UrlFetchApp.fetch(url, {
    method            : 'POST',
    contentType       : 'application/json',
    payload           : JSON.stringify(body),
    muteHttpExceptions: true,
  });

  const code = response.getResponseCode();
  const text = response.getContentText();
  if (code !== 200) throw new Error(`Gemini API error ${code}: ${text}`);

  const result = JSON.parse(text);
  const candidate = result.candidates && result.candidates[0];
  if (!candidate || !candidate.content) {
    throw new Error(`Gemini returned no usable candidate. Response: ${text}`);
  }
  return candidate.content.parts[0].text;
}
