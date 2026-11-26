/**
 * Generic helpers: retries, hashing, time zones, HTML escaping.
 */

var DEFAULT_MAX_RETRIES = 6;

var RECOVERABLE_ERRORS_ = [
  "service invoked too many times",
  "rate limit exceeded",
  "internal error",
  "backend error",
  "service unavailable",
];

/**
 * Runs `func` with exponential backoff on transient errors.
 * - Returns func()'s result on success.
 * - Retries when the error is marked `retryable` or matches a known transient message.
 * - Returns null once retries are exhausted for a transient error.
 * - Rethrows any other error unchanged.
 */
function callWithBackoff(func, maxRetries) {
  if (maxRetries == null) maxRetries = DEFAULT_MAX_RETRIES;
  for (var attempt = 0; ; attempt++) {
    try {
      return func();
    } catch (err) {
      var msg = String((err && err.message) || err).toLowerCase();
      var recoverable = (err && err.retryable) ||
        RECOVERABLE_ERRORS_.some(function (e) { return msg.indexOf(e) > -1; });
      if (!recoverable) throw err;
      if (attempt >= maxRetries) {
        Logger.log("Giving up after " + (attempt + 1) + " attempts: " + msg);
        return null;
      }
      var delay = Math.min(Math.pow(2, attempt) * 200, 30000) + Math.round(Math.random() * 200);
      Logger.log("Transient error, retrying in " + delay + "ms: " + msg);
      Utilities.sleep(delay);
    }
  }
}

/** Hex MD5 of a string. */
function md5Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, "0"); })
    .join("");
}

/**
 * Maps an ICS TZID to an IANA zone name Google accepts.
 * Unknown/missing zones (floating time) fall back to `fallbackTz`.
 */
function resolveTzid_(tzid, fallbackTz) {
  if (tzid && tzids.indexOf(tzid) > -1) return tzid;
  if (tzid && Object.prototype.hasOwnProperty.call(tzidreplace, tzid)) return tzidreplace[tzid];
  return fallbackTz;
}

/** UTC offset (ms) of time zone `tz` at instant `date`. */
function tzOffsetMs_(date, tz) {
  var z = Utilities.formatDate(date, tz, "Z"); // e.g. "-0500"
  var sign = z.charAt(0) === "-" ? -1 : 1;
  return sign * (parseInt(z.substr(1, 2), 10) * 60 + parseInt(z.substr(3, 2), 10)) * 60000;
}

/**
 * Converts a wall-clock time ({year, month(1-12), day, hour, minute, second},
 * e.g. an ICAL.Time) in zone `tz` to a JS Date. Uses the offset valid at that
 * instant, so it is correct across DST changes.
 */
function wallTimeToUtc_(t, tz) {
  var guess = Date.UTC(t.year, t.month - 1, t.day, t.hour || 0, t.minute || 0, t.second || 0);
  var first = guess - tzOffsetMs_(new Date(guess), tz);
  return new Date(guess - tzOffsetMs_(new Date(first), tz));
}

function escapeHtml_(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
