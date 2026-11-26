/**
 * Converting an ICS VEVENT into a Google Calendar event resource.
 */

/**
 * Bump to force every event to be rewritten once (e.g. after changing how
 * events are built). Folded into each event's MD5 together with the settings
 * that affect the output, so changing those settings also updates events.
 */
var SYNC_SCHEMA_VERSION = 2;

var VALID_VISIBILITY_ = ["default", "public", "private", "confidential"];
var MAX_REMINDER_MINUTES_ = 40320;

function settingsFingerprint_(settings) {
  return JSON.stringify([
    SYNC_SCHEMA_VERSION, settings.addAlerts, settings.addOrganizerToTitle,
    settings.descriptionAsTitles, settings.addCalToTitle, settings.addAttendees,
    settings.defaultAllDayReminder, settings.overrideVisibility,
  ]);
}

/**
 * Builds the Google event for `vevent`.
 * Returns null when the event is unchanged since the last sync or skipped
 * (onlyFutureEvents). Otherwise {resource, key, recurrenceId}; recurrenceId is
 * set for overridden instances of recurring events.
 */
function buildEvent_(vevent, ctx) {
  var s = ctx.settings;
  vevent.removeProperty("dtstamp"); // Changes on every feed generation; keep it out of the digest.
  var icalEvent = new ICAL.Event(vevent, { strictExceptions: true });

  if (s.onlyFutureEvents && checkSkipEvent_(vevent, icalEvent, ctx)) return null;

  var digest = md5Hex_(icalEvent.toString() + "|" + settingsFingerprint_(s));
  var key = eventKey_(vevent, ctx.calendarTz);
  if (ctx.existingDigests.has(digest)) {
    Logger.log("Skipping unchanged event " + key);
    return null;
  }

  var startTz = null;
  var ev = {};
  if (icalEvent.startDate.isDate) {
    if (icalEvent.startDate.compare(icalEvent.endDate) === 0) {
      // DTEND == DTSTART is invalid for all-day events in Google.
      icalEvent.endDate = icalEvent.endDate.clone();
      icalEvent.endDate.adjust(1, 0, 0, 0);
    }
    ev.start = { date: icalEvent.startDate.toString() };
    ev.end = { date: icalEvent.endDate.toString() };
  } else {
    var tzid = icalEvent.startDate.timezone;
    startTz = resolveTzid_(tzid, ctx.calendarTz);
    if (startTz !== tzid) {
      Logger.log("Converting ICS timezone " + tzid + " to IANA timezone " + startTz);
    }
    ev.start = { dateTime: icalEvent.startDate.toString(), timeZone: startTz };
    ev.end = { dateTime: icalEvent.endDate.toString(), timeZone: startTz };
  }

  if (s.addAttendees && vevent.hasProperty("attendee")) {
    ev.attendees = buildAttendees_(vevent);
  }

  var status = lowerProp_(vevent, "status");
  if (["confirmed", "tentative", "cancelled"].indexOf(status) > -1) ev.status = status;

  var url = vevent.getFirstPropertyValue("url");
  if (url && /^https?:/i.test(String(url))) {
    ev.source = { url: String(url), title: "link" };
  }

  if (s.descriptionAsTitles && vevent.hasProperty("description")) {
    ev.summary = icalEvent.description;
  } else if (vevent.hasProperty("summary")) {
    ev.summary = icalEvent.summary;
  }

  var organizer = vevent.getFirstProperty("organizer");
  if (organizer) {
    var organizerName = organizer.getParameter("cn");
    var organizerMail = String(organizer.getFirstValue() || "").replace(/^mailto:/i, "");
    ev.organizer = {};
    if (organizerName) ev.organizer.displayName = String(organizerName);
    if (organizerMail) ev.organizer.email = organizerMail;
    if (s.addOrganizerToTitle && organizerName) ev.summary = organizerName + ": " + ev.summary;
  }

  if (s.addCalToTitle && vevent.hasProperty("parentCal")) {
    ev.summary = "(" + vevent.getFirstPropertyValue("parentCal") + ") " + ev.summary;
  }

  if (vevent.hasProperty("description")) ev.description = icalEvent.description;
  if (vevent.hasProperty("location")) ev.location = icalEvent.location;

  var override = String(s.overrideVisibility || "").toLowerCase();
  var cls = lowerProp_(vevent, "class");
  if (VALID_VISIBILITY_.indexOf(override) > -1) ev.visibility = override;
  else if (VALID_VISIBILITY_.indexOf(cls) > -1) ev.visibility = cls;

  var transp = lowerProp_(vevent, "transp");
  if (["opaque", "transparent"].indexOf(transp) > -1) ev.transparency = transp;

  ev.reminders = buildReminders_(vevent, icalEvent, s);

  if (icalEvent.isRecurring()) {
    ev.recurrence = buildRecurrence_(vevent, startTz || ctx.calendarTz);
  }

  var uid = String(icalEvent.uid);
  ev.extendedProperties = { private: { MD5: digest, fromGAS: "true", id: uid } };

  var recurrenceId = null;
  if (vevent.hasProperty("recurrence-id")) {
    recurrenceId = String(vevent.getFirstPropertyValue("recurrence-id"));
    ev.extendedProperties.private["rec-id"] = uid + "_" + recurrenceId;
  }

  var colorId = resolveColorId_(vevent.getFirstPropertyValue("color"));
  if (colorId) ev.colorId = colorId;

  return { resource: ev, key: key, recurrenceId: recurrenceId };
}

function lowerProp_(vevent, name) {
  var v = vevent.getFirstPropertyValue(name);
  return v == null ? "" : String(v).toLowerCase();
}

/** Accepts "1".."11" or an EventColor name such as "TOMATO". */
function resolveColorId_(color) {
  if (color == null) return null;
  color = String(color);
  if (/^([1-9]|1[01])$/.test(color)) return color;
  var named = CalendarApp.EventColor[color.toUpperCase()];
  return named != null ? String(named) : null;
}

function buildAttendees_(vevent) {
  var partstatMap = {
    "NEEDS-ACTION": "needsAction",
    "ACCEPTED": "accepted", "COMPLETED": "accepted",
    "DECLINED": "declined",
    "TENTATIVE": "tentative", "DELEGATED": "tentative", "IN-PROCESS": "tentative",
  };
  var attendees = [];
  vevent.getAllProperties("attendee").forEach(function (att) {
    var mail = String(att.getFirstValue() || "").replace(/^mailto:/i, "");
    if (!mail || mail.indexOf("@") === -1) return;
    var attendee = { email: mail };
    var cn = att.getParameter("cn");
    if (cn) attendee.displayName = String(cn);
    var partstat = att.getParameter("partstat");
    if (partstat && partstatMap[String(partstat).toUpperCase()]) {
      attendee.responseStatus = partstatMap[String(partstat).toUpperCase()];
    }
    attendees.push(attendee);
  });
  return attendees;
}

function buildReminders_(vevent, icalEvent, s) {
  if (s.addAlerts === "no") return { useDefault: false, overrides: [] };
  if (s.addAlerts !== "yes") return { useDefault: true, overrides: [] };

  var overrides = [];
  vevent.getAllSubcomponents("valarm").forEach(function (valarm) {
    if (overrides.length >= 5) return; // Google allows at most 5 overrides.
    var minutes = alarmMinutesBefore_(valarm, icalEvent.startDate);
    if (minutes != null && minutes >= 0 && minutes <= MAX_REMINDER_MINUTES_) {
      overrides.push({ method: "popup", minutes: minutes });
    }
  });
  if (overrides.length > 0) return { useDefault: false, overrides: overrides };

  if (icalEvent.startDate.isDate) {
    var d = s.defaultAllDayReminder;
    return {
      useDefault: false,
      overrides: d >= 0 && d <= MAX_REMINDER_MINUTES_ ? [{ method: "popup", minutes: d }] : [],
    };
  }
  return { useDefault: true, overrides: [] };
}

/**
 * Minutes before the start an alarm fires. Handles relative (DURATION) and
 * absolute (DATE-TIME) triggers. Alarms after the start are treated as
 * "before" since Google cannot express them. Null if unparseable.
 */
function alarmMinutesBefore_(valarm, startDate) {
  var trigger = valarm.getFirstPropertyValue("trigger");
  if (trigger == null) return null;
  var seconds;
  if (trigger instanceof ICAL.Duration) {
    seconds = trigger.toSeconds();
  } else if (trigger instanceof ICAL.Time) {
    seconds = trigger.subtractDateTz(startDate).toSeconds();
  } else {
    try {
      seconds = ICAL.Duration.fromString(String(trigger)).toSeconds();
    } catch (e) {
      return null;
    }
  }
  return Math.round(Math.abs(seconds) / 60);
}

/**
 * RRULE/EXRULE/EXDATE/RDATE lines for Google. A floating (no "Z") UNTIL is
 * interpreted in the event's time zone and rewritten as UTC, using the
 * offset valid on that date.
 */
function buildRecurrence_(vevent, eventTz) {
  var lines = [];
  vevent.getAllProperties("rrule").forEach(function (rrule) {
    lines.push(rrule.toICALString().replace(
      /UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?![\dZ])/,
      function (_, y, mo, d, h, mi, sec) {
        var utc = wallTimeToUtc_({ year: +y, month: +mo, day: +d, hour: +h, minute: +mi, second: +sec }, eventTz);
        return "UNTIL=" + Utilities.formatDate(utc, "UTC", "yyyyMMdd'T'HHmmss'Z'");
      }));
  });
  ["exrule", "exdate", "rdate"].forEach(function (name) {
    vevent.getAllProperties(name).forEach(function (p) { lines.push(p.toICALString()); });
  });
  return lines;
}

/**
 * onlyFutureEvents: decides whether to skip an event that is entirely in the
 * past, and trims past instances of recurring events in place.
 * Removes skipped events from ctx.feedIds so their copies get cleaned up.
 *
 * @return {boolean} true if the event should be skipped.
 */
function checkSkipEvent_(vevent, icalEvent, ctx) {
  var now = ctx.startUpdateTime;
  var uid = String(vevent.getFirstPropertyValue("uid"));

  if (icalEvent.isRecurrenceException()) {
    if (icalEvent.startDate.compare(now) < 0 && icalEvent.recurrenceId.compare(now) < 0) {
      Logger.log("Skipping past recurrence exception");
      return true;
    }
    return false;
  }

  if (!icalEvent.isRecurring()) {
    if (icalEvent.endDate.compare(now) < 0) {
      ctx.feedIds.delete(uid);
      Logger.log("Skipping past event " + uid);
      return true;
    }
    return false;
  }

  var skip = false; // true if every instance is in the past
  if (icalEvent.endDate.compare(now) < 0) {
    var expand = new ICAL.RecurExpansion({ component: vevent, dtstart: vevent.getFirstPropertyValue("dtstart") });
    var next, newStartDate = null, skipped = 0;
    while ((next = expand.next())) {
      var instanceEnd = icalEvent.endDate.clone();
      instanceEnd.addDuration(next.subtractDate(icalEvent.startDate));
      if (instanceEnd.compare(now) < 0) {
        skipped++;
        continue;
      }
      newStartDate = next;
      break;
    }

    if (newStartDate == null) {
      skip = true;
    } else {
      newStartDate.timezone = icalEvent.startDate.timezone;
      var newEnd = icalEvent.endDate.clone();
      newEnd.addDuration(newStartDate.subtractDate(icalEvent.startDate));
      icalEvent.endDate = newEnd;
      icalEvent.startDate = newStartDate;

      var rrule = vevent.getFirstProperty("rrule");
      if (rrule) {
        var recur = rrule.getFirstValue();
        if (recur.isByCount()) {
          recur.count -= skipped;
          rrule.setValue(recur);
        }
      }

      trimMultiValueProperty_(vevent, "exdate", function (t) { return t.compare(newStartDate) > 0; });
      trimMultiValueProperty_(vevent, "rdate", function (t) {
        return t.compare(now) >= 0 && t.compare(newStartDate) > 0;
      });
      Logger.log("Adjusted RRULE/RDATE to exclude past instances");
    }
  }

  icalEvent.except.forEach(function (ex) {
    var startPast = ex.startDate.compare(now) < 0;
    var originalPast = ex.recurrenceId.compare(now) < 0;
    if (startPast && !originalPast) {
      Logger.log("Creating EXDATE for exception at " + ex.recurrenceId.toString());
      vevent.addPropertyWithValue("exdate", ex.recurrenceId.toString());
    } else if (!startPast && originalPast) {
      Logger.log("Creating RDATE for exception at " + ex.recurrenceId.toString());
      vevent.addPropertyWithValue("rdate", ex.recurrenceId.toString());
      skip = false;
    }
  });

  if (skip) {
    ctx.feedIds.delete(uid);
    Logger.log("Skipping past recurring event " + uid);
  }
  return skip;
}

/** Keeps only the values of each `name` property for which keep(ICAL.Time) is true. */
function trimMultiValueProperty_(vevent, name, keep) {
  vevent.getAllProperties(name).forEach(function (prop) {
    var values = prop.getValues().filter(function (v) {
      return keep(v instanceof ICAL.Time ? v : ICAL.Time.fromString(String(v), prop));
    });
    if (values.length === 0) vevent.removeProperty(prop);
    else prop.setValues(values);
  });
}
