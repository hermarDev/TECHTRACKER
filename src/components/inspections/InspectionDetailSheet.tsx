"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleAlert,
  FileDown,
  FileText,
  ImageOff,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { formatMandaueDateTime } from "@/lib/time";
import { CONDITION_LABELS, type Condition, summarizeInspectionFindings } from "./types";

export interface InspectionDetailItem {
  id: string;
  unitId: string;
  unitCode: string;
  condition: string;
  remarks: string | null;
  photoKey: string | null;
  photoUrl: string | null;
}

export interface InspectionDetail {
  id: string;
  roomId: string;
  inspectorId: string;
  status: string;
  summaryNote: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  createdAt: string;
  canReview: boolean;
  room: { id: string; name: string; building: string };
  inspector: { id: string; fullName: string; email: string };
  reviewedBy: { id: string; fullName: string } | null;
  items: InspectionDetailItem[];
}

export interface InspectionDetailSheetProps {
  inspectionId: string | null;
  onClose: () => void;
  onReviewed: () => void;
}

function conditionBadgeVariant(condition: string): "destructive" | "secondary" | "outline" {
  if (condition === "NEEDS_REPAIR") return "destructive";
  if (condition === "NEEDS_MAINTENANCE") return "secondary";
  return "outline";
}

function conditionLabel(condition: string): string {
  if (condition in CONDITION_LABELS) {
    return CONDITION_LABELS[condition as Condition];
  }
  return condition;
}

export function InspectionDetailSheet({
  inspectionId,
  onClose,
  onReviewed,
}: InspectionDetailSheetProps) {
  const router = useRouter();
  const [detail, setDetail] = React.useState<InspectionDetail | null>(null);
  const [loadedId, setLoadedId] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reviewError, setReviewError] = React.useState<string | null>(null);
  const [submittingReview, setSubmittingReview] = React.useState(false);
  const [unitScope, setUnitScope] = React.useState<"ALL" | "FLAGGED">("ALL");
  const [brokenImages, setBrokenImages] = React.useState<Record<string, boolean>>({});
  const [lightboxItem, setLightboxItem] = React.useState<{
    inspectionId: string;
    unitCode: string;
    photoUrl: string;
  } | null>(null);
  const photoTriggerRef = React.useRef<HTMLButtonElement>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  if (lightboxItem && lightboxItem.inspectionId !== inspectionId) {
    setLightboxItem(null);
  }

  const loading = Boolean(inspectionId) && loadedId !== inspectionId;

  const fetchDetail = React.useCallback(
    async (id: string, isCancelled?: () => boolean) => {
      try {
        const res = await fetch(`/api/inspections/${encodeURIComponent(id)}`);
        if (isCancelled?.()) return;
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (res.status === 403) {
          setLoadError("You do not have permission to view this inspection.");
          setDetail(null);
          setLoadedId(id);
          return;
        }
        if (res.status === 404) {
          setLoadError("This inspection could not be found.");
          setDetail(null);
          setLoadedId(id);
          return;
        }
        if (!res.ok) {
          throw new Error("Could not load inspection details.");
        }
        const body = (await res.json()) as { inspection: InspectionDetail };
        if (isCancelled?.()) return;
        setDetail(body.inspection);
        setLoadError(null);
        setReviewError(null);
        setBrokenImages({});
        setUnitScope("ALL");
        setLoadedId(id);
      } catch (err) {
        if (isCancelled?.()) return;
        setLoadError(err instanceof Error ? err.message : "Could not load inspection details.");
        setLoadedId(id);
      }
    },
    [router],
  );

  React.useEffect(() => {
    if (!inspectionId) return;
    let cancelled = false;
    fetch(`/api/inspections/${encodeURIComponent(inspectionId)}`)
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (res.status === 403) {
          setLoadError("You do not have permission to view this inspection.");
          setDetail(null);
          setLoadedId(inspectionId);
          return;
        }
        if (res.status === 404) {
          setLoadError("This inspection could not be found.");
          setDetail(null);
          setLoadedId(inspectionId);
          return;
        }
        if (!res.ok) {
          throw new Error("Could not load inspection details.");
        }
        const body = (await res.json()) as { inspection: InspectionDetail };
        if (cancelled) return;
        setDetail(body.inspection);
        setLoadError(null);
        setReviewError(null);
        setBrokenImages({});
        setUnitScope("ALL");
        setLoadedId(inspectionId);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Could not load inspection details.");
        setLoadedId(inspectionId);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectionId, reloadNonce, router]);

  const handleMarkReviewed = async () => {
    if (!detail) return;
    setSubmittingReview(true);
    setReviewError(null);
    try {
      const res = await fetch(`/api/inspections/${encodeURIComponent(detail.id)}/review`, {
        method: "POST",
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const body = (await res.json()) as { error?: string };
      if (res.status === 409) {
        toast.info(body.error ?? "This inspection was already reviewed.");
        await fetchDetail(detail.id);
        onReviewed();
        return;
      }
      if (!res.ok) {
        setReviewError(body.error ?? "Review could not be recorded.");
        return;
      }
      toast.success("Inspection marked as Reviewed.");
      await fetchDetail(detail.id);
      onReviewed();
    } catch {
      setReviewError("Review could not be recorded. Check your connection and retry.");
    } finally {
      setSubmittingReview(false);
    }
  };

  const summary = detail ? summarizeInspectionFindings(detail.items) : null;
  const visibleItems = detail
    ? unitScope === "FLAGGED"
      ? detail.items.filter((item) => item.condition !== "FUNCTIONING")
      : detail.items
    : [];

  return (
    <Sheet open={inspectionId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="border-b border-border pr-12">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <SheetTitle className="truncate">
                {detail ? detail.room.name : "Inspection details"}
              </SheetTitle>
              <SheetDescription>
                {detail
                  ? `${detail.room.building} · Inspected by ${detail.inspector.fullName} · ${formatMandaueDateTime(detail.createdAt)}`
                  : "Loading submitted workstation evidence…"}
              </SheetDescription>
            </div>
            {detail && (
              <div className="flex items-center gap-2">
                <StatusBadge status={detail.status} />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 sm:min-h-9"
                        aria-label={`Export inspection for ${detail.room.name}`}
                      />
                    }
                  >
                    <FileDown className="size-4" aria-hidden="true" />
                    Export
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      className="min-h-11"
                      render={<a href={`/api/inspections/${detail.id}/export?format=csv`} download />}
                    >
                      <FileDown className="size-4" aria-hidden="true" />
                      CSV
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="min-h-11"
                      render={<a href={`/api/inspections/${detail.id}/export?format=pdf`} download />}
                    >
                      <FileText className="size-4" aria-hidden="true" />
                      PDF
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
        </SheetHeader>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {loading ? (
            <p className="py-12 text-center text-sm text-muted-foreground" role="status">
              Loading inspection evidence…
            </p>
          ) : loadError ? (
            <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
              <CircleAlert className="size-4" />
              <AlertTitle>Unable to load inspection</AlertTitle>
              <AlertDescription className="mt-1 space-y-3">
                <p>{loadError}</p>
                {inspectionId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => {
                      setLoadedId(null);
                      setReloadNonce((n) => n + 1);
                    }}
                  >
                    Retry
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          ) : detail && summary ? (
            <>
              {detail.status === "REVIEWED" && (
                <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                  Reviewed by{" "}
                  <span className="font-medium text-foreground">
                    {detail.reviewedBy?.fullName ?? "Technical Staff"}
                  </span>
                  {detail.reviewedAt ? ` · ${formatMandaueDateTime(detail.reviewedAt)}` : ""}
                </div>
              )}

              {reviewError && (
                <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                  <CircleAlert className="size-4" />
                  <AlertTitle>Review not recorded</AlertTitle>
                  <AlertDescription>{reviewError}</AlertDescription>
                </Alert>
              )}

              {summary.total === 0 ? (
                <Alert className="border-warning-surface/50 bg-warning-surface/10 text-warning">
                  <CircleAlert className="size-4" />
                  <AlertTitle>No unit records in this submission</AlertTitle>
                  <AlertDescription>
                    This audit was recorded without any workstation rows. Verify with the inspector before marking it reviewed.
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
                    <p className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">Repair</p>
                    <p className="mt-0.5 text-base font-semibold tabular-ledger text-foreground">{summary.repair}</p>
                  </div>
                  <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
                    <p className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">Maintenance</p>
                    <p className="mt-0.5 text-base font-semibold tabular-ledger text-foreground">{summary.maintenance}</p>
                  </div>
                  <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
                    <p className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">Functioning</p>
                    <p className="mt-0.5 text-base font-semibold tabular-ledger text-foreground">{summary.functioning}</p>
                  </div>
                  <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
                    <p className="truncate text-[11px] uppercase tracking-wide text-muted-foreground">Photos</p>
                    <p className="mt-0.5 text-base font-semibold tabular-ledger text-foreground">{summary.photos}</p>
                  </div>
                </div>
              )}

              {detail.summaryNote && detail.summaryNote.trim().length > 0 && (
                <div className="rounded-lg border border-border bg-muted/20 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Summary note
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">
                    {detail.summaryNote}
                  </p>
                </div>
              )}

              {detail.items.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Workstations ({visibleItems.length})
                    </h3>
                    {summary.flagged > 0 && summary.functioning > 0 && (
                      <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1" role="group" aria-label="Filter workstations">
                        <Button
                          type="button"
                          size="sm"
                          variant={unitScope === "ALL" ? "secondary" : "ghost"}
                          className="min-h-11 px-3 text-xs sm:min-h-8"
                          onClick={() => setUnitScope("ALL")}
                        >
                          All ({summary.total})
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={unitScope === "FLAGGED" ? "secondary" : "ghost"}
                          className="min-h-11 px-3 text-xs sm:min-h-8"
                          onClick={() => setUnitScope("FLAGGED")}
                        >
                          Flagged ({summary.flagged})
                        </Button>
                      </div>
                    )}
                  </div>

                  <ul className="space-y-2">
                    {visibleItems.map((item) => {
                      const isFlagged = item.condition !== "FUNCTIONING";
                      const imageFailed = Boolean(brokenImages[item.id]);
                      const { photoUrl, unitCode } = item;
                      return (
                        <li
                          key={item.id}
                          className={`rounded-lg border p-3 ${
                            isFlagged
                              ? "border-warning-surface/40 bg-warning-surface/5"
                              : "border-border bg-card"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-sm font-semibold tabular-ledger text-foreground">
                              {item.unitCode}
                            </span>
                            <Badge variant={conditionBadgeVariant(item.condition)}>
                              {conditionLabel(item.condition)}
                            </Badge>
                          </div>

                          {item.remarks && item.remarks.trim().length > 0 ? (
                            <p className="mt-1.5 whitespace-pre-wrap text-xs text-muted-foreground">
                              {item.remarks}
                            </p>
                          ) : isFlagged ? (
                            <p className="mt-1.5 text-xs italic text-muted-foreground">
                              No remarks recorded.
                            </p>
                          ) : null}

                          {item.photoUrl && (
                            <div className="mt-2.5">
                              {imageFailed ? (
                                <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
                                  <ImageOff className="size-3.5" aria-hidden="true" />
                                  Photo unavailable
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`View photo for ${unitCode}`}
                                  onClick={(event) => {
                                    if (!inspectionId || !photoUrl) return;
                                    photoTriggerRef.current = event.currentTarget;
                                    setLightboxItem({ inspectionId, unitCode, photoUrl });
                                  }}
                                  className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-background px-1.5 pr-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={item.photoUrl}
                                    alt=""
                                    loading="lazy"
                                    onError={() =>
                                      setBrokenImages((prev) => ({ ...prev, [item.id]: true }))
                                    }
                                    className="size-10 shrink-0 rounded object-cover"
                                  />
                                  View photo
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          ) : null}
        </div>

        {detail && detail.canReview && detail.status === "SUBMITTED" && (
          <SheetFooter className="border-t border-border bg-card">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={submittingReview || loading}
              onClick={() => void handleMarkReviewed()}
            >
              <CheckCircle2 className="size-4" aria-hidden="true" />
              {submittingReview ? "Marking as reviewed…" : "Mark as reviewed"}
            </Button>
          </SheetFooter>
        )}
        <Dialog open={lightboxItem !== null} onOpenChange={(open) => { if (!open) setLightboxItem(null); }}>
          <DialogContent
            className="sm:max-w-3xl max-h-[90dvh] overflow-y-auto overscroll-contain"
            finalFocus={photoTriggerRef}
            showCloseButton={false}
          >
            <DialogHeader>
              <DialogTitle>Evidence photo · {lightboxItem?.unitCode}</DialogTitle>
            </DialogHeader>
            {lightboxItem && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={lightboxItem.photoUrl}
                alt={`Evidence photo for ${lightboxItem.unitCode}`}
                className="max-h-[70dvh] w-full rounded-lg border border-border bg-muted/30 object-contain"
              />
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" className="min-h-11" />}>
                Close
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}
