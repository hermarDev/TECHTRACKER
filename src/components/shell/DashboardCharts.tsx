import * as React from "react";
import Link from "next/link";
import { cn } from "cn";
import { EmptyState } from "@/components/shell/EmptyState";

export type DailyActivity = {
  date: string;
  completed: number;
  open: number;
  hours: number;
};

type MiniBarChartProps = {
  data?: DailyActivity[] | null;
  metric: "completed" | "open" | "hours";
  label: string;
  compareOpen?: boolean;
};

function safeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function dayLabel(date: string): string {
  const parsed = new Date(`${date}T12:00:00+08:00`);
  return Number.isNaN(parsed.getTime())
    ? date
    : new Intl.DateTimeFormat("en", { weekday: "short", timeZone: "Asia/Manila" }).format(parsed);
}

export function MiniBarChart({ data, metric, label, compareOpen = false }: MiniBarChartProps) {
  const rows = Array.isArray(data) ? data.slice(-7) : [];
  const maximum = rows.reduce((max, row) => Math.max(max, safeNumber(row?.[metric]), ...(compareOpen ? [safeNumber(row?.open)] : [])), 0);

  if (rows.length === 0 || maximum === 0) {
    return <EmptyState kind="empty" title="No activity recorded" description="Activity will appear here when records are available." />;
  }

  const summary = rows.map((row) => `${dayLabel(row.date)}: ${safeNumber(row[metric])} ${metric}${compareOpen ? `, ${safeNumber(row.open)} open` : ""}`).join("; ");
  return (
    <div className="min-w-0" role="img" aria-label={`${label}. ${summary}`}>
      <div aria-hidden="true" className="grid min-h-44 grid-cols-7 items-end gap-1 border-b border-border px-1 pt-4 sm:gap-2">
        {rows.map((row) => {
          const value = safeNumber(row?.[metric]);
          const height = value === 0 ? 0 : Math.max(4, Math.round((value / maximum) * 100));
          return (
            <div key={row.date} className="flex h-full min-w-0 flex-col items-center justify-end gap-2">
              <span className="max-w-full text-center font-mono text-[11px] wrap-anywhere tabular-ledger text-muted-foreground">{compareOpen ? `${value}/${safeNumber(row.open)}` : value}</span>
              <div className="flex h-24 w-full max-w-10 items-end justify-center gap-1">
                <div className="w-1/2 rounded-t-md bg-primary" style={{ height: `${height}%` }} />
                {compareOpen && <div className="w-1/2 rounded-t-md bg-warning" style={{ height: `${safeNumber(row.open) === 0 ? 0 : Math.max(4, Math.round((safeNumber(row.open) / maximum) * 100))}%` }} />}
              </div>
              <span className="pb-2 text-[11px] text-muted-foreground">{dayLabel(row.date)}</span>
            </div>
          );
        })}
      </div>
      {compareOpen && <div aria-hidden="true" className="mt-2 flex flex-wrap gap-4 text-xs text-muted-foreground"><span className="inline-flex items-center gap-2"><span className="size-2 rounded-sm bg-primary" />Completed</span><span className="inline-flex items-center gap-2"><span className="size-2 rounded-sm bg-warning" />Open</span></div>}
      <p className="sr-only">{summary}</p>
    </div>
  );
}

export type OutcomeSegment = {
  label: string;
  value: number;
  tone?: "primary" | "success" | "warning" | "destructive";
  href?: string;
  onClick?: () => void;
};

type OutcomeProgressBarProps = {
  label: string;
  segments?: OutcomeSegment[] | null;
  progress?: number;
  target?: number;
  progressLabel?: string;
  detail?: string;
  href?: string;
  onClick?: () => void;
  className?: string;
};

const TONE_CLASSES: Record<NonNullable<OutcomeSegment["tone"]>, string> = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

function SegmentLabel({ segment, percent }: { segment: OutcomeSegment; percent: number }) {
  const content = <><span>{segment.label}</span><span className="font-mono tabular-ledger">{safeNumber(segment.value)} <span className="text-muted-foreground">({percent}%)</span></span></>;
  const className = "flex min-h-11 min-w-0 items-center justify-between gap-3 rounded-md px-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  if (segment.href) return <Link href={segment.href} className={cn(className, "hover:bg-muted")}>{content}</Link>;
  if (segment.onClick) return <button type="button" onClick={segment.onClick} className={cn(className, "w-full hover:bg-muted")}>{content}</button>;
  return <div className={className}>{content}</div>;
}

export function OutcomeProgressBar({
  label,
  segments,
  progress,
  target,
  progressLabel,
  detail,
  href,
  onClick,
  className,
}: OutcomeProgressBarProps) {
  const safeSegments = Array.isArray(segments) ? segments.map((segment) => ({ ...segment, value: safeNumber(segment.value) })) : [];
  const total = safeSegments.reduce((sum, segment) => sum + segment.value, 0);
  const safeProgress = safeNumber(progress);
  const safeTarget = safeNumber(target);
  const progressPercent = safeTarget > 0 ? Math.min(100, Math.round((safeProgress / safeTarget) * 100)) : 0;
  const interactiveSegments = !href && !onClick;
  const row = (
    <div className={cn("min-w-0 rounded-lg border border-border bg-card p-3", (href || onClick) && "transition-colors hover:bg-muted/50", className)}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 break-words text-sm font-medium">{label}</span>
        {(safeTarget > 0 || progressLabel) && (
          <span className="shrink-0 font-mono text-xs tabular-ledger text-muted-foreground">
            {progressLabel ?? `${safeProgress.toFixed(safeProgress % 1 ? 1 : 0)} / ${safeTarget}`}
          </span>
        )}
      </div>
      {safeTarget > 0 && (
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={`${label} progress`} aria-valuemin={0} aria-valuemax={safeTarget} aria-valuenow={Math.min(safeProgress, safeTarget)}>
          <div className="h-full bg-primary" style={{ width: `${progressPercent}%` }} />
        </div>
      )}
      {safeSegments.length > 0 && (
        <>
          <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${safeSegments.map((segment) => `${segment.label} ${segment.value}`).join(", ")}`}>
            {safeSegments.map((segment) => (
              <span key={segment.label} className={cn("h-full", TONE_CLASSES[segment.tone ?? "primary"])} style={{ width: `${total ? (segment.value / total) * 100 : 0}%` }} />
            ))}
          </div>
          <div className="mt-2 grid gap-1 sm:grid-cols-2">
            {safeSegments.map((segment) => (
              <SegmentLabel
                key={segment.label}
                segment={interactiveSegments ? segment : { ...segment, href: undefined, onClick: undefined }}
                percent={total ? Math.round((segment.value / total) * 100) : 0}
              />
            ))}
          </div>
        </>
      )}
      {detail && <p className="mt-2 break-words text-xs text-muted-foreground">{detail}</p>}
    </div>
  );
  if (href) return <Link href={href} className="block min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{row}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className="block min-h-11 w-full min-w-0 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{row}</button>;
  return row;
}
