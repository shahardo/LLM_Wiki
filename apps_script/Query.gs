// ---------------------------------------------------------------------------
// Query.gs — web endpoint that answers questions about the wiki
//
// Flow:
//   doGet/doPost -> _handleQueryRequest_ -> answerQuery_
//     Stage 0 (optional): _detectDomain_      — which domain does this belong to?
//     Stage 1:            _selectRelevantPages_ — which pages should we read?
//     Stage 2:            _composeAnswer_       — write a cited answer from those pages
//     _resolveCitations_  — turn cite:domain/slug into real URLs
//
// Catalogs are built from each domain's index.html (_parseIndexCatalog_),
// not by reading every wiki page — one Drive read per domain.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Catalog building
// ---------------------------------------------------------------------------

// Pure — testable without Drive. Parses <tr> rows produced by updateIndex_().
function _parseIndexCatalog_(domain, indexHtml) {
  const entries = [];
  const rowRe = /<tr>\s*<td class="icon-cell">[\s\S]*?<\/td>\s*<td><a href="([^"]+)\.html">([\s\S]*?)<\/a><\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>[\s\S]*?<\/td>\s*<\/tr>/g;
  let m;
  while ((m = rowRe.exec(indexHtml)) !== null) {
    entries.push({
      domain : domain,
      slug   : m[1],
      title  : _unesc_(m[2]),
      type   : _unesc_(m[3]),
      summary: _unesc_(m[4]),
    });
  }
  return entries;
}

// Drive-dependent wrapper. Returns [] if the domain has no index.html yet.
function _buildCatalogForDomain_(domain) {
  const wikiFolder = getDomainFolders_(domain).wiki;
  const iter = wikiFolder.getFilesByName('index.html');
  if (!iter.hasNext()) return [];
  return _parseIndexCatalog_(domain, readFile_(iter.next()));
}

// ---------------------------------------------------------------------------
// Stage 0 — domain detection (only when no domain was selected)
// ---------------------------------------------------------------------------

const QUERY_DOMAIN_SYSTEM_PROMPT_ =
  'You are a routing assistant for a multi-domain knowledge wiki. Given a user question and a list of ' +
  'available knowledge domains (each with the titles of the pages it contains), determine which single ' +
  'domain the question most likely relates to. Respond with JSON only.';

function _buildStage0Prompt_(question, domains, catalogsByDomain) {
  const domainSummaries = domains.map(function(d) {
    return { domain: d, pages: (catalogsByDomain[d] || []).map(function(c) { return c.title; }) };
  });
  return (
    `Available domains and the pages they contain:\n${JSON.stringify(domainSummaries)}\n\n---\n` +
    `User question: ${question}\n\n---\n` +
    `Which domain does this question most likely relate to? Return JSON only — no markdown fences, ` +
    `no commentary:\n{"domain": "..."}\n` +
    `If the question doesn't clearly fit a single domain (it spans multiple domains, or none), return ` +
    `{"domain": null} to search across all domains.`
  );
}

// Returns a domain name from `domains`, or null (search all domains).
// Skips the LLM call entirely when there's only one domain to choose from.
function _detectDomain_(question, domains, catalogsByDomain) {
  if (domains.length <= 1) return domains[0] || null;
  let raw;
  try {
    raw = callGemini_(QUERY_DOMAIN_SYSTEM_PROMPT_, _buildStage0Prompt_(question, domains, catalogsByDomain));
  } catch (e) {
    Logger.log('_detectDomain_: LLM call failed — ' + e.message);
    return null;
  }
  try {
    const parsed = JSON.parse(_stripModelJson_(raw));
    return (parsed.domain && domains.indexOf(parsed.domain) !== -1) ? parsed.domain : null;
  } catch (e) {
    Logger.log('_detectDomain_: failed to parse JSON — ' + e.message + '\nRaw: ' + raw);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Stage 1 — page selection
// ---------------------------------------------------------------------------

const QUERY_SELECT_SYSTEM_PROMPT_ =
  'You are a retrieval assistant for a knowledge wiki made up of multiple domains, ' +
  'each with its own set of pages. Given a user question and a JSON catalog of ' +
  'available pages (domain, slug, title, type, summary), select the pages most ' +
  'likely to contain information relevant to the question. Respond with JSON only.';

function _buildStage1Prompt_(catalog, question) {
  return (
    `Wiki catalog (JSON array of available pages):\n${JSON.stringify(catalog)}\n\n` +
    `---\n` +
    `User question: ${question}\n\n` +
    `---\n` +
    `Identify up to ${MAX_QUERY_PAGES} pages from the catalog above that are most likely ` +
    `to contain information needed to answer the question. Return JSON only — no ` +
    `markdown fences, no commentary:\n` +
    `{"pages": [{"domain": "...", "slug": "..."}]}\n` +
    `If no pages are relevant, return {"pages": []}.`
  );
}

// Returns [{domain, slug}], capped at MAX_QUERY_PAGES, validated against the catalog.
function _selectRelevantPages_(catalog, question) {
  let raw;
  try {
    raw = callGemini_(QUERY_SELECT_SYSTEM_PROMPT_, _buildStage1Prompt_(catalog, question));
  } catch (e) {
    Logger.log('_selectRelevantPages_: LLM call failed — ' + e.message);
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(_stripModelJson_(raw));
  } catch (e) {
    Logger.log('_selectRelevantPages_: failed to parse JSON — ' + e.message + '\nRaw: ' + raw);
    return [];
  }
  const pages = Array.isArray(parsed.pages) ? parsed.pages : [];
  return pages
    .filter(function(p) {
      return p && typeof p.domain === 'string' && typeof p.slug === 'string' &&
        catalog.some(function(c) { return c.domain === p.domain && c.slug === p.slug; });
    })
    .slice(0, MAX_QUERY_PAGES);
}

// ---------------------------------------------------------------------------
// Stage 2 — answer composition
// ---------------------------------------------------------------------------

const QUERY_ANSWER_SYSTEM_PROMPT_ =
  'You are a research assistant answering questions using only the contents of the ' +
  'provided wiki pages. Be accurate, concise, and cite your sources using the ' +
  'requested link format.';

function _buildStage2Prompt_(question, pages) {
  const pageBlocks = pages.map(function(p) {
    return `<!-- PAGE: ${p.domain}/${p.slug} -->\n${p.html}`;
  }).join('\n\n');

  return (
    `User question: ${question}\n\n---\n` +
    `Below are the full wiki pages most relevant to this question. Each page is ` +
    `preceded by a marker comment identifying its domain and slug.\n\n${pageBlocks}\n\n---\n` +
    `Compose a clear, well-organized answer to the user's question using ONLY information ` +
    `found in the pages above. Do not invent facts not present in the pages.\n\n` +
    `Output minimal HTML using only these elements: <p>, <ul>, <ol>, <li>, <strong>, <em>, ` +
    `<a>, <blockquote>. Do not include <html>, <head>, <body>, or any document structure — ` +
    `output only the answer body fragment.\n\n` +
    `When a statement in your answer is drawn from one of the pages above, wrap a relevant ` +
    `phrase in a citation link using exactly this form: <a href="cite:DOMAIN/SLUG">relevant ` +
    `phrase</a>, where DOMAIN/SLUG matches one of the "PAGE:" markers above verbatim (e.g. ` +
    `cite:energy_policy/solar-pv). Do not invent other href values.\n\n` +
    `If the pages above do not contain enough information to answer the question, say so ` +
    `plainly in a single <p> and do not fabricate an answer.\n\n` +
    `Return HTML only — no markdown fences, no commentary.`
  );
}

function _composeAnswer_(question, pages) {
  return callGemini_(QUERY_ANSWER_SYSTEM_PROMPT_, _buildStage2Prompt_(question, pages));
}

// ---------------------------------------------------------------------------
// Citation placeholder resolution
// ---------------------------------------------------------------------------

// Pure — testable without Drive. urlMap is "domain/slug" -> url.
function _resolveCitations_(answerHtml, urlMap) {
  return answerHtml.replace(/<a\s+href="cite:([^"/]+)\/([^"]+)">/g, function(match, domain, slug) {
    const url = urlMap[domain + '/' + slug];
    return url ? `<a href="${_esc_(url)}" target="_blank" rel="noopener">` : match;
  });
}

// GitHub blob URL if GITHUB_REPO is configured, else fall back to the Drive file URL.
function _sourceUrl_(domain, slug) {
  const repo = PropertiesService.getScriptProperties().getProperty('GITHUB_REPO');
  if (repo) {
    return `https://github.com/${repo}/blob/${getGithubBranch_()}/knowledgebase/${domain}/wiki/${slug}.html`;
  }
  const wikiFolder = getDomainFolders_(domain).wiki;
  const iter = wikiFolder.getFilesByName(slug + '.html');
  return iter.hasNext() ? iter.next().getUrl() : '';
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

// domainFilter: domain chosen by the caller, or null/empty to let the LLM decide (Stage 0).
function answerQuery_(question, domainFilter) {
  const allDomains = getDomains_();
  let domains = domainFilter ? [domainFilter] : allDomains;

  let catalogsByDomain = {};
  domains.forEach(function(d) { catalogsByDomain[d] = _buildCatalogForDomain_(d); });

  let resolvedDomain = domainFilter || null;
  if (!domainFilter) {
    const detected = _detectDomain_(question, allDomains, catalogsByDomain);
    if (detected) {
      resolvedDomain = detected;
      catalogsByDomain = { [detected]: catalogsByDomain[detected] };
    }
    // else: keep the cross-domain catalogsByDomain already built for Stage 0
  }

  const catalog = [].concat.apply([], Object.keys(catalogsByDomain).map(function(d) {
    return catalogsByDomain[d];
  }));

  if (catalog.length === 0) {
    return _emptyResult_(question, resolvedDomain, 'No wiki pages are available to search.');
  }

  const selected = _selectRelevantPages_(catalog, question);
  if (selected.length === 0) {
    return _emptyResult_(question, resolvedDomain, 'No relevant information was found in the wiki for this question.');
  }

  const pages = selected.map(function(sel) {
    const html  = readPage_(getDomainFolders_(sel.domain).wiki, sel.slug);
    const entry = catalog.find(function(c) { return c.domain === sel.domain && c.slug === sel.slug; });
    return { domain: sel.domain, slug: sel.slug, title: entry ? entry.title : sel.slug, html: html };
  }).filter(function(p) { return p.html; });

  if (pages.length === 0) {
    return _emptyResult_(question, resolvedDomain, 'No relevant information was found in the wiki for this question.');
  }

  const answerHtml = _stripModelHtml_(_composeAnswer_(question, pages));

  const urlMap = {};
  pages.forEach(function(p) { urlMap[p.domain + '/' + p.slug] = _sourceUrl_(p.domain, p.slug); });
  const resolvedHtml = _resolveCitations_(answerHtml, urlMap);

  // Sources = pages actually cited; fall back to all selected pages if the model cited none.
  const cited = {};
  const citeRe = /href="cite:([^"/]+)\/([^"]+)"/g;
  let m;
  while ((m = citeRe.exec(answerHtml)) !== null) cited[m[1] + '/' + m[2]] = true;
  let sourcePages = pages.filter(function(p) { return cited[p.domain + '/' + p.slug]; });
  if (sourcePages.length === 0) sourcePages = pages;

  const sources = sourcePages.map(function(p) {
    return { domain: p.domain, slug: p.slug, title: p.title, url: urlMap[p.domain + '/' + p.slug] };
  });

  const result = { answer: resolvedHtml, sources: sources, domain: resolvedDomain };
  try { appendQueryLog_(question, resolvedDomain, sources, resolvedHtml); }
  catch (e) { Logger.log('appendQueryLog_ failed: ' + e.message); }
  return result;
}

function _emptyResult_(question, domain, message) {
  const result = { answer: `<p>${_esc_(message)}</p>`, sources: [], domain: domain };
  try { appendQueryLog_(question, domain, [], result.answer); }
  catch (e) { Logger.log('appendQueryLog_ failed: ' + e.message); }
  return result;
}

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

function doGet(e) {
  const params = (e && e.parameter) || {};
  if (!params.q && !params.question) return HtmlService.createHtmlOutput(_buildQueryFormHtml_());
  return _handleQueryRequest_(params);
}

function doPost(e) {
  const params = (e && e.parameter) || {};
  if (e && e.postData && e.postData.type === 'application/json' && e.postData.contents) {
    try { Object.assign(params, JSON.parse(e.postData.contents)); }
    catch (err) { return _jsonResponse_({ error: 'Invalid JSON request body.' }); }
  }
  return _handleQueryRequest_(params);
}

function _handleQueryRequest_(params) {
  try {
    const requiredKey = getQueryApiKey_();
    if (requiredKey && params.key !== requiredKey) {
      return _jsonResponse_({ error: 'Unauthorized — missing or invalid key.' });
    }

    const question = String(params.q || params.question || '').trim();
    if (!question) return _jsonResponse_({ error: 'Missing required parameter: q (the question).' });

    const domainFilter = params.domain || null;
    if (domainFilter && getDomains_().indexOf(domainFilter) === -1) {
      return _jsonResponse_({ error: `Unknown domain: ${domainFilter}` });
    }

    return _jsonResponse_(answerQuery_(question, domainFilter));
  } catch (err) {
    Logger.log(`_handleQueryRequest_ failed: ${err.message}\n${err.stack}`);
    return _jsonResponse_({ error: 'Internal error: ' + err.message });
  }
}

function _jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Read-only icon lookup for the form — unlike getDomainEmoji_() (Config.gs)
// this never calls the LLM or writes domain-icon.txt, so rendering the form
// has no side effects. Falls back to a generic folder icon.
function _domainIconForForm_(domainFolder) {
  const iter = domainFolder.getFilesByName('domain-icon.txt');
  return iter.hasNext() ? iter.next().getBlob().getDataAsString('UTF-8').trim() : '📁';
}

// Minimal no-script HTML form: one radio button per knowledge domain (from
// getDomains_()), plus a default "Let AI decide" option that leaves `domain`
// empty (triggers Stage 0).
function _buildQueryFormHtml_() {
  const kb = DriveApp.getFolderById(getKnowledgebaseFolderId_());
  const domainButtons = getDomains_().map(function(d) {
    const label = d.replace(/_/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });
    const icon  = _domainIconForForm_(getSubfolder_(kb, d));
    return `<label style="display:inline-block;margin:4px 8px">` +
           `<input type="radio" name="domain" value="${_esc_(d)}"> ${icon} ${_esc_(label)}</label>`;
  }).join('');
  const formAction = ScriptApp.getService().getUrl();

  return `<!DOCTYPE html>
<html><body style="font-family:sans-serif;max-width:480px;margin:40px auto">
<h2>Wiki Query</h2>
<form method="get" target="_top" action="${_esc_(formAction)}">
  <p><input name="q" placeholder="Ask a question" style="width:100%" required></p>
  <fieldset>
    <legend>Domain</legend>
    <label style="display:inline-block;margin:4px 8px">
      <input type="radio" name="domain" value="" checked> 🤖 Let AI decide
    </label>
    ${domainButtons}
  </fieldset>
  <button type="submit">Ask</button>
</form>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Manual debug helper
// ---------------------------------------------------------------------------

// npx clasp run debugAnswerQuery_ --params '["What is...", "energy_policy"]'
// Pass null/omit the second argument to exercise Stage 0 (domain auto-detect).
function debugAnswerQuery_(question, domain) {
  const result = answerQuery_(question, domain || null);
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}
