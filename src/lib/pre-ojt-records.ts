import { formatMandaueDate } from "./time";

export const RECORD_KINDS = [
  { kind: "daily-time-record", label: "Daily Time Record" },
  { kind: "ojt-log", label: "OJT Log" },
  { kind: "certificate", label: "Certificate of Completion" },
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number]["kind"];

export function preOjtRecordHref(kind: RecordKind, studentId?: string) {
  const query = new URLSearchParams({ kind });
  if (studentId) query.set("studentId", studentId);
  return `/records?${query}`;
}

export function formatRecordDate(date: string) {
  return formatMandaueDate(`${date}T00:00:00+08:00`);
}
