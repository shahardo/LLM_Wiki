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
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
