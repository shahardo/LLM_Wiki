// ---------------------------------------------------------------------------
// Gemini.gs — Gemini REST API calls, context caching, and multimodal support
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
