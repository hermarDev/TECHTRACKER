"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Printer } from "lucide-react";
import { cn } from "cn";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { KeyValue } from "@/components/shell/KeyValue";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMinutesHm, hoursToMinutes, logCreditedMinutes, logRecordedMinutes } from "@/lib/hours";
import { formatRecordDate, preOjtRecordHref, RECORD_KINDS, type RecordKind } from "@/lib/pre-ojt-records";
import { formatMandaueDateTime } from "@/lib/time";
import { useWorkspaceSession } from "@/lib/workspace-session";
import "./record-print.css";

type AttendanceEntry = { id: string; shiftDate: string; timeIn: string; timeOut: string | null; status: string; recordedMinutes?: number; creditedMinutes?: number; recordedHours: number; creditedHours: number };
type OjtEntry = { id: string; activityAt: string; title: string; category: string; summary: string | null; status: string };
type RecordData = {
  student: { fullName: string; studentIdNo: string | null; program: string | null; section: string | null; batchName: string | null };
  generatedOn: string;
  document:
    | { kind: "certificate"; creditedMinutes?: number; requiredMinutes?: number; creditedHours: number; requiredHours: number; firstShiftDate: string; lastShiftDate: string }
    | { kind: "daily-time-record"; entries: AttendanceEntry[] }
    | { kind: "ojt-log"; entries: OjtEntry[] };
};

const attendanceColumns: ResponsiveTableColumn<AttendanceEntry>[] = [
  { key: "date", header: "Duty date", render: (row) => <span className="whitespace-nowrap">{row.shiftDate}</span> },
  { key: "in", header: "Time-In", render: (row) => formatMandaueDateTime(row.timeIn) },
  { key: "out", header: "Time-Out", render: (row) => formatMandaueDateTime(row.timeOut) },
  { key: "status", header: "Status", render: (row) => <StatusBadge status={row.status} /> },
  { key: "recorded", header: "Recorded time", align: "right", render: (row) => <span className="tabular-ledger">{formatMinutesHm(logRecordedMinutes(row))}</span> },
  { key: "credited", header: "Accredited time", align: "right", render: (row) => <span className="tabular-ledger">{formatMinutesHm(logCreditedMinutes(row))}</span> },
];

const ojtColumns: ResponsiveTableColumn<OjtEntry>[] = [
  { key: "title", header: "Task", render: (row) => <span className="wrap-anywhere">{row.title}</span> },
  { key: "date", header: "Activity date", render: (row) => formatMandaueDateTime(row.activityAt) },
  { key: "category", header: "Category", render: (row) => <span className="wrap-anywhere">{row.category}</span> },
  { key: "summary", header: "Work summary", render: (row) => <span className="whitespace-pre-wrap wrap-anywhere">{row.summary ?? "—"}</span> },
  { key: "status", header: "Status", render: (row) => <StatusBadge status={row.status} /> },
];

function PrintableRecord({ data, title }: { data: RecordData; title: string }) {
  const { document, student } = data;
  const certificate = document.kind === "certificate";
  return (
    <article aria-labelledby="print-record-title" data-print-record={document.kind} className="grid min-w-0 gap-6 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-8">
      <header className={cn("min-w-0 border-b border-border pb-4", certificate && "text-center")}>
        <p className="text-sm font-semibold text-primary">ACLC College of Mandaue</p>
        <h2 id="print-record-title" className="mt-2 text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">Technical Pre-OJT Program</p>
      </header>
      {certificate ? (
        <div className="mx-auto grid max-w-2xl gap-4 text-center">
          <p>This certifies that</p>
          <p className="text-2xl font-semibold wrap-anywhere sm:text-3xl">{student.fullName}</p>
          <p className="wrap-anywhere">{[student.studentIdNo, student.program, student.section].filter(Boolean).join(" · ")}</p>
          <p>has completed the Technical Pre-OJT requirements with <strong className="tabular-nums">{formatMinutesHm(document.creditedMinutes ?? hoursToMinutes(document.creditedHours))} Accredited Hours</strong> against a <span className="tabular-nums">{formatMinutesHm(document.requiredMinutes ?? hoursToMinutes(document.requiredHours))}</span> requirement.</p>
          <p>Approved duty period from {formatRecordDate(document.firstShiftDate)} to {formatRecordDate(document.lastShiftDate)}.</p>
          <p>Generated on {formatRecordDate(data.generatedOn)}.</p>
          <p className="mx-auto mt-8 w-fit border-t border-border px-8 pt-2 text-sm">Technical Staff</p>
        </div>
      ) : (
        <>
          <dl className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <KeyValue label="Student" value={student.fullName} />
            <KeyValue label="Student ID" value={student.studentIdNo ?? "—"} />
            <KeyValue label="Program / Section" value={[student.program, student.section].filter(Boolean).join(" / ") || "—"} />
            <KeyValue label="Batch" value={student.batchName ?? "—"} />
          </dl>
          {document.kind === "daily-time-record" ? (
            <>
              <ResponsiveTable caption="Duty shifts in Asia/Manila" columns={attendanceColumns} rows={document.entries} getRowKey={(row) => row.id} emptyState={<EmptyState kind="empty" title="No Duty Shifts to show" />} />
              <p className="text-sm font-semibold">Total Accredited Hours <span className="ml-2 tabular-ledger">{formatMinutesHm(document.entries.reduce((total, row) => total + logCreditedMinutes(row), 0))}</span></p>
            </>
          ) : (
            <ResponsiveTable caption="OJT activities in Asia/Manila" columns={ojtColumns} rows={document.entries} getRowKey={(row) => row.id} emptyState={<EmptyState kind="empty" title="No OJT activities to show" />} />
          )}
          <p className="text-sm text-muted-foreground">Generated on {formatRecordDate(data.generatedOn)} · Asia/Manila</p>
        </>
      )}
    </article>
  );
}

function RecordPreview({ kind, title, studentId }: { kind: RecordKind; title: string; studentId?: string }) {
  const [data, setData] = useState<RecordData | null>(null);
  const [error, setError] = useState<{ title: string; detail: string; retry?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const query = studentId ? `?${new URLSearchParams({ studentId })}` : "";
    void (async () => {
      try {
        const response = await fetch(`/api/pre-ojt-records/${kind}${query}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 409) {
          setError({ title: "Certificate unavailable", detail: "A verified Student needs enough Accredited Hours visible to your account and all assigned Tasks accepted." });
        } else if (response.status === 404 || response.status === 403) {
          setError({ title: "Record unavailable", detail: "This record is outside your account permissions or the Student record is unavailable." });
        } else if (!response.ok) {
          throw new Error("Record request failed");
        } else {
          const record: RecordData = await response.json();
          if (!controller.signal.aborted) setData(record);
        }
      } catch {
        if (!controller.signal.aborted) setError({ title: "Record could not load", detail: "Check your connection and try again.", retry: true });
      }
    })();
    return () => controller.abort();
  }, [kind, studentId, attempt]);

  if (error) return <EmptyState kind="error" title={error.title} description={error.detail} action={error.retry ? <Button className="min-h-11" type="button" onClick={() => { setError(null); setAttempt(attempt + 1); }}>Retry</Button> : undefined} />;
  if (!data) return <EmptyState kind="loading" title={`Loading ${title}`} />;

  return (
    <>
      <div className="flex justify-end">
        <Button type="button" className="min-h-11" onClick={() => window.print()}><Printer aria-hidden="true" />Print / Save as PDF</Button>
      </div>
      <PrintableRecord data={data} title={title} />
    </>
  );
}

function RecordsWorkspace() {
  const { user, error } = useWorkspaceSession();
  const params = useSearchParams();
  const selected = RECORD_KINDS.find((item) => item.kind === params.get("kind")) ?? RECORD_KINDS[0];
  const studentId = params.get("studentId") ?? undefined;

  if (!user) return <main className="p-4"><EmptyState kind={error ? "error" : "loading"} title={error ? "Session unavailable" : "Loading session"} description={error} /></main>;

  return (
    <AppShell user={user} title="Pre-OJT records" subtitle="View and print institutional Pre-OJT records.">
      <div className="grid min-w-0 gap-4">
        {user.role !== "STUDENT" && <Link href="/admin/students" className={buttonVariants({ variant: "outline", className: "min-h-11 w-fit" })}>Student directory</Link>}
        {user.role !== "STUDENT" && !studentId ? (
          <EmptyState kind="empty" title="Choose a Student" description="Open Pre-OJT records for a Student from the student directory." />
        ) : (
          <>
            <nav aria-label="Pre-OJT record type" className="flex flex-wrap gap-2">
              {RECORD_KINDS.map(({ kind, label }) => (
                <Link key={kind} href={preOjtRecordHref(kind, studentId)} aria-current={kind === selected.kind ? "page" : undefined} className={buttonVariants({ variant: kind === selected.kind ? "secondary" : "outline", className: "min-h-11" })}>{label}</Link>
              ))}
            </nav>
            <RecordPreview key={`${user.id}:${studentId ?? "self"}:${selected.kind}`} kind={selected.kind} title={selected.label} studentId={studentId} />
          </>
        )}
      </div>
    </AppShell>
  );
}

export default function RecordsPage() {
  return <Suspense fallback={<main className="p-4"><EmptyState kind="loading" title="Loading Pre-OJT records" /></main>}><RecordsWorkspace /></Suspense>;
}
