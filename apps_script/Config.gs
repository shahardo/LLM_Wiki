// ---------------------------------------------------------------------------
// Config.gs — constants and Script Property accessors
// ---------------------------------------------------------------------------

const GEMINI_MODEL        = 'gemini-2.0-flash-001';
const GEMINI_GENERATE_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const GEMINI_CACHE_URL    = 'https://generativelanguage.googleapis.com/v1beta/cachedContents';
const CACHE_TTL           = '3600s';

const GROQ_MODEL        = 'meta-llama/llama-4-scout-17b-16e-instruct'; //'openai/gpt-oss-120b';
const GROQ_GENERATE_URL = 'https://api.groq.com/openai/v1/chat/completions';

const INGEST_TRIGGER_MINUTES = 5;
const LINT_TRIGGER_HOUR      = 2; // 2 AM in the script's time zone

// Returns the list of domain names by reading subfolders of the knowledgebase root.
// No hardcoded list — add a folder in Drive and it's automatically picked up.
function getDomains_() {
  const root = DriveApp.getFolderById(getKnowledgebaseFolderId_());
  const iter = root.getFolders();
  const domains = [];
  while (iter.hasNext()) domains.push(iter.next().getName());
  return domains;
}

// MIME types processed as visual/image content.
// Files with these types are sent to Gemini as inline image data (multimodal)
// and copied to wiki/images/ so wiki pages can reference them with <img>.
const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

// PDFs are handled separately: text is extracted via Drive API OCR and the
// binary is sent inline so Gemini can also see figures and layout.
const PDF_MIME_TYPE = 'application/pdf';

// Word documents — text extracted via Drive API conversion to Google Docs.
const WORD_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/msword',                                                        // .doc
]);

// Google Docs native format — text extracted directly via DocumentApp.
const GOOGLE_DOC_MIME_TYPE = 'application/vnd.google-apps.document';

// ---------------------------------------------------------------------------
// Script Property accessors — all secrets and IDs live in Script Properties,
// never hardcoded here.
// ---------------------------------------------------------------------------

// Returns 'gemini' (default) or 'groq'. Set MODEL_PROVIDER in Script Properties to switch.
function getModelProvider_() {
  return PropertiesService.getScriptProperties().getProperty('MODEL_PROVIDER') || 'gemini';
}

function getGeminiApiKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('GEMINI_API_KEY not set in Script Properties.');
  return key;
}

function getGroqApiKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('GROQ_API_KEY');
  if (!key) throw new Error('GROQ_API_KEY not set in Script Properties.');
  return key;
}

function getKnowledgebaseFolderId_() {
  const id = PropertiesService.getScriptProperties().getProperty('KNOWLEDGEBASE_FOLDER_ID');
  if (!id) throw new Error('KNOWLEDGEBASE_FOLDER_ID not set in Script Properties.');
  return id;
}

function getSchemaFileId_() {
  const id = PropertiesService.getScriptProperties().getProperty('SCHEMA_FILE_ID');
  if (!id) throw new Error('SCHEMA_FILE_ID not set in Script Properties.');
  return id;
}

// Returns the target output language for wiki pages.
// Set WIKI_LANGUAGE in Script Properties (e.g. "Hebrew", "French").
// Defaults to "English" when not set.
function getWikiLanguage_() {
  return PropertiesService.getScriptProperties().getProperty('WIKI_LANGUAGE') || 'English';
}

const RTL_LANGUAGES_ = new Set([
  'arabic', 'hebrew', 'persian', 'farsi', 'urdu',
  'yiddish', 'pashto', 'sindhi', 'kurdish', 'uyghur',
]);

function isRtlLanguage_() {
  return RTL_LANGUAGES_.has(getWikiLanguage_().toLowerCase());
}

function getSchemaText_() {
  const schema = DriveApp.getFileById(getSchemaFileId_()).getBlob().getDataAsString('UTF-8');
  const lang   = getWikiLanguage_();
  if (lang.toLowerCase() === 'english') return schema;
  return (
    schema +
    `\n\n---\n\n## Output Language\n\n` +
    `All wiki page content MUST be written in **${lang}**. ` +
    `This applies to all headings, body text, summaries, captions, and any other human-readable text — ` +
    `regardless of the source document's language.\n` +
    `- Slug names remain lowercase ASCII with hyphens only — do not translate slugs\n` +
    `- HTML attribute names, tag names, and meta tag values remain in English\n` +
    `- Set the \`<html lang="...">\` attribute to the appropriate BCP 47 tag for ${lang} ` +
    `(e.g. "he" for Hebrew, "fr" for French)\n` +
    `for right to left languages, ensure proper RTL formatting and directionality in the output\n`
  );
}
