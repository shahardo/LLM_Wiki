// ---------------------------------------------------------------------------
// LLM.gs — LLM API calls, context caching, and multimodal support
// Supports two providers: 'gemini' (default) and 'groq'.
// Set MODEL_PROVIDER in Script Properties to switch; no code changes needed.
// ---------------------------------------------------------------------------

function _isGroq_() { return getModelProvider_() === 'groq'; }

// Strips markdown code fences that models sometimes emit despite being told not to.
function _stripModelJson_(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return m ? m[1].trim() : text.trim();
}

// Strips <think>...</think> reasoning blocks and ```html fences from HTML responses.
// Reasoning models (e.g. Qwen) emit a think block before the actual content.
function _stripModelHtml_(text) {
  let s = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = s.match(/```(?:html)?\s*([\s\S]*?)```/);
  if (m) s = m[1];
  return s.trim();
}

function _logSnippet_(label, text) {
  const lines = text.split('\n').slice(0, 10).join('\n');
  Logger.log(`${label}:\n${lines}`);
}

// Text-only generate call. Shorthand for callGeminiWithParts_ with a single text part.
function callGemini_(systemPrompt, userPrompt) {
  return callGeminiWithParts_(systemPrompt, [{ text: userPrompt }]);
}

// Generate call accepting an arbitrary parts array.
// userParts examples:
//   [{ text: "describe this" }]
//   [{ text: "describe this" }, { inlineData: { mimeType: "image/jpeg", data: "<base64>" } }]
function callGeminiWithParts_(systemPrompt, userParts) {
  const textParts = userParts.filter(function(p) { return p.text; });
  if (textParts.length > 0) _logSnippet_('LLM send', textParts.map(function(p) { return p.text; }).join('\n'));
  if (_isGroq_()) {
    const result = _fetchGroq_(systemPrompt, userParts);
    _logSnippet_('LLM recv', result);
    return result;
  }
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents         : [{ role: 'user', parts: userParts }],
    generationConfig : { temperature: 0.1, maxOutputTokens: 8192 },
  };
  const result = _fetchGemini_(body);
  _logSnippet_('LLM recv', result);
  return result;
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
// Always returns null for Groq (no caching API); caller falls back to direct calls.
function createContentCache_(schemaText, indexHtml, rawContent, imageBlobs) {
  if (_isGroq_()) return null;
  const apiKey = getGeminiApiKey_();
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
  _logSnippet_('LLM send (cached)', variableSuffix);
  const body = {
    cachedContent   : cacheName,
    contents        : [{ role: 'user', parts: [{ text: variableSuffix }] }],
    generationConfig: { temperature: 0.1, maxOutputTokens: 8192 },
  };
  const result = _fetchGemini_(body);
  _logSnippet_('LLM recv', result);
  return result;
}

// Delete a cached content object to avoid lingering costs after an ingest run.
function deleteContentCache_(cacheName) {
  if (_isGroq_()) return;
  const apiKey = getGeminiApiKey_();
  const url    = `https://generativelanguage.googleapis.com/v1beta/${cacheName}?key=${apiKey}`;
  UrlFetchApp.fetch(url, { method: 'DELETE', muteHttpExceptions: true });
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

// Calls the Groq OpenAI-compatible endpoint.
// Converts Gemini-style userParts (text / inlineData) to OpenAI message content.
function _fetchGroq_(systemPrompt, userParts) {
  const apiKey = getGroqApiKey_();

  // Build user content: array form (supports vision) when images are present,
  // plain string otherwise.
  const hasImages = userParts.some(function(p) { return !!p.inlineData; });
  let userContent;
  if (hasImages) {
    userContent = userParts.map(function(p) {
      if (p.inlineData) {
        return {
          type     : 'image_url',
          image_url: { url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}` },
        };
      }
      return { type: 'text', text: p.text || '' };
    });
  } else {
    userContent = userParts.map(function(p) { return p.text || ''; }).join('\n');
  }

  const body = {
    model      : GROQ_MODEL,
    messages   : [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userContent  },
    ],
    temperature: 0.1,
    max_tokens : 8192,
  };

  const response = UrlFetchApp.fetch(GROQ_GENERATE_URL, {
    method            : 'POST',
    contentType       : 'application/json',
    headers           : { Authorization: `Bearer ${apiKey}` },
    payload           : JSON.stringify(body),
    muteHttpExceptions: true,
  });

  const code = response.getResponseCode();
  const text = response.getContentText();
  if (code !== 200) throw new Error(`Groq API error ${code}: ${text}`);

  const result = JSON.parse(text);
  const choice = result.choices && result.choices[0];
  if (!choice || !choice.message) {
    throw new Error(`Groq returned no usable choice. Response: ${text}`);
  }
  return choice.message.content;
}

function _fetchGemini_(body) {
  const apiKey = getGeminiApiKey_();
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
