const MANDAUE_TIME_ZONE = "Asia/Manila";
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

const MANDAUE_TIME_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  timeZone: MANDAUE_TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const MANDAUE_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  timeZone: MANDAUE_TIME_ZONE,
  dateStyle: "medium",
  timeStyle: "short",
  hour12: true,
});

const MANDAUE_DATE_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  timeZone: MANDAUE_TIME_ZONE,
  dateStyle: "full",
});

const MANILA_DATE_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: MANDAUE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function manilaDateKey(input: Date | string = new Date()): string {
  const date = typeof input === "string" ? new Date(input) : input;
  const parts = MANILA_DATE_KEY_FORMATTER.formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

function parseDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatMandaueTime(iso: string): string {
  const date = parseDate(iso);
  return date ? MANDAUE_TIME_FORMATTER.format(date) : "—";
}

export function formatMandaueDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = parseDate(iso);
  return date ? MANDAUE_DATE_TIME_FORMATTER.format(date) : "—";
}

export function formatMandaueDate(iso: string): string {
  const date = parseDate(iso);
  return date ? MANDAUE_DATE_FORMATTER.format(date) : "—";
}

export function formatTime24To12(hhmm: string): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(hhmm);
  if (!match) return hhmm;

  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

export function formatShiftRange(start: string, end: string): string {
  return `${formatTime24To12(start)} – ${formatTime24To12(end)}`;
}

/** Remove a trailing 24h range (e.g. "(08:00–12:00)") when the caller renders formatShiftRange separately. */
export function stripShiftTimeFromLabel(label: string): string {
  const stripped = label.replace(/\s*\(\d{1,2}:\d{2}\s*[–-]\s*\d{1,2}:\d{2}\)\s*$/, "").trim();
  return stripped || label.trim();
}

/** Format an ISO timestamp as `YYYY-MM-DDTHH:mm` in Asia/Manila (+08:00) for `<input type="datetime-local">`. */
export function toManilaDateTimeInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = parseDate(iso);
  if (!date) return "";
  // Asia/Manila is fixed UTC+8 with no DST.
  return new Date(date.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 16);
}

/** Parse a `YYYY-MM-DDTHH:mm` (or `YYYY-MM-DDTHH:mm:ss`) input string as Asia/Manila (+08:00) and return a UTC ISO string, or null if invalid. */
export function fromManilaDateTimeInput(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) return null;
  const withSeconds = `${match[1]}:${match[2] ?? "00"}+08:00`;
  const date = new Date(withSeconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Resolve a correction input against its original timestamp: when the
 * (minute-resolution) input still equals the original, return the original
 * verbatim so seconds/fractional precision survives an unchanged save.
 * Otherwise return the parsed Manila input, or null when invalid/empty.
 */
export function preserveUnchangedManilaTimestamp(
  value: string | null | undefined,
  originalIso: string | null | undefined,
): string | null {
  const parsed = fromManilaDateTimeInput(value);
  if (!parsed) return null;
  if (originalIso && value?.trim() === toManilaDateTimeInput(originalIso)) {
    return originalIso;
  }
  return parsed;
}
