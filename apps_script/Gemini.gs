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
// imageBlob is optional; when provided it is embedded as inlineData so Gemini
// sees the image in both Pass 1 and every Pass 2 call without re-sending bytes.
// Returns the cache name ("cachedContents/…") or null on failure.
function createContentCache_(schemaText, indexHtml, rawContent, imageBlob) {
  const apiKey = getApiKey_();
  const url    = `${GEMINI_CACHE_URL}?key=${apiKey}`;

  const userParts = [{
    text: `Current wiki index:\n${indexHtml}\n\n---\nNew source document:\n${rawContent}`,
  }];

  if (imageBlob) {
    userParts.push({
      inlineData: {
        mimeType: imageBlob.getContentType(),
        data    : Utilities.base64Encode(imageBlob.getBytes()),
      },
    });
  }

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

// Extracts text from a PDF using Drive API OCR (no Gemini tokens consumed).
// Temporarily converts the PDF to a Google Doc, reads the body text, then
// deletes the temp doc. Returns extracted text, or a fallback note on failure.
function extractPdfText_(pdfBlob, filename) {
  let convertedId = null;
  try {
    const converted = Drive.Files.insert(
      { title: filename || 'temp-pdf', mimeType: MimeType.GOOGLE_DOCS },
      pdfBlob,
      { convert: true }
    );
    convertedId = converted.id;
    return DocumentApp.openById(convertedId).getBody().getText();
  } catch (e) {
    Logger.log(`PDF text extraction failed: ${e.message}`);
    return '[PDF text extraction failed — visual content still attached inline.]';
  } finally {
    if (convertedId) {
      try { Drive.Files.remove(convertedId); } catch (_) {}
    }
  }
}

// Extracts text from a Word (.doc/.docx) or Google Doc file.
// Google Docs are read directly via DocumentApp; Word files are first converted
// to Google Docs via Drive API, read, then the temp copy deleted.
function extractDocText_(file) {
  if (file.getMimeType() === GOOGLE_DOC_MIME_TYPE) {
    try {
      return DocumentApp.openById(file.getId()).getBody().getText();
    } catch (e) {
      Logger.log(`Google Doc text extraction failed: ${e.message}`);
      return '[Google Doc text extraction failed.]';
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
    return DocumentApp.openById(convertedId).getBody().getText();
  } catch (e) {
    Logger.log(`Word doc text extraction failed: ${e.message}`);
    return '[Word document text extraction failed.]';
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
