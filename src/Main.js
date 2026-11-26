/**
 * Entry points: install / uninstall / startSync.
 *
 * Based on GAS-ICS-Sync by Derek Antrican and contributors
 * (https://github.com/derekantrican/GAS-ICS-Sync).
 */

var MANAGED_TRIGGER_HANDLERS_ = ["startSync", "install", "main", "checkForUpdate"];

/** Creates the periodic sync trigger and runs a first sync shortly after. */
function install() {
  deleteManagedTriggers_();
  var minutes = getValidTriggerFrequency_(CONFIG.howFrequent);
  var builder = ScriptApp.newTrigger("startSync").timeBased();
  if (minutes >= 60) builder.everyHours(minutes / 60).create();
  else builder.everyMinutes(minutes).create();
  ScriptApp.newTrigger("startSync").timeBased().after(1000).create();
}

function uninstall() {
  deleteManagedTriggers_();
}

/** Trigger handler. Skips if a previous run is still in progress. */
function startSync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) {
    Logger.log("Another sync is currently running. Exiting.");
    return;
  }
  try {
    runSync_();
  } finally {
    lock.releaseLock();
  }
}

/**
 * Legacy: older versions installed a daily "checkForUpdate" trigger. This
 * removes that trigger the next time it fires.
 */
function checkForUpdate() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "checkForUpdate") ScriptApp.deleteTrigger(t);
  });
}

function runSync_() {
  var settings = Object.assign({}, CONFIG);
  settings.emailSummary = settings.emailSummary && !!settings.email;

  var calendarTz = callWithBackoff(function () { return Calendar.Settings.get("timezone").value; });
  var startUpdateTime = settings.onlyFutureEvents ? ICAL.Time.fromJSDate(new Date(), true) : null;
  var summary = { added: [], modified: [], removed: [] };
  var failures = [];

  groupSourcesByTarget_(SOURCE_CALENDARS).forEach(function (target) {
    try {
      syncTarget_(target, {
        settings: settings,
        calendarName: target.name,
        calendarTz: calendarTz,
        startUpdateTime: startUpdateTime,
        summary: summary,
      });
    } catch (err) {
      Logger.log("[ERROR] Sync of " + target.name + " failed: " + (err.stack || err));
      failures.push(target.name);
    }
  });

  if (settings.emailSummary && hasChanges_(summary)) sendSummary_(summary, settings);
  Logger.log("Sync finished.");

  // Rethrow so the failure shows up in the execution log / failure emails.
  if (failures.length) throw new Error("Sync failed for: " + failures.join(", "));
}

/** Syncs all feeds that map to one Google Calendar. */
function syncTarget_(target, base) {
  var fetched = fetchFeeds_(target.sources);
  Logger.log("Syncing " + fetched.feeds.length + "/" + target.sources.length + " feeds to " + target.name);

  var calendar = getOrCreateTargetCalendar_(target.name, base.calendarTz);
  if (!calendar) throw new Error("Could not get or create calendar " + target.name);

  var ctx = Object.assign({}, base, {
    calendarId: calendar.id,
    existingEvents: [],
    existingById: new Map(),
    existingDigests: new Set(),
    feedIds: new Set(),
  });

  loadManagedEvents_(ctx);
  var vevents = parseFeeds_(fetched.feeds, ctx);
  Logger.log("Parsed " + vevents.length + " events from feeds");

  var instances = [];
  var errors = 0;
  vevents.forEach(function (vevent) {
    try {
      var built = buildEvent_(vevent, ctx);
      if (!built) return;
      if (built.recurrenceId) instances.push(built); // Apply after parents exist.
      else upsertEvent_(built, ctx);
    } catch (err) {
      errors++;
      Logger.log("[ERROR] Event " + vevent.getFirstPropertyValue("uid") + ": " + (err.stack || err));
    }
  });

  if (ctx.settings.removeEventsFromCalendar) {
    if (fetched.failedUrls.length > 0) {
      Logger.log("[WARNING] Skipping removal for " + target.name + " because these feeds failed: " +
        fetched.failedUrls.join(", "));
    } else {
      removeStaleEvents_(ctx);
    }
  }

  Logger.log("Processing " + instances.length + " recurrence instances");
  instances.forEach(function (built) { upsertInstance_(built, ctx); });

  if (errors > 0) throw new Error(errors + " event(s) failed in " + target.name);
}

/**
 * [[url, name, color], ...] -> [{name, sources: [{url, colorId}]}], one entry
 * per target calendar, in first-seen order.
 */
function groupSourcesByTarget_(sourceCalendars) {
  var targets = [];
  var byName = {};
  sourceCalendars.forEach(function (row) {
    var name = row[1];
    if (!byName[name]) {
      byName[name] = { name: name, sources: [] };
      targets.push(byName[name]);
    }
    byName[name].sources.push({ url: row[0], colorId: row[2] });
  });
  return targets;
}

/**
 * Rounds a frequency in minutes up to a value time-based triggers accept:
 * 5, 10, 15, 30 or a whole number of hours (max 24h). Defaults to 15.
 */
function getValidTriggerFrequency_(minutes) {
  if (!(minutes > 0)) {
    Logger.log("No valid frequency specified. Defaulting to 15 minutes.");
    return 15;
  }
  minutes = Math.min(minutes, 1440);
  var allowed = [5, 10, 15, 30];
  for (var h = 1; h <= 24; h++) allowed.push(h * 60);
  var result = allowed.filter(function (v) { return v >= minutes; })[0];
  Logger.log("Intended frequency = " + minutes + ", adjusted frequency = " + result);
  return result;
}

function deleteManagedTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (MANAGED_TRIGGER_HANDLERS_.indexOf(t.getHandlerFunction()) > -1) ScriptApp.deleteTrigger(t);
  });
}
