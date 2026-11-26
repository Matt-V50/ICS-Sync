# GAS-ICS-Sync (fork)

Syncs ICS/iCal feeds into Google Calendar on a timer, using Google Apps Script.
Based on [derekantrican/GAS-ICS-Sync](https://github.com/derekantrican/GAS-ICS-Sync).

## Layout

```
src/                 # pushed to Apps Script by clasp (rootDir)
  Config.js          # feeds + settings -- the only file you normally edit
  Main.js            # install / uninstall / startSync, per-calendar orchestration
  Sources.js         # download + parse feeds, event keys
  EventBuilder.js    # VEVENT -> Google event (times, reminders, recurrence, ...)
  CalendarSync.js    # Google Calendar reads/writes (list, upsert, instances, cleanup)
  Summary.js         # optional email summary
  Utils.js           # retry/backoff, hashing, time-zone helpers
  vendor/ical.js     # ical.js 1.x (MPL-2.0)
  vendor/tzid.js     # IANA zone list + Windows -> IANA mapping
test/                # local tests (Node, GAS services faked), not pushed
```

## Usage

1. Edit `src/Config.js` (feeds in `SOURCE_CALENDARS`, options in `CONFIG`).
2. `npm run push` (runs the tests, then `clasp push`).
3. In the Apps Script editor run `install` once (again after changing `howFrequent`).
   `uninstall` removes the triggers; `startSync` runs a single sync.

Requires Node 18+ for the tests and a logged-in [clasp](https://github.com/google/clasp).

## Behaviour notes

- Only events created by this script (`fromGAS=true` private property) are ever updated or deleted.
- If any feed of a target calendar fails to download, deletions for that calendar are skipped for the run.
- Each event stores an MD5 of its ICS content plus the output-affecting settings; unchanged events are skipped.
  Bump `SYNC_SCHEMA_VERSION` in `EventBuilder.js` to force a one-time rewrite of all events.
