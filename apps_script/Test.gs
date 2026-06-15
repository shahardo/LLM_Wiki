// ---------------------------------------------------------------------------
// Test.gs — unit tests + integration tests + debug helpers
//
// UNIT TESTS:        select runAllTests → Run (fast, free, no Drive/LLM calls)
// DRIVE TESTS:       select runDriveTests → Run (needs Drive, no LLM; ~5 seconds)
//                    Exercises updateIndex_, appendLog_, ensureWikiCss_,
//                    ensureWikiLogo_ directly.
// INTEGRATION TESTS: select runIntegrationTests → Run
//                    Creates a _test_ domain, ingests sample files, verifies
//                    wiki output, then deletes everything. Uses LLM API.
// PARSE DEBUG:       debugParseDoc(fileId) / debugParsePdf(fileId)
// INGEST DEBUG:      debugIngestFile(fileId)
//
// Optional Script Property for PDF integration test:
//   TEST_PDF_FILE_ID — Drive file ID of any PDF to use as a test source
// ---------------------------------------------------------------------------

const _TEST_DOMAIN_ = '_test_';

// ---------------------------------------------------------------------------
// Test runner — unit tests only (fast, no side effects)
// ---------------------------------------------------------------------------

function runAllTests() {
  const tests = [
    _testSafeBaseName_,
    _testEsc_,
    _testUnesc_,
    _testExtractMeta_,
    _testExtractTitle_,
    _testExtractSummary_,
    _testBuildStubPage_,
    _testBuildPass1Prompt_,
    _testBuildPass2Prompt_,
    _testParseIndexCatalog_,
    _testBuildStage0Prompt_,
    _testBuildStage1Prompt_,
    _testBuildStage2Prompt_,
    _testResolveCitations_,
  ];

  let passed = 0;
  let failed = 0;

  tests.forEach(function(fn) {
    try {
      fn();
      Logger.log('PASS  ' + fn.name);
      passed++;
    } catch (e) {
      Logger.log('FAIL  ' + fn.name + ' — ' + e.message);
      failed++;
    }
  });

  Logger.log('');
  Logger.log(passed + ' passed, ' + failed + ' failed.');
  if (failed > 0) throw new Error(failed + ' test(s) failed — see log above.');
}

function assert_(condition, label) {
  if (!condition) throw new Error(label);
}

function assertEqual_(a, b, label) {
  if (a !== b) throw new Error((label || 'assertEqual') + ' — expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

function assertContains_(str, substring, label) {
  if (!String(str).includes(substring)) {
    throw new Error((label || 'assertContains') + ' — string does not contain ' + JSON.stringify(substring));
  }
}

// ---------------------------------------------------------------------------
// Unit tests — pure functions, no GAS services needed
// ---------------------------------------------------------------------------

function _testSafeBaseName_() {
  assertEqual_(_safeBaseName_('My Report.pdf'),    'my-report',       'strips extension, lowercases');
  assertEqual_(_safeBaseName_('hello world.docx'), 'hello-world',     'spaces become hyphens');
  assertEqual_(_safeBaseName_('--foo--bar--.txt'), 'foo--bar',        'leading/trailing hyphens stripped');
  assertEqual_(_safeBaseName_('A+B=C!.txt'),       'a-b-c',           'special chars become hyphens');
  assertEqual_(_safeBaseName_('noext'),             'noext',           'no extension');
}


function _testEsc_() {
  assertEqual_(_esc_('hello'),          'hello',              'safe string unchanged');
  assertEqual_(_esc_('<b>'),            '&lt;b&gt;',          'angle brackets escaped');
  assertEqual_(_esc_('a & b'),         'a &amp; b',          'ampersand escaped');
  assertEqual_(_esc_('"quoted"'),       '&quot;quoted&quot;', 'double quotes escaped');
  assertEqual_(_esc_(42),              '42',                  'number coerced to string');
}

function _testExtractMeta_() {
  const html = '<head><meta name="type" content="article"><meta name="updated" content="2024-01-01"></head>';
  assertEqual_(_extractMeta_(html, 'type'),    'article',    'extracts type');
  assertEqual_(_extractMeta_(html, 'updated'), '2024-01-01', 'extracts updated');
  assertEqual_(_extractMeta_(html, 'sources'), '',           'missing tag → empty string');

  // LLMs sometimes write content= before name= — must still extract correctly.
  const reordered = '<meta content="🔬" name="icon">';
  assertEqual_(_extractMeta_(reordered, 'icon'), '🔬', 'extracts content when content= precedes name=');
}

function _testExtractTitle_() {
  assertEqual_(_extractTitle_('<title>Energy Policy</title>'),         'Energy Policy', 'basic title');
  assertEqual_(_extractTitle_('<title>Stub Page (Stub)</title>'),      'Stub Page',     'strips (Stub) suffix');
  assertEqual_(_extractTitle_('<title>  Spaced  (Stub)  </title>'),   'Spaced',        'trims whitespace');
  assertEqual_(_extractTitle_('<html><body>no title</body></html>'),   '',              'no title → empty string');
}

function _testExtractSummary_() {
  assertEqual_(_extractSummary_('<p>Hello world.</p>'), 'Hello world.', 'basic paragraph');
  assertEqual_(_extractSummary_('<p><strong>Bold</strong> text.</p>'), 'Bold text.', 'strips inner tags');
  assertEqual_(_extractSummary_('<body>no p tag</body>'), '', 'no <p> → empty string');

  const longText = 'x'.repeat(250);
  const result   = _extractSummary_('<p>' + longText + '</p>');
  assertEqual_(result.length, 200, 'truncated to 200 chars');
  assert_(result.endsWith('…'), 'truncated string ends with ellipsis');
}

function _testBuildStubPage_() {
  const html = _buildStubPage_('Solar Energy', 'renewables.html');
  assertContains_(html, 'name="type" content="stub"',    'has type=stub meta');
  assertContains_(html, 'name="updated"',                'has updated meta');
  assertContains_(html, 'Solar Energy',                  'title in output');
  assertContains_(html, 'href="renewables.html"',        'linked-from link present');

  const noLink = _buildStubPage_('Orphan', '');
  assert_(!noLink.includes('Referenced from'), 'no linked-from when empty');
}

function _testBuildPass1Prompt_() {
  const index = '<table>index content</table>';
  const raw   = 'This is the raw source document.';
  const out   = _buildPass1Prompt_(index, raw);
  assertContains_(out, index, 'contains index html');
  assertContains_(out, raw,   'contains raw content');
  assertContains_(out, 'Return JSON only', 'contains task instruction');
}

function _testBuildPass2Prompt_() {
  const page = { slug: 'solar', title: 'Solar Energy', action: 'create', reason: 'new topic' };
  const out  = _buildPass2Prompt_(page, '', [], 'Energy Policy', '🔬');
  assertContains_(out, 'Create',       'create action present');
  assertContains_(out, 'Solar Energy', 'title present');
  assertContains_(out, 'solar',        'slug present');
  assertContains_(out, 'span class="domain-icon">🔬', 'domain icon instruction present');
  assertContains_(out, 'Energy Policy', 'domain label present');

  const updatePage = { slug: 'wind', title: 'Wind', action: 'update', reason: 'more data' };
  const out2 = _buildPass2Prompt_(updatePage, '<html>existing</html>', [], 'Energy Policy', '🔬');
  assertContains_(out2, 'Update',   'update action present');
  assertContains_(out2, 'existing', 'existing html included');

  const withImages = _buildPass2Prompt_(page, '', ['images/chart.png'], 'Energy Policy', '🔬');
  assertContains_(withImages, 'images/chart.png', 'image ref included');
}

function _testUnesc_() {
  const samples = ['a & b', '<tag>', '"quoted"', 'a & b <c> "d"'];
  samples.forEach(function(s) {
    assertEqual_(_unesc_(_esc_(s)), s, '_unesc_ round-trips _esc_ for ' + JSON.stringify(s));
  });
  assertEqual_(_unesc_('&amp;&lt;&gt;&quot;'), '&<>"', '_unesc_ decodes all four entities');
}

function _testParseIndexCatalog_() {
  const indexHtml =
    '<table><tbody>\n' +
    '      <tr>\n' +
    '        <td class="icon-cell">🧪</td>\n' +
    '        <td><a href="solar-pv.html">Solar &amp; PV</a></td>\n' +
    '        <td>concept</td>\n' +
    '        <td>Overview of &lt;solar&gt; photovoltaics.</td>\n' +
    '        <td>2025-01-01</td>\n' +
    '      </tr>\n' +
    '      <tr>\n' +
    '        <td class="icon-cell">📄</td>\n' +
    '        <td><a href="wind-power.html">Wind Power</a></td>\n' +
    '        <td>entity</td>\n' +
    '        <td>Onshore and offshore wind.</td>\n' +
    '        <td>2025-01-02</td>\n' +
    '      </tr>\n' +
    '    </tbody></table>';

  const catalog = _parseIndexCatalog_('energy_policy', indexHtml);
  assertEqual_(catalog.length, 2, 'parses both rows');
  assertEqual_(catalog[0].domain,  'energy_policy',              'row 1 domain');
  assertEqual_(catalog[0].slug,    'solar-pv',                   'row 1 slug from href');
  assertEqual_(catalog[0].title,   'Solar & PV',                 'row 1 title unescaped');
  assertEqual_(catalog[0].type,    'concept',                    'row 1 type');
  assertEqual_(catalog[0].summary, 'Overview of <solar> photovoltaics.', 'row 1 summary unescaped');
  assertEqual_(catalog[1].slug,    'wind-power',                 'row 2 slug from href');
  assertEqual_(catalog[1].title,   'Wind Power',                 'row 2 title');
}

function _testBuildStage0Prompt_() {
  const catalogsByDomain = {
    energy_policy : [{ domain: 'energy_policy',  slug: 'solar-pv',       title: 'Solar PV',       type: 'concept', summary: '...' }],
    nuclear_energy: [{ domain: 'nuclear_energy', slug: 'reactor-safety', title: 'Reactor Safety', type: 'concept', summary: '...' }],
  };
  const out = _buildStage0Prompt_('What is solar power?', ['energy_policy', 'nuclear_energy'], catalogsByDomain);
  assertContains_(out, 'Solar PV',              'includes energy_policy page titles');
  assertContains_(out, 'Reactor Safety',        'includes nuclear_energy page titles');
  assertContains_(out, 'What is solar power?',  'includes the question');
  assertContains_(out, 'Return JSON only',      'contains task instruction');
  assertContains_(out, '{"domain": null}',      'documents the cross-domain fallback');
}

function _testBuildStage1Prompt_() {
  const catalog = [{ domain: 'energy_policy', slug: 'solar-pv', title: 'Solar PV', type: 'concept', summary: 'Overview of solar.' }];
  const out = _buildStage1Prompt_(catalog, 'What is solar power?');
  assertContains_(out, 'solar-pv',              'includes catalog slug');
  assertContains_(out, 'What is solar power?',  'includes the question');
  assertContains_(out, 'Return JSON only',      'contains task instruction');
  assertContains_(out, String(MAX_QUERY_PAGES), 'mentions the page cap');
}

function _testBuildStage2Prompt_() {
  const pages = [{ domain: 'energy_policy', slug: 'solar-pv', title: 'Solar PV', html: '<p>Solar info</p>' }];
  const out = _buildStage2Prompt_('What is solar power?', pages);
  assertContains_(out, '<!-- PAGE: energy_policy/solar-pv -->', 'includes page marker comment');
  assertContains_(out, '<p>Solar info</p>',                     'includes page html');
  assertContains_(out, 'What is solar power?',                  'includes the question');
  assertContains_(out, 'cite:DOMAIN/SLUG',                       'documents the citation format');
  assertContains_(out, '<blockquote>',                           'lists allowed elements');
}

function _testResolveCitations_() {
  const html =
    '<p>Solar is growing. <a href="cite:energy_policy/solar-pv">Solar PV</a> and ' +
    '<a href="cite:energy_policy/unmapped">Other</a>.</p>';
  const urlMap = { 'energy_policy/solar-pv': 'https://github.com/owner/repo/blob/main/knowledgebase/energy_policy/wiki/solar-pv.html' };

  const out = _resolveCitations_(html, urlMap);
  assertContains_(out, '<a href="https://github.com/owner/repo/blob/main/knowledgebase/energy_policy/wiki/solar-pv.html" target="_blank" rel="noopener">',
                   'mapped citation resolved to real URL with target/rel');
  assertContains_(out, '<a href="cite:energy_policy/unmapped">', 'unmapped citation left unchanged');
}

// ---------------------------------------------------------------------------
// Integration tests — hits Drive and the LLM API; takes ~30–60 seconds
//
// What it does:
//   1. Creates a _test_ domain folder structure under knowledgebase/
//   2. Drops a .txt file and a Google Doc into raw/
//   3. Optionally copies a PDF from TEST_PDF_FILE_ID Script Property
//   4. Runs ingestDomain_ against the LLM
//   5. Verifies: wiki pages created, source files archived, index + log updated
//   6. Deletes the entire _test_ folder (in finally — runs even on failure)
// ---------------------------------------------------------------------------

function runIntegrationTests() {
  Logger.log('=== Integration tests — creating _test_ domain ===');
  const schema      = getSchemaText_();
  const folders     = getDomainFolders_(_TEST_DOMAIN_);
  const domainFolder = folders.domain;

  try {
    // ---- 1. Seed raw/ with test files ----

    // Plain text
    folders.raw.createFile(
      'test-solar.txt',
      'Solar photovoltaic (PV) technology converts sunlight into electricity using semiconductor materials. ' +
      'Modern panels achieve 15–22% efficiency. Global solar capacity exceeded 1 terawatt in 2023. ' +
      'Solar is now the cheapest electricity source in history in many regions.',
      'text/plain'
    );

    // Google Doc (created in Drive root, then moved to raw/)
    const doc = DocumentApp.create('test-wind-energy');
    doc.getBody().appendParagraph(
      'Wind turbines convert the kinetic energy of wind into electricity. ' +
      'Offshore wind farms produce more power due to stronger, more consistent winds. ' +
      'Global installed wind capacity reached 906 GW by end of 2022. ' +
      'Wind energy now supplies over 20% of electricity in several European countries.'
    );
    doc.saveAndClose();
    DriveApp.getFileById(doc.getId()).moveTo(folders.raw);

    // PDF — optional, only if TEST_PDF_FILE_ID is configured
    const pdfId = PropertiesService.getScriptProperties().getProperty('TEST_PDF_FILE_ID');
    if (pdfId) {
      copyFileToFolder_(DriveApp.getFileById(pdfId), folders.raw, 'test-source.pdf');
      Logger.log('PDF test file copied from TEST_PDF_FILE_ID.');
    } else {
      Logger.log('TEST_PDF_FILE_ID not set — skipping PDF ingest test.');
    }

    // ---- 2. Run ingest ----
    Logger.log('Running ingestDomain_ against LLM...');
    ingestDomain_(_TEST_DOMAIN_, schema);

    // ---- 3. Verify results ----
    const wikiPages = listFiles_(folders.wiki).filter(function(f) {
      return f.getName().endsWith('.html') && f.getName() !== 'index.html';
    });
    assert_(wikiPages.length > 0, 'Integration: at least one wiki page created in wiki/');
    Logger.log('PASS  wiki pages created: ' + wikiPages.map(function(f) { return f.getName(); }).join(', '));

    const archived = listFiles_(folders.archive);
    assert_(archived.length >= 2, 'Integration: source files moved to archive/ (found ' + archived.length + ')');
    Logger.log('PASS  archived files: ' + archived.map(function(f) { return f.getName(); }).join(', '));

    const indexIter = folders.wiki.getFilesByName('index.html');
    assert_(indexIter.hasNext(), 'Integration: index.html exists in wiki/');
    const indexHtml = readFile_(indexIter.next());
    assert_(indexHtml.includes('<tr>'), 'Integration: index.html contains at least one table row');
    Logger.log('PASS  index.html updated');

    const logIter = domainFolder.getFilesByName('log.html');
    assert_(logIter.hasNext(), 'Integration: log.html created in domain folder');
    Logger.log('PASS  log.html created');

    assert_(folders.domain.getFilesByName('domain-icon.txt').hasNext(),
            'Integration: domain-icon.txt created by getDomainEmoji_');
    Logger.log('PASS  domain-icon.txt created');

    wikiPages.forEach(function(page) {
      const html = readFile_(page);
      assertContains_(html, '<meta name="type"',    'Integration: ' + page.getName() + ' has type meta tag');
      assertContains_(html, '<meta name="updated"', 'Integration: ' + page.getName() + ' has updated meta tag');
    });
    Logger.log('PASS  all wiki pages have required meta tags');

    Logger.log('');
    Logger.log('All integration tests passed.');

  } finally {
    // ---- 4. Cleanup — always runs ----
    try {
      domainFolder.setTrashed(true);
      Logger.log('Cleanup: _test_ domain folder moved to trash.');
    } catch (e) {
      Logger.log('Cleanup warning: could not trash _test_ folder — ' + e.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Drive tests — hit Drive but NOT the LLM; ~5 seconds
//
// Exercises getDomainEmoji_(), updateIndex_(), and appendLog_() to catch
// regressions where those functions throw before moveFile_() runs (which
// would leave raw/ files un-archived).
//
// getDomainEmoji_() is tested by pre-seeding domain-icon.txt — this covers
// the normal code path (file exists → read it) without triggering an LLM call.
// ---------------------------------------------------------------------------

function runDriveTests() {
  Logger.log('=== Drive tests ===');
  const folders = getDomainFolders_(_TEST_DOMAIN_);
  ensureWikiCss_(folders.wiki);
  ensureWikiLogo_(folders.wiki);

  try {

    // ---- 0a. ensureWikiLogo_: logo.png written to wiki/ ----
    assert_(folders.wiki.getFilesByName('logo.png').hasNext(), 'Drive: ensureWikiLogo_ wrote logo.png');
    Logger.log('PASS  ensureWikiLogo_ wrote logo.png');

    // ---- 0. Seed domain-icon.txt so getDomainEmoji_ reads the file
    //         rather than calling the LLM (which is not under test here) ----
    const TEST_DOMAIN_EMOJI = '🔬';
    folders.domain.createFile('domain-icon.txt', TEST_DOMAIN_EMOJI, 'text/plain');

    // Verify getDomainEmoji_ reads the file correctly.
    assertEqual_(getDomainEmoji_(folders.domain), TEST_DOMAIN_EMOJI,
                 'Drive: getDomainEmoji_ reads emoji from domain-icon.txt');
    Logger.log('PASS  getDomainEmoji_ reads domain-icon.txt');

    // ---- 1. Write two test pages directly into wiki/ (no LLM needed) ----

    // Page with an icon meta tag
    const pageWithIcon =
      '<!DOCTYPE html><html lang="en"><head>' +
      '<meta charset="UTF-8">' +
      '<meta name="type" content="concept">' +
      '<meta name="updated" content="2025-01-01">' +
      '<meta name="sources" content="test.txt">' +
      '<meta name="icon" content="🧪">' +
      '<title>Test Concept</title>' +
      '<link rel="stylesheet" href="wiki.css">' +
      '</head><body>' +
      '<header><div class="header-left"><img class="wiki-logo" src="logo.png" alt="LLM Wiki logo">' +
      '<a href="index.html">← Index</a></div></header>' +
      '<h1><span class="page-icon">🧪</span> Test Concept</h1>' +
      '<p>A paragraph describing the test concept in detail.</p>' +
      '</body></html>';
    writePage_(folders.wiki, 'test-concept', pageWithIcon);

    // Page without an icon meta tag (simulates a pre-icon-support page)
    const pageWithoutIcon =
      '<!DOCTYPE html><html lang="en"><head>' +
      '<meta charset="UTF-8">' +
      '<meta name="type" content="entity">' +
      '<meta name="updated" content="2024-06-01">' +
      '<meta name="sources" content="old.txt">' +
      '<title>Old Entity</title>' +
      '<link rel="stylesheet" href="wiki.css">' +
      '</head><body>' +
      '<header><a href="index.html">← Index</a></header>' +
      '<h1>Old Entity</h1>' +
      '<p>This page predates icon support.</p>' +
      '</body></html>';
    writePage_(folders.wiki, 'old-entity', pageWithoutIcon);

    // ---- 2. updateIndex_: must not throw; domain emoji and page icons must appear ----
    // Historically this threw TypeError before the domain-folder-as-parameter fix,
    // causing ingestFile_ to abort before moveFile_ ran (raw/ files stayed un-archived).
    updateIndex_(folders.wiki, folders.domain);

    const indexIter = folders.wiki.getFilesByName('index.html');
    assert_(indexIter.hasNext(), 'Drive: index.html created');
    const indexHtml = indexIter.next().getBlob().getDataAsString();

    assertContains_(indexHtml, TEST_DOMAIN_EMOJI, 'Drive: domain emoji from domain-icon.txt in index h1');
    assertContains_(indexHtml, '🧪',              'Drive: page icon from meta tag in index row');
    assertContains_(indexHtml, '📄',              'Drive: fallback icon 📄 for page without meta tag');
    assertContains_(indexHtml, 'icon-cell',        'Drive: icon-cell class present in index rows');
    assertContains_(indexHtml, '<img class="wiki-logo" src="logo.png"', 'Drive: index.html uses image wiki logo');
    assertContains_(indexHtml, 'Test Concept',     'Drive: page title in index');
    assertContains_(indexHtml, 'Old Entity',       'Drive: legacy page title in index');
    assert_(!indexHtml.includes('DOMAIN_EMOJI'),   'Drive: DOMAIN_EMOJI placeholder replaced in index');

    // Type and Updated columns must be populated, not empty <td>s.
    assertContains_(indexHtml, '<td>concept</td>',    'Drive: type column populated for test-concept');
    assertContains_(indexHtml, '<td>2025-01-01</td>', 'Drive: updated column populated for test-concept');
    assertContains_(indexHtml, '<td>entity</td>',     'Drive: type column populated for old-entity');
    assertContains_(indexHtml, '<td>2024-06-01</td>', 'Drive: updated column populated for old-entity');
    Logger.log('PASS  updateIndex_ completed without error and produced correct output');

    // ---- 2b. _buildCatalogForDomain_: parses the index.html we just wrote ----
    const catalog = _buildCatalogForDomain_(_TEST_DOMAIN_);
    assertEqual_(catalog.length, 2, 'Drive: catalog has one entry per wiki page');
    const titles = catalog.map(function(c) { return c.title; });
    assert_(titles.indexOf('Test Concept') !== -1, 'Drive: catalog includes Test Concept');
    assert_(titles.indexOf('Old Entity') !== -1,    'Drive: catalog includes Old Entity');
    catalog.forEach(function(c) { assertEqual_(c.domain, _TEST_DOMAIN_, 'Drive: catalog entry domain'); });
    Logger.log('PASS  _buildCatalogForDomain_ parses index.html');

    // ---- 3. appendLog_: must not throw; domain emoji must replace placeholder ----
    appendLog_(folders.domain, 'TEST', 'test.txt', ['test-concept.html'], 'drive test run');

    const logIter = folders.domain.getFilesByName('log.html');
    assert_(logIter.hasNext(), 'Drive: log.html created');
    const logHtml = logIter.next().getBlob().getDataAsString();
    assertContains_(logHtml, 'TEST',              'Drive: operation appears in log');
    assertContains_(logHtml, 'test-concept.html', 'Drive: touched slug in log');
    assertContains_(logHtml, TEST_DOMAIN_EMOJI,   'Drive: domain emoji from domain-icon.txt in log h1');
    assert_(!logHtml.includes('DOMAIN_EMOJI'),    'Drive: DOMAIN_EMOJI placeholder replaced in log');
    assertContains_(logHtml, '<img class="wiki-logo" src="logo.png"', 'Drive: log.html uses image wiki logo');
    Logger.log('PASS  appendLog_ completed without error');

    Logger.log('');
    Logger.log('All Drive tests passed.');

  } finally {
    try {
      folders.domain.setTrashed(true);
      Logger.log('Cleanup: _test_ domain folder trashed.');
    } catch (e) {
      Logger.log('Cleanup warning: ' + e.message);
    }
  }
}

// ---------------------------------------------------------------------------
// Debug helpers — call from the Apps Script editor with a real Drive file ID
// ---------------------------------------------------------------------------

// Test document text + image extraction.
// fileId: paste the ID from the Drive URL (the part after /d/ and before /view).
function debugParseDoc(fileId) {
  const file                    = DriveApp.getFileById(fileId);
  const baseName                = _safeBaseName_(file.getName());
  const { text, imageResults }  = extractDocText_(file, null, baseName);

  Logger.log('=== debugParseDoc: ' + file.getName() + ' ===');
  Logger.log('MIME type : ' + file.getMimeType());
  Logger.log('Images    : ' + imageResults.length);
  Logger.log('Text length: ' + text.length + ' chars');
  Logger.log('--- Text preview (first 800 chars) ---');
  Logger.log(text.substring(0, 800));
}


// Run the full ingest pipeline on a single file already in a raw/ folder.
// The file will be moved to archive/ on success; wiki pages will appear in wiki/.
function debugIngestFile(fileId) {
  const file    = DriveApp.getFileById(fileId);
  const rawDir  = file.getParents().next();
  const domainDir = rawDir.getParents().next();
  const domain  = domainDir.getName();

  Logger.log('=== debugIngestFile: ' + file.getName() + ' (domain: ' + domain + ') ===');
  const folders = getDomainFolders_(domain);
  ingestFile_(file, folders, getSchemaText_());
  Logger.log('Done. Check the wiki/ folder and log.html inside: ' + domain);
}
