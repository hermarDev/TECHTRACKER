"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { SmartDutyClock } from "@/components/attendance/SmartDutyClock";
import { toast } from "sonner";

type User = {
  id: string;
  fullName: string;
  email: string;
  role: "STUDENT";
  studentIdNo?: string | null;
  section?: string | null;
  requiredHours?: number;
  preOjtCompleted?: boolean;
};
type Attendance = {
  id: string;
  status: string;
  shiftDate: string;
  timeIn: string;
  timeOut?: string | null;
  recordedHours: number;
  creditedHours: number;
  isIrregular: boolean;
  schedule?: { label: string } | null;
};
type AttendancePageData = { user: User; items: Attendance[]; total: number };

function formatManilaDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export default function AttendancePage() {
  const router = useRouter();
  const [user, setUser] = React.useState<User | null>(null);
  const [items, setItems] = React.useState<Attendance[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const requestPage = React.useCallback(async (): Promise<AttendancePageData | null> => {
      const [meResponse, attendanceResponse, profileResponse] = await Promise.all([
        fetch("/api/auth/me"),
        fetch("/api/attendance?page=" + page + "&pageSize=" + pageSize),
        fetch("/api/profile"),
      ]);
      if (meResponse.status === 401) {
        router.replace("/login");
        return null;
      }
      if (!meResponse.ok || !attendanceResponse.ok) throw new Error("Attendance could not be loaded.");

      const me = (await meResponse.json()) as { user: User };
      const attendance = (await attendanceResponse.json()) as { items?: Attendance[]; total?: number };
      const profile = profileResponse.ok
        ? (await profileResponse.json()) as { user?: { requiredHours?: number } }
        : null;
      return {
        user: {
        ...me.user,
        requiredHours: profile?.user?.requiredHours ?? 100,
        },
        items: attendance.items ?? [],
        total: attendance.total ?? attendance.items?.length ?? 0,
      };
  }, [page, pageSize, router]);

  React.useEffect(() => {
    let current = true;
    void requestPage()
      .then((data) => {
        if (!current || !data) return;
        setLoadError(null);
        setUser(data.user);
        setItems(data.items);
        setTotal(data.total);
      })
      .catch((error: unknown) => {
        if (!current) return;
        const message = error instanceof Error ? error.message : "Attendance could not be loaded.";
        setLoadError(message);
        toast.error(message);
      })
      .finally(() => {
        if (current) setIsLoading(false);
      });
    return () => { current = false; };
  }, [requestPage]);

  const retry = () => {
    setIsLoading(true);
    setLoadError(null);
    void requestPage()
      .then((data) => {
        if (!data) return;
        setUser(data.user);
        setItems(data.items);
        setTotal(data.total);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Attendance could not be loaded.";
        setLoadError(message);
        toast.error(message);
      })
      .finally(() => setIsLoading(false));
  };

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6" role="status">
        {loadError ? (
          <div className="grid justify-items-center gap-3 text-center" role="alert">
            <p className="text-sm text-destructive">{loadError}</p>
            <button type="button" className="min-h-11 rounded-lg px-3 text-sm font-medium text-primary hover:underline" onClick={retry}>Retry</button>
          </div>
        ) : <p className="text-sm text-muted-foreground">Loading attendance…</p>}
      </main>
    );
  }

  return (
    <AppShell
      user={{ id: user.id, fullName: user.fullName, email: user.email, role: user.role, studentIdNo: user.studentIdNo, section: user.section }}
      title="Attendance"
      subtitle="Record duty and review previous sessions."
    >
      <div className="grid min-w-0 gap-6">
        <SmartDutyClock
          studentId={user.id}
          requiredHours={user.requiredHours ?? 100}
          preOjtCompleted={user.preOjtCompleted}
          showViewAll={false}
        />

        <section aria-labelledby="attendance-history-heading" className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
          <header className="mb-4">
            <h2 id="attendance-history-heading" className="text-base font-semibold">Attendance history</h2>
            <p className="mt-1 text-sm text-muted-foreground">Server-recorded shift times and coordinator review status.</p>
          </header>

          {isLoading ? (
            <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-5 animate-spin" aria-hidden="true" /> Loading records…
            </div>
          ) : loadError ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4" role="alert">
              <p className="text-sm text-destructive">{loadError}</p>
              <button type="button" onClick={retry} className="mt-3 min-h-11 rounded-lg px-3 text-sm font-medium text-primary hover:underline">
                Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No attendance records yet.</p>
          ) : (
            <>
              <div className="divide-y divide-border">
                {items.map((item) => (
                  <article key={item.id} className="grid min-w-0 gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{formatManilaDateTime(item.shiftDate)}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {item.schedule?.label ? item.schedule.label + " · " : ""}
                        {formatManilaDateTime(item.timeIn)}
                        {item.timeOut ? " – " + formatManilaDateTime(item.timeOut) : " · Awaiting Time-Out"}
                      </p>
                    </div>
                    <p className="text-sm tabular-ledger text-muted-foreground">
                      {item.timeOut ? item.recordedHours.toFixed(2) + " hrs recorded" : "In progress"}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={item.status} />
                      {item.isIrregular && <StatusBadge status="IRREGULAR" />}
                    </div>
                  </article>
                ))}
              </div>
              <DataTablePagination
                page={page}
                pageSize={pageSize}
                total={total}
                onPageChange={(nextPage) => { setIsLoading(true); setPage(nextPage); }}
                onPageSizeChange={(size) => { setIsLoading(true); setPageSize(size); setPage(1); }}
              />
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
