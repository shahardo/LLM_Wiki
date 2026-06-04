// ---------------------------------------------------------------------------
// Config.gs — constants and Script Property accessors
// ---------------------------------------------------------------------------

const GEMINI_MODEL        = 'gemini-2.0-flash-001';
const GEMINI_GENERATE_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
const GEMINI_CACHE_URL    = 'https://generativelanguage.googleapis.com/v1beta/cachedContents';
const CACHE_TTL           = '3600s';

const INGEST_TRIGGER_MINUTES = 5;
const LINT_TRIGGER_HOUR      = 2; // 2 AM in the script's time zone

const DOMAINS = ['energy_policy', 'nuclear_energy', 'renewable_energy'];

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

function getApiKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('GEMINI_API_KEY not set in Script Properties.');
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

function getSchemaText_() {
  return DriveApp.getFileById(getSchemaFileId_()).getBlob().getDataAsString('UTF-8');
}
