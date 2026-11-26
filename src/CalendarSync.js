/**
 * Reading from and writing to the target Google Calendar.
 */

/** Finds a writable calendar by (display) name or creates it. */
function getOrCreateTargetCalendar_(name, calendarTz) {
  var pageToken;
  do {
    var page = callWithBackoff(function () {
      return Calendar.CalendarList.list({ showHidden: true, maxResults: 250, pageToken: pageToken });
    });
    if (page == null) throw new Error("Could not list calendars");
    var match = (page.items || []).filter(function (cal) {
      return (cal.summaryOverride || cal.summary) === name &&
        (cal.accessRole === "owner" || cal.accessRole === "writer");
    })[0];
    if (match) return match;
    pageToken = page.nextPageToken;
  } while (pageToken);

  Logger.log("Creating calendar: " + name);
  return callWithBackoff(function () {
    return Calendar.Calendars.insert({ summary: name, description: "Created by GAS", timeZone: calendarTz });
  });
}

/**
 * Loads every event this script created in the calendar into ctx:
 * existingEvents, existingById (key -> event) and existingDigests.
 * Throws if the list cannot be fetched completely -- continuing would create
 * duplicates.
 */
function loadManagedEvents_(ctx) {
  var events = [];
  var pageToken;
  do {
    var page = callWithBackoff(function () {
      return Calendar.Events.list(ctx.calendarId, {
        showDeleted: false,
        privateExtendedProperty: "fromGAS=true",
        maxResults: 2500,
        pageToken: pageToken,
        fields: "nextPageToken,items(id,summary,location,description,start,end,recurringEventId,extendedProperties)",
      });
    });
    if (page == null) throw new Error("Could not list events of " + ctx.calendarName);
    events = events.concat(page.items || []);
    pageToken = page.nextPageToken;
  } while (pageToken);

  ctx.existingEvents = events;
  events.forEach(function (ev) {
    var props = (ev.extendedProperties && ev.extendedProperties.private) || {};
    var key = props["rec-id"] || props["id"];
    if (key && !ctx.existingById.has(key)) ctx.existingById.set(key, ev);
    if (props.MD5) ctx.existingDigests.add(props.MD5);
  });
  Logger.log("Fetched " + events.length + " existing events from " + ctx.calendarName);
}

/** Inserts or updates a (non-instance) event built by buildEvent_. */
function upsertEvent_(built, ctx) {
  var s = ctx.settings;
  var existing = ctx.existingById.get(built.key);
  var result;
  if (existing) {
    if (!s.modifyExistingEvents) return;
    Logger.log("Updating event " + built.key);
    result = callWithBackoff(function () {
      return Calendar.Events.update(built.resource, ctx.calendarId, existing.id);
    });
    if (result) ctx.summary.modified.push({ calendar: ctx.calendarName, before: existing, after: result });
  } else {
    if (!s.addEventsToCalendar) {
      Logger.log("[dry run] Would add event " + built.key);
      return;
    }
    Logger.log("Adding event " + built.key);
    result = callWithBackoff(function () {
      return Calendar.Events.insert(built.resource, ctx.calendarId);
    });
    if (result) ctx.summary.added.push({ calendar: ctx.calendarName, after: result });
  }
}

/**
 * Applies an overridden instance of a recurring event. Must run after the
 * parent events were written so the instance exists.
 */
function upsertInstance_(built, ctx) {
  var s = ctx.settings;
  var id = built.resource.extendedProperties.private.id;
  var recurrenceId = built.recurrenceId;
  Logger.log("Instance " + id + " @ " + recurrenceId);

  // 1) Instance we already overrode earlier.
  var matches = callWithBackoff(function () {
    return Calendar.Events.list(ctx.calendarId, {
      singleEvents: true,
      privateExtendedProperty: ["fromGAS=true", "rec-id=" + id + "_" + recurrenceId],
    }).items;
  });

  // 2) Otherwise the first instance of the parent at/after the original start.
  if (!matches || matches.length === 0) {
    var timeMin = recurrenceId;
    if (timeMin.length === 10) timeMin += "T00:00:00Z";
    else if (timeMin.slice(-1) !== "Z") timeMin += "Z";
    matches = callWithBackoff(function () {
      return Calendar.Events.list(ctx.calendarId, {
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 1,
        timeMin: timeMin,
        privateExtendedProperty: ["fromGAS=true", "id=" + id],
      }).items;
    });
  }

  if (matches && matches.length === 1) {
    if (!s.modifyExistingEvents) return;
    Logger.log("Updating existing instance");
    callWithBackoff(function () {
      return Calendar.Events.update(built.resource, ctx.calendarId, matches[0].id);
    });
  } else if (s.addEventsToCalendar) {
    Logger.log("No instance matched, adding as standalone event");
    callWithBackoff(function () {
      return Calendar.Events.insert(built.resource, ctx.calendarId);
    });
  }
}

/** Deletes script-created events whose key is no longer in any feed. */
function removeStaleEvents_(ctx) {
  var now = new Date();
  ctx.existingEvents.forEach(function (ev) {
    var props = (ev.extendedProperties && ev.extendedProperties.private) || {};
    var key = props["rec-id"] || props["id"];
    if (ctx.feedIds.has(key)) return;
    if (ev.recurringEventId != null) return; // Instance of a recurring event; handled by its parent.
    var start = new Date(ev.start.dateTime || ev.start.date);
    if (!ctx.settings.removePastEventsFromCalendar && start <= now) return;

    Logger.log("Deleting event " + key);
    callWithBackoff(function () {
      Calendar.Events.remove(ctx.calendarId, ev.id);
    });
    ctx.summary.removed.push({ calendar: ctx.calendarName, before: ev });
  });
}
