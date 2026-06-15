// ---------------------------------------------------------------------------
// GitHub.gs — push wiki output files to a GitHub repository via the REST API
// ---------------------------------------------------------------------------

function getGithubToken_() {
  const t = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!t) throw new Error('GITHUB_TOKEN not set in Script Properties.');
  return t;
}

function getGithubRepo_() {
  const r = PropertiesService.getScriptProperties().getProperty('GITHUB_REPO');
  if (!r) throw new Error('GITHUB_REPO not set in Script Properties (expected "owner/repo").');
  return r;
}

function getGithubBranch_() {
  return PropertiesService.getScriptProperties().getProperty('GITHUB_BRANCH') || 'main';
}

// Uploads or updates a single text file at repoPath (e.g. "knowledgebase/domain/wiki/page.html").
// Returns true on success, false on failure — errors are logged, never thrown.
function pushFileToGithub_(repoPath, content, commitMessage) {
  return _pushContentToGithub_(repoPath, Utilities.base64Encode(content, Utilities.Charset.UTF_8), commitMessage);
}

// Uploads or updates a single binary file (e.g. logo.png) at repoPath from a Blob.
// Returns true on success, false on failure — errors are logged, never thrown.
function pushBinaryFileToGithub_(repoPath, blob, commitMessage) {
  return _pushContentToGithub_(repoPath, Utilities.base64Encode(blob.getBytes()), commitMessage);
}

// Shared implementation: fetches the existing SHA first (required by GitHub API
// for updates), then PUTs the base64-encoded content.
function _pushContentToGithub_(repoPath, base64Content, commitMessage) {
  const token  = getGithubToken_();
  const repo   = getGithubRepo_();
  const branch = getGithubBranch_();
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${repoPath}`;
  const headers = {
    'Authorization':        `Bearer ${token}`,
    'Accept':               'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type':         'application/json',
  };

  let sha = null;
  try {
    const getResp = UrlFetchApp.fetch(`${apiUrl}?ref=${branch}`, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
    });
    if (getResp.getResponseCode() === 200) {
      sha = JSON.parse(getResp.getContentText()).sha;
    }
  } catch (e) {
    Logger.log(`_pushContentToGithub_: GET ${repoPath} failed: ${e.message}`);
  }

  const body = {
    message: commitMessage || `wiki: update ${repoPath}`,
    content: base64Content,
    branch:  branch,
  };
  if (sha) body.sha = sha;

  try {
    const putResp = UrlFetchApp.fetch(apiUrl, {
      method: 'put',
      headers: headers,
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    const code = putResp.getResponseCode();
    if (code === 200 || code === 201) {
      Logger.log(`_pushContentToGithub_: pushed ${repoPath} (HTTP ${code})`);
      return true;
    }
    Logger.log(`_pushContentToGithub_: failed ${repoPath} — HTTP ${code}: ${putResp.getContentText().slice(0, 300)}`);
    return false;
  } catch (e) {
    Logger.log(`_pushContentToGithub_: exception for ${repoPath}: ${e.message}`);
    return false;
  }
}

// Pushes all files touched by an ingest run to the GitHub repository.
// Silently skips when GITHUB_TOKEN is not configured.
// Uploads: each touched wiki page slug, wiki/index.html, and the domain log.html.
function pushIngestFilesToGithub_(domain, touchedSlugs, folders) {
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) return;

  const base      = `${domain}`;
  const commitMsg = `wiki [${domain}]: ingest — ${touchedSlugs.join(', ')}`;
  const pushed    = [];
  const failed    = [];

  function pushFromFolder_(folder, filename, repoPath) {
    const iter = folder.getFilesByName(filename);
    if (!iter.hasNext()) return;
    const content = readFile_(iter.next());
    (pushFileToGithub_(repoPath, content, commitMsg) ? pushed : failed).push(filename);
  }

  function pushBinaryFromFolder_(folder, filename, repoPath) {
    const iter = folder.getFilesByName(filename);
    if (!iter.hasNext()) return;
    const blob = iter.next().getBlob();
    (pushBinaryFileToGithub_(repoPath, blob, commitMsg) ? pushed : failed).push(filename);
  }

  touchedSlugs.forEach(function(filename) {
    pushFromFolder_(folders.wiki, filename, `${base}/wiki/${filename}`);
  });

  pushFromFolder_(folders.wiki,       'index.html', `${base}/wiki/index.html`);
  pushFromFolder_(folders.wiki,       'wiki.css',   `${base}/wiki/wiki.css`);
  pushBinaryFromFolder_(folders.wiki, 'logo.png',   `${base}/wiki/logo.png`);
  pushFromFolder_(folders.domain,     'log.html',   `${base}/log.html`);

  Logger.log(
    `pushIngestFilesToGithub_: pushed [${pushed.join(', ')}]` +
    (failed.length ? `, FAILED [${failed.join(', ')}]` : '')
  );
}
