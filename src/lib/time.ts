const MANDAUE_TIME_ZONE = "Asia/Manila";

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

function parseDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatMandaueTime(iso: string): string {
  const date = parseDate(iso);
  return date ? MANDAUE_TIME_FORMATTER.format(date) : "—";
}

export function formatMandaueDateTime(iso: string): string {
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
