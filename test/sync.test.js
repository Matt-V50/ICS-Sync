"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, fixture } = require("./harness");

const BADMINTON = "https://matt-v50.github.io/uw-warriors-calendar/badminton";
const PICKLEBALL = "https://matt-v50.github.io/uw-warriors-calendar/pickleball";

function ics(events, extra = "") {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:test", extra, ...events, "END:VCALENDAR"]
    .filter(Boolean).join("\r\n");
}
function vevent(lines) {
  return ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
}
function parseOne(ctx, text) {
  const comp = new ctx.ICAL.Component(ctx.ICAL.parse(text));
  return comp.getFirstSubcomponent("vevent");
}
function eventsOf(Calendar, name) {
  return Calendar.calendars.find((c) => c.summary === name).events;
}
function buildCtx(ctx, overrides = {}) {
  return Object.assign({
    settings: Object.assign({}, ctx.CONFIG), calendarTz: "America/New_York",
    existingDigests: new Set(), feedIds: new Set(),
  }, overrides);
}

// ---------------------------------------------------------------- unit tests

test("wallTimeToUtc_ uses the offset valid on that date (DST)", () => {
  const { ctx } = load();
  const utc = (y, mo, d, h, mi) =>
    ctx.wallTimeToUtc_({ year: y, month: mo, day: d, hour: h, minute: mi, second: 0 }, "America/New_York").toISOString();
  assert.equal(utc(2025, 1, 15, 10, 0), "2025-01-15T15:00:00.000Z");  // EST
  assert.equal(utc(2025, 7, 15, 10, 0), "2025-07-15T14:00:00.000Z");  // EDT
  assert.equal(utc(2025, 3, 9, 3, 30), "2025-03-09T07:30:00.000Z");   // right after spring-forward
  assert.equal(utc(2025, 11, 2, 3, 0), "2025-11-02T08:00:00.000Z");   // right after fall-back
});

test("buildRecurrence_ converts floating UNTIL with the right offset and calendar year", () => {
  const { ctx } = load();
  const ev = parseOne(ctx, ics([vevent([
    "UID:r1", "DTSTART;TZID=America/New_York:20250101T190000", "DTEND;TZID=America/New_York:20250101T200000",
    "RRULE:FREQ=WEEKLY;UNTIL=20251230T190000",
  ])]));
  // Dec 30 is in ISO week 1 of 2026: the old "YYYY" format produced 2026 here.
  assert.deepEqual(Array.from(ctx.buildRecurrence_(ev, "America/New_York")),
    ["RRULE:FREQ=WEEKLY;UNTIL=20251231T000000Z"]);

  const summer = parseOne(ctx, ics([vevent([
    "UID:r2", "DTSTART;TZID=America/New_York:20250601T190000", "DTEND;TZID=America/New_York:20250601T200000",
    "RRULE:FREQ=WEEKLY;UNTIL=20250715T190000",
  ])]));
  assert.deepEqual(Array.from(ctx.buildRecurrence_(summer, "America/New_York")),
    ["RRULE:FREQ=WEEKLY;UNTIL=20250715T230000Z"]);

  const utc = parseOne(ctx, ics([vevent([
    "UID:r3", "DTSTART:20250601T190000Z", "DTEND:20250601T200000Z", "RRULE:FREQ=DAILY;UNTIL=20250605T190000Z",
  ])]));
  assert.deepEqual(Array.from(ctx.buildRecurrence_(utc, "America/New_York")),
    ["RRULE:FREQ=DAILY;UNTIL=20250605T190000Z"]);
});

test("alarm triggers are converted to minutes, including weeks", () => {
  const { ctx } = load();
  const minutes = (trigger) => {
    const ev = parseOne(ctx, ics([[
      "BEGIN:VEVENT", "UID:a", "DTSTART:20250601T190000Z", "DTEND:20250601T200000Z",
      "BEGIN:VALARM", "ACTION:DISPLAY", trigger, "END:VALARM", "END:VEVENT",
    ].join("\r\n")]));
    return ctx.alarmMinutesBefore_(ev.getFirstSubcomponent("valarm"), new ctx.ICAL.Event(ev).startDate);
  };
  assert.equal(minutes("TRIGGER:-PT15M"), 15);
  assert.equal(minutes("TRIGGER:-P1W"), 10080);
  assert.equal(minutes("TRIGGER:-P1DT2H"), 1560);
  assert.equal(minutes("TRIGGER;VALUE=DATE-TIME:20250601T183000Z"), 30);
});

test("attendee PARTSTAT mapping", () => {
  const { ctx } = load();
  const ev = parseOne(ctx, ics([vevent([
    "UID:att", "DTSTART:20250601T190000Z", "DTEND:20250601T200000Z",
    "ATTENDEE;CN=Del;PARTSTAT=DELEGATED:mailto:del@example.com",
    "ATTENDEE;PARTSTAT=X-UNKNOWN:mailto:unk@example.com",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:acc@example.com",
  ])]));
  const atts = JSON.parse(JSON.stringify(ctx.buildAttendees_(ev)));
  assert.deepEqual(atts, [
    { email: "del@example.com", displayName: "Del", responseStatus: "tentative" },
    { email: "unk@example.com" },
    { email: "acc@example.com", responseStatus: "accepted" },
  ]);
});

test("TZID RECURRENCE-ID is normalised to UTC with the offset of that date", () => {
  const { ctx } = load();
  const ev = parseOne(ctx, ics([vevent([
    "UID:x", "RECURRENCE-ID;TZID=America/New_York:20250715T190000",
    "DTSTART;TZID=America/New_York:20250715T200000", "DTEND;TZID=America/New_York:20250715T210000",
  ])]));
  assert.equal(ctx.eventKey_(ev, "America/New_York"), "x_2025-07-15T23:00:00Z");
  assert.equal(ctx.eventKey_(ev, "America/New_York"), "x_2025-07-15T23:00:00Z"); // idempotent
});

test("formatDate_, trigger frequency and colors", () => {
  const { ctx } = load();
  assert.equal(ctx.formatDate_("2025-01-31", "DD.MM.YYYY"), "31.01.2025");
  assert.equal(ctx.formatDate_("2025-01-31T19:00:00-05:00", "MM/DD/YYYY"), "01/31/2025 at 19:00 (UTC-05:00)");
  assert.equal(ctx.getValidTriggerFrequency_(30), 30);
  assert.equal(ctx.getValidTriggerFrequency_(31), 60);
  assert.equal(ctx.getValidTriggerFrequency_(5000), 1440);
  assert.equal(ctx.getValidTriggerFrequency_(-1), 15);
  assert.equal(ctx.resolveColorId_("11"), "11");
  assert.equal(ctx.resolveColorId_("green"), "10");
  assert.equal(ctx.resolveColorId_("nope"), null);
});

test("config groups badminton and pickleball into two target calendars", () => {
  const { ctx } = load();
  const targets = JSON.parse(JSON.stringify(ctx.groupSourcesByTarget_(ctx.SOURCE_CALENDARS)));
  assert.deepEqual(targets.map((t) => t.name), ["UWaterloo Badminton", "UWaterloo Pickleball"]);
  assert.equal(targets[1].sources[0].url, PICKLEBALL);
});

test("buildEvent_ maps the real pickleball feed", () => {
  const { ctx } = load();
  const comp = new ctx.ICAL.Component(ctx.ICAL.parse(fixture("pickleball.ics")));
  const ev = comp.getFirstSubcomponent("vevent");
  ev.addPropertyWithValue("color", "10");
  const built = ctx.buildEvent_(ev, buildCtx(ctx));
  const r = JSON.parse(JSON.stringify(built.resource));
  assert.equal(r.start.timeZone, "US/Eastern");
  assert.match(r.start.dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  assert.equal(r.colorId, "10");
  assert.equal(r.extendedProperties.private.fromGAS, "true");
  assert.match(r.extendedProperties.private.MD5, /^[0-9a-f]{32}$/);
});

// --------------------------------------------------------- end-to-end tests

test("first sync creates both calendars; second sync changes nothing", () => {
  const feeds = { [BADMINTON]: fixture("badminton.ics"), [PICKLEBALL]: fixture("pickleball.ics") };
  const env = load({ feeds });
  env.ctx.startSync();
  const nB = (fixture("badminton.ics").match(/BEGIN:VEVENT/g) || []).length;
  const nP = (fixture("pickleball.ics").match(/BEGIN:VEVENT/g) || []).length;
  assert.equal(eventsOf(env.Calendar, "UWaterloo Badminton").length, nB);
  assert.equal(eventsOf(env.Calendar, "UWaterloo Pickleball").length, nP);
  assert.ok(eventsOf(env.Calendar, "UWaterloo Pickleball").every((e) => e.colorId === "10"));

  const before = Object.assign({}, env.Calendar.calls);
  env.ctx.startSync();
  assert.equal(env.Calendar.calls.insert, before.insert);
  assert.equal(env.Calendar.calls.update, before.update);
  assert.equal(env.Calendar.calls.remove, before.remove);
});

test("a failed feed download never deletes existing events", () => {
  const feeds = { [BADMINTON]: fixture("badminton.ics"), [PICKLEBALL]: fixture("pickleball.ics") };
  const env = load({ feeds });
  env.ctx.startSync();
  const count = eventsOf(env.Calendar, "UWaterloo Badminton").length;

  feeds[BADMINTON] = { code: 503 };
  env.ctx.startSync();
  assert.equal(eventsOf(env.Calendar, "UWaterloo Badminton").length, count);
  assert.ok(env.logs.some((l) => l.includes("Skipping removal for UWaterloo Badminton")));

  feeds[BADMINTON] = new Error("DNS error: matt-v50.github.io");
  env.ctx.startSync();
  assert.equal(eventsOf(env.Calendar, "UWaterloo Badminton").length, count);
});

test("events removed from the feed are deleted; edited ones updated", () => {
  const src = [["https://x/feed", "Test", undefined]];
  const a = vevent(["UID:a", "SUMMARY:A", "DTSTART:20990101T100000Z", "DTEND:20990101T110000Z"]);
  const b = vevent(["UID:b", "SUMMARY:B", "DTSTART:20990102T100000Z", "DTEND:20990102T110000Z"]);
  const feeds = { "https://x/feed": ics([a, b]) };
  const env = load({ feeds, sources: src });
  env.ctx.startSync();
  assert.equal(eventsOf(env.Calendar, "Test").length, 2);

  feeds["https://x/feed"] = ics([a.replace("SUMMARY:A", "SUMMARY:A2")]);
  env.ctx.startSync();
  const events = eventsOf(env.Calendar, "Test");
  assert.deepEqual(events.map((e) => e.summary), ["A2"]);
});

test("changing a setting that affects output updates existing events", () => {
  const src = [["https://x/feed", "Test", undefined]];
  const feeds = { "https://x/feed": ics([vevent(["UID:a", "SUMMARY:A", "DTSTART:20990101T100000Z", "DTEND:20990101T110000Z"])]) };
  const env = load({ feeds, sources: src });
  env.ctx.startSync();
  env.ctx.CONFIG.addCalToTitle = true;
  feeds["https://x/feed"] = feeds["https://x/feed"].replace("PRODID:test", "PRODID:test\r\nX-WR-CALNAME:Src");
  env.ctx.startSync();
  assert.equal(eventsOf(env.Calendar, "Test")[0].summary, "(Src) A");
});

test("recurring event with an overridden instance", () => {
  const src = [["https://x/feed", "Test", undefined]];
  const feeds = { "https://x/feed": ics([
    vevent(["UID:r", "SUMMARY:Weekly", "DTSTART;TZID=America/New_York:20990105T190000",
      "DTEND;TZID=America/New_York:20990105T200000", "RRULE:FREQ=WEEKLY;COUNT=4"]),
    vevent(["UID:r", "SUMMARY:Moved", "RECURRENCE-ID;TZID=America/New_York:20990112T190000",
      "DTSTART;TZID=America/New_York:20990112T200000", "DTEND;TZID=America/New_York:20990112T210000"]),
  ]) };
  const env = load({ feeds, sources: src });
  env.ctx.startSync();
  const events = eventsOf(env.Calendar, "Test");
  const parent = events.find((e) => e.summary === "Weekly");
  assert.deepEqual(parent.recurrence, ["RRULE:FREQ=WEEKLY;COUNT=4"]);
  const moved = events.find((e) => e.summary === "Moved");
  assert.equal(moved.extendedProperties.private["rec-id"], "r_2099-01-13T00:00:00Z");
  assert.equal(moved.recurringEventId, undefined);

  // Unchanged second run: nothing is written and the override is not deleted.
  const before = Object.assign({}, env.Calendar.calls);
  env.ctx.startSync();
  assert.equal(env.Calendar.calls.insert, before.insert);
  assert.equal(env.Calendar.calls.remove, before.remove);
});

test("one bad event does not block the others and the run reports failure", () => {
  const src = [["https://x/feed", "Test", undefined]];
  const feeds = { "https://x/feed": ics([
    vevent(["UID:ok", "SUMMARY:OK", "DTSTART:20990101T100000Z", "DTEND:20990101T110000Z"]),
    vevent(["UID:bad", "SUMMARY:Bad"]), // no DTSTART
  ]) };
  const env = load({ feeds, sources: src });
  assert.throws(() => env.ctx.startSync(), /Sync failed for: Test/);
  assert.deepEqual(eventsOf(env.Calendar, "Test").map((e) => e.summary), ["OK"]);
});

test("install creates only the sync triggers and removes the legacy one", () => {
  const env = load();
  env.ctx.ScriptApp.newTrigger("checkForUpdate").timeBased().everyHours(24).create();
  env.ctx.install();
  assert.deepEqual(env.triggers.map((t) => t.getHandlerFunction()), ["startSync", "startSync"]);
});

test("email summary escapes HTML", () => {
  const src = [["https://x/feed", "Test", undefined]];
  const feeds = { "https://x/feed": ics([vevent(["UID:a", "SUMMARY:<b>hi</b>", "DTSTART:20990101T100000Z", "DTEND:20990101T110000Z"])]) };
  const env = load({ feeds, sources: src, config: { emailSummary: true, email: "me@example.com" } });
  env.ctx.startSync();
  assert.equal(env.mails.length, 1);
  assert.match(env.mails[0].htmlBody, /&lt;b&gt;hi&lt;\/b&gt;/);
  assert.match(env.mails[0].subject, /1 new, 0 modified, 0 deleted/);
});
