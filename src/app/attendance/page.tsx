"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { SmartDutyClock } from "@/components/attendance/SmartDutyClock";
import { buttonVariants } from "@/components/ui/button";
import { preOjtRecordHref } from "@/lib/pre-ojt-records";
import { formatMandaueDate, formatMandaueDateTime } from "@/lib/time";
import { toast } from "sonner";
import { useWorkspaceSession } from "@/lib/workspace-session";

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
import { formatMinutesHm, logRecordedMinutes } from "@/lib/hours";

type Attendance = {
  id: string;
  status: string;
  shiftDate: string;
  timeIn: string;
  timeOut?: string | null;
  recordedMinutes?: number;
  creditedMinutes?: number;
  recordedHours: number;
  creditedHours: number;
  isIrregular: boolean;
  schedule?: { label: string } | null;
};
type AttendancePageData = { user: User; items: Attendance[]; total: number };

export default function AttendancePage() {
  const router = useRouter();
  const { user: sessionUser, error: sessionError } = useWorkspaceSession();
  const [user, setUser] = React.useState<User | null>(null);
  const [items, setItems] = React.useState<Attendance[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [isLoadingState, setIsLoading] = React.useState(true);
  const [localLoadError, setLoadError] = React.useState<string | null>(null);
  const isLoading = isLoadingState && !sessionError;
  const loadError = localLoadError ?? sessionError;

  const requestPage = React.useCallback(async (): Promise<AttendancePageData | null> => {
      if (!sessionUser) return null;
      const [attendanceResponse, profileResponse] = await Promise.all([
        fetch("/api/attendance?page=" + page + "&pageSize=" + pageSize),
        fetch("/api/profile"),
      ]);
      if (attendanceResponse.status === 401) {
        router.replace("/login");
        return null;
      }
      if (!attendanceResponse.ok) throw new Error("Attendance could not be loaded.");

      const attendance = (await attendanceResponse.json()) as { items?: Attendance[]; total?: number };
      const profile = profileResponse.ok
        ? (await profileResponse.json()) as { user?: { requiredHours?: number } }
        : null;
      return {
        user: {
          ...(sessionUser as User),
          requiredHours: profile?.user?.requiredHours ?? sessionUser.requiredHours ?? 100,
        },
        items: attendance.items ?? [],
        total: attendance.total ?? attendance.items?.length ?? 0,
      };
  }, [page, pageSize, router, sessionUser]);

  React.useEffect(() => {
    if (!sessionUser) return;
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
  }, [requestPage, sessionUser]);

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
          variant="compact"
          sessionCount={total}
        />

        <SectionCard
          title="Attendance history"
          description="Server-recorded shift times and Technical Staff review status."
          contentClassName="space-y-4"
          action={<Link href={preOjtRecordHref("daily-time-record")} className={buttonVariants({ variant: "outline", className: "min-h-11" })}>Daily Time Record</Link>}
        >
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
          ) : (
            <>
              <ResponsiveTable
                caption="Attendance records"
                rows={items}
                getRowKey={(item) => item.id}
                columns={[
                  {
                    key: "shift",
                    header: "Shift",
                    mobileLabel: "Shift",
                    rowHeader: true,
                    render: (item) => (
                      <div className="min-w-0">
                        <p className="font-medium">{formatMandaueDate(item.shiftDate)}</p>
                        {item.schedule?.label && <p className="text-xs text-muted-foreground">{item.schedule.label}</p>}
                      </div>
                    ),
                  },
                  {
                    key: "time",
                    header: "Time in / out",
                    mobileLabel: "Time in / out",
                    render: (item) => (
                      <span className="text-xs text-muted-foreground">
                        {formatMandaueDateTime(item.timeIn)}
                        {item.timeOut ? " – " + formatMandaueDateTime(item.timeOut) : " · Awaiting Time-Out"}
                      </span>
                    ),
                  },
                  {
                    key: "recordedHours",
                    header: "Recorded hours",
                    mobileLabel: "Recorded",
                    render: (item) => (
                      <span className="text-sm tabular-ledger text-muted-foreground">
                        {item.timeOut ? formatMinutesHm(logRecordedMinutes(item)) + " recorded" : "In progress"}
                      </span>
                    ),
                  },
                  {
                    key: "status",
                    header: "Review status",
                    mobileLabel: "Status",
                    render: (item) => (
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={item.status} />
                        {item.isIrregular && <StatusBadge status="IRREGULAR" />}
                      </div>
                    ),
                  },
                ]}
                emptyState={
                  <EmptyState
                    kind="empty"
                    title="No attendance records yet"
                    description="Server-recorded duty shifts will appear here."
                  />
                }
              />
              {items.length > 0 && (
                <DataTablePagination
                  page={page}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={(nextPage) => { setIsLoading(true); setPage(nextPage); }}
                  onPageSizeChange={(size) => { setIsLoading(true); setPageSize(size); setPage(1); }}
                />
              )}
            </>
          )}
        </SectionCard>
      </div>
    </AppShell>
  );
}
