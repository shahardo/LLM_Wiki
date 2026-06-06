// ---------------------------------------------------------------------------
// DriveUtils.gs — Google Drive helpers
// ---------------------------------------------------------------------------

// Returns an existing subfolder by name, or creates it.
function getSubfolder_(parentFolder, name) {
  const iter = parentFolder.getFoldersByName(name);
  return iter.hasNext() ? iter.next() : parentFolder.createFolder(name);
}

// Returns { domain, raw, archive, wiki } folder objects for a knowledge domain.
function getDomainFolders_(domain) {
  const kb     = DriveApp.getFolderById(getKnowledgebaseFolderId_());
  const domDir = getSubfolder_(kb, domain);
  return {
    domain : domDir,
    raw    : getSubfolder_(domDir, 'raw'),
    archive: getSubfolder_(domDir, 'archive'),
    wiki   : getSubfolder_(domDir, 'wiki'),
  };
}

// Returns (or creates) the images/ subfolder inside a wiki folder.
function getImagesFolder_(wikiFolder) {
  return getSubfolder_(wikiFolder, 'images');
}

// Returns all DriveApp.File objects in a folder.
function listFiles_(folder) {
  const files = [];
  const iter  = folder.getFiles();
  while (iter.hasNext()) files.push(iter.next());
  return files;
}

// Reads a DriveApp.File as a UTF-8 string.
function readFile_(file) {
  return file.getBlob().getDataAsString('UTF-8');
}

// Writes (or overwrites) a named file in a folder. Returns the File.
function writeFile_(folder, filename, content, mimeType) {
  mimeType = mimeType || 'text/plain';
  const iter = folder.getFilesByName(filename);
  if (iter.hasNext()) {
    const file = iter.next();
    file.setContent(content);
    return file;
  }
  return folder.createFile(filename, content, mimeType);
}

// Returns an existing file (by name) or creates it with defaultContent.
function getOrCreateFile_(folder, filename, defaultContent, mimeType) {
  mimeType = mimeType || 'text/plain';
  const iter = folder.getFilesByName(filename);
  if (iter.hasNext()) return iter.next();
  return folder.createFile(filename, defaultContent, mimeType);
}

// Moves a file to destFolder.
function moveFile_(file, destFolder) {
  file.moveTo(destFolder);
}

// Copies a file into destFolder, optionally renaming it. Returns the copy.
function copyFileToFolder_(file, destFolder, newName) {
  return file.makeCopy(newName || file.getName(), destFolder);
}

// Walks a Google Doc body and saves every InlineImage to destFolder.
// Returns [{filename: "images/<name>", blob}] for each image found.
// baseName is used as the filename prefix (e.g. "my-report" → "my-report-img-1.png").
function extractImagesFromDoc_(docId, destFolder, baseName) {
  const results = [];

  function walk(element) {
    if (element.getType() === DocumentApp.ElementType.INLINE_IMAGE) {
      const blob     = element.asInlineImage().getBlob();
      const ext      = blob.getContentType() === 'image/jpeg' ? 'jpg' : 'png';
      const name     = baseName + '-img-' + (results.length + 1) + '.' + ext;
      blob.setName(name);
      destFolder.createFile(blob);
      results.push({ filename: 'images/' + name, blob: blob });
    } else if (element.getNumChildren) {
      for (let i = 0; i < element.getNumChildren(); i++) {
        walk(element.getChild(i));
      }
    }
  }

  try {
    walk(DocumentApp.openById(docId).getBody());
  } catch (e) {
    Logger.log('extractImagesFromDoc_ failed: ' + e.message);
  }
  return results;
}

// Strips the file extension and converts to a safe hyphenated lowercase slug.
function _safeBaseName_(filename) {
  return filename
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ---------------------------------------------------------------------------
// Document text and image extraction
// ---------------------------------------------------------------------------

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
