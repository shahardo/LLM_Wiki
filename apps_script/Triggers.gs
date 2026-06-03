// ---------------------------------------------------------------------------
// Triggers.gs — install / remove time-based triggers
// ---------------------------------------------------------------------------

// Run this ONCE manually from the Apps Script editor to install both triggers.
function setupTriggers() {
  teardownTriggers();

  // Ingest: poll raw/ folders every N minutes
  ScriptApp.newTrigger('checkAllDomains')
    .timeBased()
    .everyMinutes(INGEST_TRIGGER_MINUTES)
    .create();

  // Lint: full wiki health check once per day at LINT_TRIGGER_HOUR
  ScriptApp.newTrigger('lintAllDomains')
    .timeBased()
    .atHour(LINT_TRIGGER_HOUR)
    .everyDays(1)
    .create();

  Logger.log('Triggers installed.');
}

// Remove all project triggers (safe to call before re-installing).
function teardownTriggers() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  Logger.log('All triggers removed.');
}
