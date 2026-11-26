/**
 * Optional email summary of the changes made in one run.
 */

/**
 * Formats a Google date ("2025-01-31") or dateTime ("2025-01-31T19:00:00-05:00")
 * using CONFIG.dateFormat (any arrangement of YYYY, MM and DD).
 */
function formatDate_(value, dateFormat) {
  if (!value) return "";
  var formatted = (dateFormat || "YYYY-MM-DD")
    .replace("YYYY", value.slice(0, 4))
    .replace("MM", value.slice(5, 7))
    .replace("DD", value.slice(8, 10));
  if (value.length < 11) return formatted;
  var offset = value.slice(19);
  return formatted + " at " + value.slice(11, 16) + " (UTC" + (offset === "Z" ? "" : offset) + ")";
}

function hasChanges_(summary) {
  return summary.added.length + summary.modified.length + summary.removed.length > 0;
}

function sendSummary_(summary, settings) {
  var fmt = function (t) { return formatDate_(t && (t.date || t.dateTime), settings.dateFormat); };
  var line = function (label, value, struck) {
    if (!value) return "";
    var text = escapeHtml_(label + ": " + value);
    return (struck ? "<del>" + text + "</del>" : text) + "<br/>";
  };
  var changed = function (label, before, after) {
    return (before !== after ? line(label, before, true) : "") + line(label, after, false);
  };

  var sections = [
    { title: "added", items: summary.added, render: function (c) {
      var e = c.after;
      return line("Name", e.summary) + line("Start", fmt(e.start)) + line("End", fmt(e.end)) +
        line("Location", e.location) + line("Description", e.description);
    } },
    { title: "modified", items: summary.modified, render: function (c) {
      var a = c.before, b = c.after;
      return changed("Name", a.summary, b.summary) + changed("Start", fmt(a.start), fmt(b.start)) +
        changed("End", fmt(a.end), fmt(b.end)) + changed("Location", a.location, b.location) +
        changed("Description", a.description, b.description);
    } },
    { title: "removed", items: summary.removed, render: function (c) {
      var e = c.before;
      return line("Name", e.summary, true) + line("Start", fmt(e.start), true) + line("End", fmt(e.end), true) +
        line("Location", e.location, true) + line("Description", e.description, true);
    } },
  ];

  var body = "GAS-ICS-Sync made the following changes to your calendar:<br/>";
  sections.forEach(function (section) {
    var byCalendar = {};
    section.items.forEach(function (c) { (byCalendar[c.calendar] = byCalendar[c.calendar] || []).push(c); });
    Object.keys(byCalendar).forEach(function (cal) {
      body += "<br/>" + escapeHtml_(cal) + ": " + byCalendar[cal].length + " " + section.title + " events<br/><ul>";
      byCalendar[cal].forEach(function (c) { body += "<li>" + section.render(c) + "</li>"; });
      body += "</ul>";
    });
  });

  MailApp.sendEmail({
    to: settings.email,
    subject: (settings.customEmailSubject || "GAS-ICS-Sync Execution Summary") + ": " +
      summary.added.length + " new, " + summary.modified.length + " modified, " +
      summary.removed.length + " deleted",
    htmlBody: body,
    name: "GAS-ICS-Sync",
  });
}
