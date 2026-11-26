/**
 * ============================================================================
 *  User settings. This is the only file you normally need to edit.
 * ============================================================================
 *
 * After editing, push with `clasp push` (see README.md). Run `install` once
 * after changing `howFrequent` so the trigger is recreated.
 */

/**
 * ICS feeds to sync: [url, target Google Calendar name, optional colorId].
 * Several feeds may share the same target calendar.
 * Colors: https://developers.google.com/apps-script/reference/calendar/event-color
 * ("1".."11" or names such as "TOMATO").
 */
var SOURCE_CALENDARS = [
  ["https://matt-v50.github.io/uw-warriors-calendar/badminton",  "UWaterloo Badminton",  "11"],
  ["https://matt-v50.github.io/uw-warriors-calendar/pickleball", "UWaterloo Pickleball", "10"],
];

var CONFIG = {
  // Trigger interval in minutes. Rounded up to 5, 10, 15, 30 or whole hours (max 1440).
  howFrequent: 30,

  // true: past events are not synced (and are removed if removeEventsFromCalendar is true).
  onlyFutureEvents: false,

  // false: dry run -- only log what would be added.
  addEventsToCalendar: true,

  // false: events changed in the feed after being added are not updated.
  modifyExistingEvents: true,

  // true: events created by this script that are no longer in the feed are removed.
  // Skipped automatically for a target calendar if any of its feeds failed to download.
  removeEventsFromCalendar: true,

  // false: events that already started are never removed.
  removePastEventsFromCalendar: true,

  // "yes": use the feed's VALARMs, "no": no reminders, "default": calendar default reminders.
  addAlerts: "yes",

  addOrganizerToTitle: false,   // Prefix title with the organizer's name.
  descriptionAsTitles: false,   // Use DESCRIPTION as the title instead of SUMMARY.
  addCalToTitle: false,         // Prefix title with the source calendar name.
  addAttendees: false,          // Copy attendees (they will receive invitations!).

  // Reminder for all-day events in minutes (-1 = none, 0..40320).
  defaultAllDayReminder: -1,

  // "default" | "public" | "private" | "confidential"; anything else keeps the feed's CLASS.
  overrideVisibility: "",

  // Email summary of added/modified/removed events. Requires `email`.
  emailSummary: false,
  email: "",
  customEmailSubject: "",       // Default: "GAS-ICS-Sync Execution Summary"
  dateFormat: "YYYY-MM-DD",     // Any arrangement of YYYY, MM, DD with any separator.
};
