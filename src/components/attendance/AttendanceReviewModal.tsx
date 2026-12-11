"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EvidencePreview } from "@/components/shell/EvidencePreview";
import { InlineError } from "@/components/shell/InlineError";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { formatMandaueDate, formatMandaueDateTime } from "@/lib/time";

import { formatMinutesHm, logRecordedMinutes } from "@/lib/hours";

export type AttendanceReviewItem = {
  id: string;
  status: string;
  isIrregular: boolean;
  recordedMinutes?: number;
  recordedHours: number;
  student: { id: string; fullName: string; studentIdNo: string | null };
  photoInKey: string;
  photoOutKey?: string | undefined;
  shiftDate: string;
  timeIn: string;
  timeOut?: string | null;
};

type AttendanceReviewModalProps = {
  open: boolean;
  item: AttendanceReviewItem | null;
  pendingIndex: number;
  pendingCount: number;
  hasMorePages?: boolean;
  busy?: boolean;
  remarks: Record<string, string>;
  remarkError?: string;
  onRemarksChange: (id: string, value: string) => void;
  onOpenChange: (open: boolean) => void;
  onSkip: () => void;
  onApprove: (id: string, autoAdvance: boolean) => void;
  onReject: (id: string, autoAdvance: boolean) => void;
};

const QUICK_REASONS = [
  "Unclear / blurry photo",
  "Off-schedule without approval",
  "Incomplete shift / missing Time-Out",
  "Duplicate Duty Shift",
];

export function AttendanceReviewModal({
  open,
  item,
  pendingIndex,
  pendingCount,
  hasMorePages = false,
  busy = false,
  remarks,
  remarkError,
  onRemarksChange,
  onOpenChange,
  onSkip,
  onApprove,
  onReject,
}: AttendanceReviewModalProps) {
  if (!item) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <AttendanceReviewModalBody
          key={item.id}
          item={item}
          pendingIndex={pendingIndex}
          pendingCount={pendingCount}
          hasMorePages={hasMorePages}
          busy={busy}
          remarks={remarks}
          remarkError={remarkError}
          onRemarksChange={onRemarksChange}
          onSkip={onSkip}
          onApprove={onApprove}
          onReject={onReject}
        />
      )}
    </Dialog>
  );
}

function AttendanceReviewModalBody({
  item,
  pendingIndex,
  pendingCount,
  hasMorePages = false,
  busy = false,
  remarks,
  remarkError,
  onRemarksChange,
  onSkip,
  onApprove,
  onReject,
}: Omit<AttendanceReviewModalProps, "open" | "onOpenChange"> & { item: AttendanceReviewItem }) {
  const [rejectMode, setRejectMode] = React.useState(false);
  const [showNote, setShowNote] = React.useState(false);
  const [autoAdvance, setAutoAdvance] = React.useState(true);
  const remarksRef = React.useRef<HTMLTextAreaElement | null>(null);
  const focusRemarksPendingRef = React.useRef(false);

  const remarksId = `attendance-review-remarks-${item.id}`;
  const remarksValue = remarks[item.id] ?? "";
  const isOpenShift = item.timeOut == null;
  const canSkip = item.status === "PENDING" && (pendingCount > 1 || hasMorePages);
  const showPendingPosition = item.status === "PENDING" && pendingCount > 0;

  React.useEffect(() => {
    if (focusRemarksPendingRef.current && (showNote || rejectMode)) {
      focusRemarksPendingRef.current = false;
      const raf = window.requestAnimationFrame(() => {
        remarksRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [showNote, rejectMode]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "a" && !rejectMode && item.status === "PENDING" && !isOpenShift && !busy) {
        event.preventDefault();
        onApprove(item.id, true);
      } else if (key === "r") {
        event.preventDefault();
        if (rejectMode || showNote) {
          remarksRef.current?.focus();
        } else {
          focusRemarksPendingRef.current = true;
          setShowNote(true);
        }
      } else if (key === "s" && !rejectMode && canSkip && !busy) {
        event.preventDefault();
        onSkip();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, canSkip, isOpenShift, item.id, item.status, onApprove, onSkip, rejectMode, showNote]);

  return (
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto overflow-x-hidden sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Attendance evidence</DialogTitle>
          <DialogDescription>
            {item.student.fullName} · {formatMandaueDate(item.shiftDate)}
            {showPendingPosition ? ` · Pending ${pendingIndex} of ${pendingCount}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-4">
          <div className="grid min-w-0 gap-3 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-3">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Recorded Time In</p>
              <p className="font-mono text-xs font-medium tabular-ledger">{formatMandaueDateTime(item.timeIn)}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Recorded Time Out</p>
              <p className="font-mono text-xs font-medium tabular-ledger">
                {item.timeOut ? formatMandaueDateTime(item.timeOut) : "Open shift"}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Recorded Duration</p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span className="whitespace-nowrap font-mono text-xs font-semibold tabular-ledger">
                  {formatMinutesHm(logRecordedMinutes(item))}
                </span>
                <StatusBadge status={item.isIrregular ? "IRREGULAR" : item.status} />
              </div>
            </div>
          </div>

          {rejectMode ? (
            <section aria-labelledby="reject-attendance-heading" className="space-y-3">
              <h3 id="reject-attendance-heading" className="text-base font-semibold">Reject attendance</h3>
              <div className="flex flex-wrap gap-2" aria-label="Common rejection reasons">
                {QUICK_REASONS.map((reason) => (
                  <Button
                    key={reason}
                    type="button"
                    variant="outline"
                    className="min-h-11 rounded-full px-3 text-xs"
                    onClick={() => onRemarksChange(item.id, reason)}
                  >
                    {reason}
                  </Button>
                ))}
              </div>
              <div className="space-y-2">
                <Label htmlFor={remarksId}>Review remarks</Label>
                <Textarea
                  ref={remarksRef}
                  id={remarksId}
                  rows={3}
                  placeholder="Explain why this attendance record is being rejected."
                  value={remarksValue}
                  onChange={(event) => onRemarksChange(item.id, event.target.value)}
                  aria-invalid={Boolean(remarkError)}
                  aria-describedby={remarkError ? `${remarksId}-error` : undefined}
                  autoFocus
                />
                {remarkError && <InlineError message={remarkError} id={`${remarksId}-error`} />}
              </div>
            </section>
          ) : (
            <>
              <div className="grid min-w-0 gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-2">
                  <p className="text-sm font-medium">Time-In Photo</p>
                  <EvidencePreview
                    fileKey={item.photoInKey}
                    alt={`Time-In evidence for ${item.student.fullName}`}
                    emptyLabel="No Time-In photo recorded"
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <p className="text-sm font-medium">Time-Out Photo</p>
                  <EvidencePreview
                    fileKey={item.photoOutKey}
                    alt={`Time-Out evidence for ${item.student.fullName}`}
                    emptyLabel="No Time-Out photo recorded yet"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 px-2"
                  aria-expanded={showNote}
                  aria-controls={remarksId}
                  onClick={() => setShowNote((shown) => !shown)}
                >
                  {showNote ? "− Hide review note" : "+ Add review note (optional)"}
                </Button>
                {showNote && (
                  <div className="space-y-2">
                    <Label htmlFor={remarksId}>Review remarks</Label>
                    <Textarea
                      ref={remarksRef}
                      id={remarksId}
                      rows={3}
                      placeholder="Optional note for this review."
                      value={remarksValue}
                      onChange={(event) => onRemarksChange(item.id, event.target.value)}
                      aria-invalid={Boolean(remarkError)}
                      aria-describedby={remarkError ? `${remarksId}-error` : undefined}
                    />
                    {remarkError && <InlineError message={remarkError} id={`${remarksId}-error`} />}
                  </div>
                )}
              </div>

              {item.status === "PENDING" && isOpenShift && (
                <p role="status" className="rounded-lg border border-border bg-warning-fill px-3 py-2 text-xs text-warning">
                  Open Duty Shift (missing Time-Out) cannot be approved until Time-Out is recorded or corrected.
                </p>
              )}

              {item.status === "PENDING" && (pendingCount > 1 || hasMorePages) && (
                <div className="flex min-h-11 items-center gap-2">
                  <Checkbox
                    id={`auto-advance-${item.id}`}
                    checked={autoAdvance}
                    onCheckedChange={(checked) => setAutoAdvance(checked === true)}
                  />
                  <Label htmlFor={`auto-advance-${item.id}`}>Automatically open next record</Label>
                </div>
              )}

              {item.status === "PENDING" && (
                <p className="text-xs text-muted-foreground">
                  Shortcuts: <kbd className="rounded border border-border bg-muted px-1 font-mono">A</kbd> Approve &amp; Next ·{" "}
                  <kbd className="rounded border border-border bg-muted px-1 font-mono">R</kbd> Focus remarks ·{" "}
                  <kbd className="rounded border border-border bg-muted px-1 font-mono">S</kbd> Skip
                </p>
              )}
            </>
          )}
        </div>

        {rejectMode ? (
          <DialogFooter className="sticky bottom-0 z-10 -mx-6 -mb-6 mt-2 flex-col-reverse border-t border-border bg-background px-6 pb-6 pt-3 sm:flex-row sm:justify-between">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setRejectMode(false)}>
              Back to review
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={busy}
              onClick={() => onReject(item.id, autoAdvance && (pendingCount > 1 || hasMorePages))}
            >
              Confirm rejection
            </Button>
          </DialogFooter>
        ) : (
          <DialogFooter className="sticky bottom-0 z-10 -mx-6 -mb-6 mt-2 flex-col-reverse border-t border-border bg-background px-6 pb-6 pt-3 sm:flex-row sm:justify-between">
            <div>
              {canSkip && (
                <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onSkip}>Skip</Button>
              )}
            </div>
            {item.status === "PENDING" && (
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => setRejectMode(true)}
                >
                  Reject
                </Button>
                <Button
                  type="button"
                  className="min-h-11"
                  disabled={isOpenShift || busy}
                  title={isOpenShift ? "Open Duty Shift cannot be approved without Time-Out" : undefined}
                  onClick={() => onApprove(item.id, autoAdvance && (pendingCount > 1 || hasMorePages))}
                >
                  Approve
                </Button>
              </div>
            )}
          </DialogFooter>
        )}
      </DialogContent>
  );
}
