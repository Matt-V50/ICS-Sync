/**
 * Downloading and parsing ICS feeds.
 */

/**
 * Downloads all feeds of one target calendar.
 *
 * @param {Array<{url: string, colorId: ?string}>} sources
 * @return {{feeds: Array<{url: string, ics: string, colorId: ?string}>, failedUrls: string[]}}
 */
function fetchFeeds_(sources) {
  var feeds = [];
  var failedUrls = [];
  sources.forEach(function (source) {
    var url = source.url.replace(/^webcal:\/\//i, "https://");
    var ics = null;
    try {
      ics = extractVCalendar_(fetchUrl_(url), url);
    } catch (err) {
      Logger.log("[ERROR] Fetching " + url + " failed: " + (err.message || err));
    }
    if (ics == null) {
      failedUrls.push(url);
    } else {
      feeds.push({ url: url, ics: ics, colorId: source.colorId });
    }
  });
  return { feeds: feeds, failedUrls: failedUrls };
}

/** GET with retries on network errors, 429 and 5xx. Returns body or null. */
function fetchUrl_(url) {
  return callWithBackoff(function () {
    var resp;
    try {
      resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    } catch (networkErr) {
      networkErr.retryable = true; // DNS / timeout etc. GET is idempotent.
      throw networkErr;
    }
    var code = resp.getResponseCode();
    if (code !== 200) {
      var err = new Error("HTTP " + code);
      err.retryable = code === 429 || code >= 500;
      throw err;
    }
    return resp.getContentText();
  }, 3);
}

/**
 * Returns the BEGIN:VCALENDAR..END:VCALENDAR block, repairing the truncated
 * output Microsoft Outlook sometimes produces. Null if no calendar is found.
 */
function extractVCalendar_(text, url) {
  if (text == null) return null;
  var calendarRegex = /BEGIN:VCALENDAR.*?END:VCALENDAR/s;
  var match = calendarRegex.exec(text);
  if (match) return match[0];

  // Add END:VEVENT for every BEGIN:VEVENT that is missing it, then END:VCALENDAR.
  var repaired = text.replace(/BEGIN:VEVENT(?:(?!END:VEVENT).)*?(?=.BEGIN|.END:VCALENDAR|$)/sg,
    function (m) { return m + "\nEND:VEVENT"; });
  if (!/END:VCALENDAR\s*$/.test(repaired)) repaired += "\nEND:VCALENDAR";

  match = calendarRegex.exec(repaired);
  if (!match) {
    Logger.log("[ERROR] Not an ics/ical feed: " + url);
    return null;
  }
  Logger.log("[WARNING] Repaired malformed ics/ical feed at: " + url);
  return match[0];
}

/**
 * Parses feeds into VEVENT components, registers their VTIMEZONEs, drops
 * cancelled (and, with onlyFutureEvents, past) events, normalises
 * RECURRENCE-IDs to UTC and records every event key in ctx.feedIds.
 *
 * @return {ICAL.Component[]}
 */
function parseFeeds_(feeds, ctx) {
  var events = [];
  feeds.forEach(function (feed) {
    var component = new ICAL.Component(ICAL.parse(feed.ics));
    ICAL.helpers.updateTimezones(component);
    component.getAllSubcomponents("vtimezone").forEach(function (tz) {
      ICAL.TimezoneService.register(tz);
    });

    var calName = component.getFirstPropertyValue("x-wr-calname") || component.getFirstPropertyValue("name");
    component.getAllSubcomponents("vevent").forEach(function (vevent) {
      if (feed.colorId != null) vevent.addPropertyWithValue("color", String(feed.colorId));
      if (calName != null) vevent.addPropertyWithValue("parentCal", calName);
      events.push(vevent);
    });
  });

  if (ctx.settings.onlyFutureEvents) {
    events = events.filter(function (vevent) { return !isPastSingleEvent_(vevent, ctx.startUpdateTime); });
  }

  // Cancelled events are not created (Google would move them to the trash anyway).
  events = events.filter(function (vevent) {
    var status = vevent.getFirstPropertyValue("status");
    return !status || String(status).toLowerCase() !== "cancelled";
  });

  events.forEach(function (vevent) {
    if (!vevent.hasProperty("uid")) {
      vevent.updatePropertyWithValue("uid", md5Hex_(vevent.toString()));
    }
    ctx.feedIds.add(eventKey_(vevent, ctx.calendarTz));
  });

  return events;
}

/** True for a non-recurring event that ended before `now`. Recurring ones are handled later. */
function isPastSingleEvent_(vevent, now) {
  if (["recurrence-id", "rrule", "rdate", "exdate"].some(function (p) { return vevent.hasProperty(p); })) {
    return false;
  }
  try {
    return new ICAL.Event(vevent).endDate.compare(now) < 0;
  } catch (e) {
    return false;
  }
}

/**
 * Unique key of an event as stored in the "id" / "rec-id" extended property:
 * UID for normal events, UID + "_" + RECURRENCE-ID (UTC) for overridden instances.
 * Rewrites a TZID-qualified RECURRENCE-ID to UTC in place.
 */
function eventKey_(vevent, calendarTz) {
  var uid = String(vevent.getFirstPropertyValue("uid"));
  if (!vevent.hasProperty("recurrence-id")) return uid;
  return uid + "_" + normalizeRecurrenceId_(vevent, calendarTz);
}

function normalizeRecurrenceId_(vevent, calendarTz) {
  var prop = vevent.getFirstProperty("recurrence-id");
  var value = prop.getFirstValue();
  var tzid = prop.getParameter("tzid");
  if (tzid && !value.isDate) {
    var utc = wallTimeToUtc_(value, resolveTzid_(String(tzid), calendarTz));
    prop.removeParameter("tzid");
    prop.setValue(ICAL.Time.fromJSDate(utc, true));
  }
  return prop.getFirstValue().toString();
}
