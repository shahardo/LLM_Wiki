// ---------------------------------------------------------------------------
// Test.gs — unit tests + integration tests + debug helpers
//
// UNIT TESTS:        select runAllTests → Run (fast, free, no Drive/LLM calls)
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
    _testDetectOcrLang_,
    _testEsc_,
    _testExtractMeta_,
    _testExtractTitle_,
    _testExtractSummary_,
    _testBuildStubPage_,
    _testBuildPass1Prompt_,
    _testBuildPass2Prompt_,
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

function _testDetectOcrLang_() {
  assertEqual_(_detectOcrLang_(''),           'en', 'empty string → en');
  assertEqual_(_detectOcrLang_(null),         'en', 'null → en');
  assertEqual_(_detectOcrLang_('short'),      'en', 'too short → en');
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
  const out  = _buildPass2Prompt_(page, '', []);
  assertContains_(out, 'Create',       'create action present');
  assertContains_(out, 'Solar Energy', 'title present');
  assertContains_(out, 'solar',        'slug present');

  const updatePage = { slug: 'wind', title: 'Wind', action: 'update', reason: 'more data' };
  const out2 = _buildPass2Prompt_(updatePage, '<html>existing</html>', []);
  assertContains_(out2, 'Update',   'update action present');
  assertContains_(out2, 'existing', 'existing html included');

  const withImages = _buildPass2Prompt_(page, '', ['images/chart.png']);
  assertContains_(withImages, 'images/chart.png', 'image ref included');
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

// Test PDF OCR text extraction (including language detection).
function debugParsePdf(fileId) {
  const file                    = DriveApp.getFileById(fileId);
  const { text, imageResults }  = extractPdfText_(file.getBlob(), file.getName(), null, null);

  Logger.log('=== debugParsePdf: ' + file.getName() + ' ===');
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
