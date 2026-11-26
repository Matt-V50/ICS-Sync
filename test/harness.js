// Loads the Apps Script sources into a Node vm context with in-memory fakes
// of the GAS services they use. Only covers what this project calls.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const SRC = path.join(__dirname, "..", "src");
const FILES = ["vendor/ical.js", "vendor/tzid.js", "Config.js", "Utils.js", "Sources.js",
  "EventBuilder.js", "CalendarSync.js", "Summary.js", "Main.js"];

function offsetString(date, tz) {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" })
    .formatToParts(date).find((p) => p.type === "timeZoneName").value; // "GMT-05:00" or "GMT"
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part);
  return m ? m[1] + m[2] + m[3] : "+0000";
}

function fakeUtilities() {
  return {
    DigestAlgorithm: { MD5: "md5" },
    Charset: { UTF_8: "utf8" },
    computeDigest(alg, text) {
      return Array.from(crypto.createHash(alg).update(String(text), "utf8").digest()).map((b) => (b > 127 ? b - 256 : b));
    },
    formatDate(date, tz, fmt) {
      if (fmt === "Z") return offsetString(date, tz);
      if (fmt === "yyyyMMdd'T'HHmmss'Z'" && /^(UTC|Etc\/GMT)$/.test(tz)) {
        return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      }
      throw new Error("formatDate fake does not support " + tz + " / " + fmt);
    },
    sleep() {},
  };
}

/** In-memory Calendar advanced service. */
function fakeCalendar(tz) {
  let nextId = 1;
  const calendars = []; // {id, summary, accessRole, events: []}
  const calls = { insert: 0, update: 0, remove: 0, list: 0 };
  const byId = (calId) => {
    const c = calendars.find((x) => x.id === calId);
    if (!c) throw new Error("Not Found: calendar " + calId);
    return c;
  };
  const matchesProps = (ev, filters) => [].concat(filters || []).every((f) => {
    const [k, v] = f.split("=");
    return ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private[k] === v;
  });
  const clone = (o) => JSON.parse(JSON.stringify(o));
  return {
    calendars, calls,
    Settings: { get: () => ({ value: tz }) },
    CalendarList: {
      list: () => ({ items: calendars.map((c) => ({ id: c.id, summary: c.summary, accessRole: c.accessRole })) }),
    },
    Calendars: {
      insert(cal) {
        const c = { id: "cal" + nextId++, summary: cal.summary, accessRole: "owner", events: [] };
        calendars.push(c);
        return { id: c.id, summary: c.summary };
      },
    },
    Events: {
      list(calId, opts) {
        calls.list++;
        // singleEvents: real Google expands recurring parents into instances; this
        // fake does not expand and simply leaves parents out.
        const all = byId(calId).events.filter((e) => matchesProps(e, opts.privateExtendedProperty) &&
          !(opts.singleEvents && e.recurrence));
        const start = Number(opts.pageToken || 0);
        const size = opts.maxResults || 250;
        const items = all.slice(start, start + size).map(clone);
        const res = { items };
        if (start + size < all.length) res.nextPageToken = String(start + size);
        return res;
      },
      insert(ev, calId) {
        calls.insert++;
        if (!ev.start || !ev.end) throw new Error("Missing start/end");
        const stored = Object.assign(clone(ev), { id: "ev" + nextId++ });
        byId(calId).events.push(stored);
        return clone(stored);
      },
      update(ev, calId, eventId) {
        calls.update++;
        const events = byId(calId).events;
        const i = events.findIndex((e) => e.id === eventId);
        if (i < 0) throw new Error("Not Found: event " + eventId);
        events[i] = Object.assign(clone(ev), { id: eventId });
        return clone(events[i]);
      },
      remove(calId, eventId) {
        calls.remove++;
        const events = byId(calId).events;
        const i = events.findIndex((e) => e.id === eventId);
        if (i < 0) throw new Error("Not Found: event " + eventId);
        events.splice(i, 1);
      },
    },
  };
}

/**
 * Creates a fresh sandbox. `feeds` maps URL -> ICS text, or -> {code} for an
 * HTTP error, or -> Error to simulate a network failure.
 */
function load({ feeds = {}, tz = "America/New_York", config = {}, sources } = {}) {
  const logs = [];
  const mails = [];
  const triggers = [];
  const Calendar = fakeCalendar(tz);
  const ctx = {
    console,
    Logger: { log: (m) => logs.push(String(m)) },
    Utilities: fakeUtilities(),
    UrlFetchApp: {
      fetch(url) {
        const f = feeds[url];
        if (f instanceof Error) throw f;
        if (f == null) return { getResponseCode: () => 404, getContentText: () => "" };
        if (typeof f === "object") return { getResponseCode: () => f.code, getContentText: () => f.body || "" };
        return { getResponseCode: () => 200, getContentText: () => f };
      },
    },
    Calendar,
    CalendarApp: { EventColor: { PALE_BLUE: "1", PALE_GREEN: "2", MAUVE: "3", PALE_RED: "4", YELLOW: "5",
      ORANGE: "6", CYAN: "7", GRAY: "8", BLUE: "9", GREEN: "10", RED: "11" } },
    MailApp: { sendEmail: (m) => mails.push(m) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger(handler) {
        const b = { timeBased: () => b, everyHours: () => b, everyMinutes: () => b, after: () => b,
          create: () => { triggers.push({ getHandlerFunction: () => handler }); } };
        return b;
      },
    },
  };
  vm.createContext(ctx);
  for (const f of FILES) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), "utf8"), ctx, { filename: f });
  }
  Object.assign(ctx.CONFIG, config);
  if (sources) ctx.SOURCE_CALENDARS = sources;
  return { ctx, logs, mails, triggers, Calendar };
}

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

module.exports = { load, fixture };
