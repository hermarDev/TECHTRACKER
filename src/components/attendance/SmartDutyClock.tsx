"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  Camera,
  CameraOff,
  CheckCircle2,
  ChevronRight,
  FlipHorizontal2,
  Loader2,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { computeHoursProgress } from "@/lib/hours";
import { formatMandaueDate, formatMandaueDateTime, formatMandaueTime, formatShiftRange } from "@/lib/time";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button, buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type PunchAction = "TIME_IN" | "TIME_OUT";
type Schedule = {
  id: string;
  label: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  batchId: string;
};
type OpenSession = {
  id: string;
  scheduleId: string | null;
  timeIn: string;
  shiftDate: string;
};
type CurrentDuty = {
  serverTime: string;
  shiftDate: string;
  openSession: OpenSession | null;
  schedules: Schedule[];
  completedScheduleIds?: string[];
  creditedHours?: number;
  pendingHours?: number;
  allTasksAccepted?: boolean;
  canTimeIn: boolean;
  canTimeOut: boolean;
  warning: string | null;
};
type AttendanceRecord = {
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
type PunchReceipt = {
  id: string;
  action: PunchAction;
  confirmedAt: string;
};
type ApiPage<T> = {
  items?: T[];
  total?: number;
  pageSize?: number;
};
type ClockLoadResults = [
  PromiseSettledResult<CurrentDuty>,
  PromiseSettledResult<AttendanceRecord[]>,
];

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ACCEPTED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const COMPACT_DATE_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  dateStyle: "medium",
});

export interface SmartDutyClockProps {
  studentId: string;
  requiredHours?: number;
  preOjtCompleted?: boolean;
  showViewAll?: boolean;
  showRecentAttendance?: boolean;
  variant?: "default" | "compact";
  sessionCount?: number;
}

async function fetchAttendanceRecords(): Promise<AttendanceRecord[]> {
  const response = await fetch("/api/attendance?page=1&pageSize=15");
  if (!response.ok) throw new Error("Attendance history is unavailable.");
  const data = (await response.json()) as ApiPage<AttendanceRecord>;
  return data.items ?? [];
}

function scheduleMinutes(value: string) {
  const parts = value.split(":");
  return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
}

function manilaMinutes(serverTime: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(serverTime));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function isWithinSchedule(serverTime: string, schedule: Schedule) {
  const minute = manilaMinutes(serverTime);
  const start = scheduleMinutes(schedule.startTime) - schedule.graceMinutes;
  const end = scheduleMinutes(schedule.endTime) + schedule.graceMinutes;
  return start <= minute && minute <= end;
}

async function reencodePhoto(file: File) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1920 / image.width);
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);

  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Photo could not be prepared.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    for (const type of ["image/webp", "image/jpeg"] as const) {
      for (const quality of [0.82, 0.68, 0.54]) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
        if (!blob || blob.type !== type) break;
        if (blob.size <= MAX_PHOTO_BYTES) {
          const extension = type === "image/webp" ? "webp" : "jpg";
          return new File([blob], "attendance-evidence." + extension, { type });
        }
      }
    }

    throw new Error("Photo must be no larger than 5 MB after processing.");
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return [hours, minutes, remainder].map((value) => String(value).padStart(2, "0")).join(":");
}

function formatCompactMandaueDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : COMPACT_DATE_FORMATTER.format(date);
}

function manilaDateKey(value: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

export function SmartDutyClock({
  studentId,
  requiredHours = 100,
  preOjtCompleted = false,
  showViewAll = true,
  showRecentAttendance = true,
  variant = "default",
  sessionCount,
}: SmartDutyClockProps) {
  const [duty, setDuty] = React.useState<CurrentDuty | null>(null);
  const [records, setRecords] = React.useState<AttendanceRecord[]>([]);
  const [progressReady, setProgressReady] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [dutyFresh, setDutyFresh] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [progressError, setProgressError] = React.useState<string | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [photoError, setPhotoError] = React.useState<string | null>(null);
  const [cameraError, setCameraError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [captureOpen, setCaptureOpen] = React.useState(false);
  const [captureAction, setCaptureAction] = React.useState<PunchAction>("TIME_IN");
  const [cameraStream, setCameraStream] = React.useState<MediaStream | null>(null);
  const [cameraStarting, setCameraStarting] = React.useState(false);
  const [cameraReady, setCameraReady] = React.useState(false);
  const [mirrorCamera, setMirrorCamera] = React.useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("techtracker-camera-mirror") === "true";
    } catch {
      return false;
    }
  });
  const [photoFile, setPhotoFile] = React.useState<File | null>(null);
  const [receipt, setReceipt] = React.useState<PunchReceipt | null>(null);
  const [scheduleDialogOpen, setScheduleDialogOpen] = React.useState(false);
  const [manualScheduleId, setManualScheduleId] = React.useState<string | null>(null);
  const [serverSnapshot, setServerSnapshot] = React.useState<{ timestamp: number; receivedAt: number } | null>(null);
  const [tick, setTick] = React.useState(0);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const photoInputRef = React.useRef<HTMLInputElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const cameraRequestRef = React.useRef(0);
  const captureOpenRef = React.useRef(false);
  const submitLockRef = React.useRef(false);

  const stopCamera = React.useCallback(() => {
    cameraRequestRef.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraStream(null);
    setCameraStarting(false);
    setCameraReady(false);
  }, []);

  const fetchCurrentDuty = React.useCallback(async () => {
    const response = await fetch("/api/attendance/current-duty", { cache: "no-store" });
    if (!response.ok) throw new Error("Current duty status could not be checked.");
    return (await response.json()) as CurrentDuty;
  }, []);

  const requestClockData = React.useCallback(async (): Promise<ClockLoadResults> => {
    return await Promise.allSettled([
      fetchCurrentDuty(),
      fetchAttendanceRecords(),
    ] as const);
  }, [fetchCurrentDuty]);

  const applyClockData = React.useCallback((results: ClockLoadResults) => {
    const [dutyResult, recordsResult] = results;
    const progressErrors: string[] = [];
    if (recordsResult.status === "fulfilled") setRecords(recordsResult.value);
    else progressErrors.push("Attendance history could not be checked.");
    if (dutyResult.status === "fulfilled") {
      const currentDuty = dutyResult.value;
      setDuty(currentDuty);
      setServerSnapshot({ timestamp: Date.parse(currentDuty.serverTime), receivedAt: Date.now() });
      setDutyFresh(true);
      setLoadError(null);
      if (
        typeof currentDuty.creditedHours !== "number" ||
        typeof currentDuty.pendingHours !== "number" ||
        typeof currentDuty.allTasksAccepted !== "boolean"
      ) {
        progressErrors.push("Attendance and task totals could not be checked.");
      }
    } else {
      setDutyFresh(false);
      setLoadError(dutyResult.reason instanceof Error ? dutyResult.reason.message : "Current duty is unavailable.");
      progressErrors.push("Attendance and task totals could not be checked.");
    }
    setProgressReady(progressErrors.length === 0);
    setProgressError(progressErrors.length ? progressErrors.join(" ") + " Refresh before relying on accreditation status." : null);

    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  const loadData = React.useCallback(async () => {
    applyClockData(await requestClockData());
  }, [applyClockData, requestClockData]);

  React.useEffect(() => {
    let current = true;
    void requestClockData().then((results) => {
      if (current) applyClockData(results);
    });
    return () => { current = false; };
  }, [applyClockData, requestClockData]);

  React.useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  React.useEffect(() => () => {
    captureOpenRef.current = false;
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  React.useEffect(() => {
    if (!cameraStream || !videoRef.current) return;
    videoRef.current.srcObject = cameraStream;
    void videoRef.current.play().catch(() => {
      setCameraReady(false);
      setCameraError("Camera preview could not start. Retry or upload a photo instead.");
    });
  }, [cameraStream]);

  const serverNow = serverSnapshot
    ? serverSnapshot.timestamp + Math.max(0, tick - serverSnapshot.receivedAt)
    : null;
  const eligibilityTime = serverNow === null ? duty?.serverTime : new Date(serverNow).toISOString();
  const eligibleSchedules = duty?.schedules.filter((schedule) => isWithinSchedule(eligibilityTime ?? duty.serverTime, schedule)) ?? [];
  const selectedSchedule = duty?.schedules.find((schedule) => schedule.id === manualScheduleId)
    ?? (eligibleSchedules.length === 1 ? eligibleSchedules[0] : null)
    ?? (duty?.schedules.length === 1 ? duty.schedules[0] : null);
  const showScheduleChoice = Boolean(
    duty && !duty.openSession && duty.schedules.length > 1 && eligibleSchedules.length !== 1,
  );
  const isOnDuty = Boolean(duty?.openSession);
  const latestRecord = records[0];
  const sessionEnded = Boolean(
    duty &&
    !duty.openSession &&
    latestRecord?.timeOut &&
    manilaDateKey(latestRecord.shiftDate) === duty.shiftDate,
  );
  const allAssignedTasksAccepted = duty?.allTasksAccepted ?? false;
  const progress = computeHoursProgress({
    logs: [
      { status: "APPROVED", recordedHours: 0, creditedHours: duty?.creditedHours ?? 0 },
      { status: "PENDING", recordedHours: duty?.pendingHours ?? 0, creditedHours: 0 },
    ],
    requiredHours,
    allAssignedTasksAccepted,
  });
  const isAccreditationUnlocked = progressReady && (preOjtCompleted || progress.preOjtEligibleForCompletion);
  const serverClockLabel = serverNow === null ? "" : formatMandaueTime(new Date(serverNow).toISOString());
  const activeElapsed = duty?.openSession && serverNow !== null
    ? formatDuration(serverNow - Date.parse(duty.openSession.timeIn))
    : null;
  const activeSchedule = duty?.openSession
    ? duty.schedules.find((schedule) => schedule.id === duty.openSession?.scheduleId)
    : selectedSchedule;
  const completedScheduleIds = new Set(duty?.completedScheduleIds ?? []);
  const selectedCompleted = Boolean(selectedSchedule && completedScheduleIds.has(selectedSchedule.id));
  const canPunch = Boolean(
    dutyFresh &&
    duty &&
    (duty.openSession ? duty.canTimeOut : duty.canTimeIn && selectedSchedule && !selectedCompleted),
  );

  const requestCamera = React.useCallback(async () => {
    const requestId = cameraRequestRef.current + 1;
    cameraRequestRef.current = requestId;
    setCameraError(null);
    setCameraStarting(false);
    setCameraReady(false);
    stopCamera();
    const currentRequestId = cameraRequestRef.current;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera access is unavailable in this browser. Upload a photo instead.");
      return;
    }
    setCameraStarting(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      if (!captureOpenRef.current || currentRequestId !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setCameraStream(stream);
      setCameraStarting(false);
    } catch {
      if (currentRequestId === cameraRequestRef.current) {
        setCameraStarting(false);
        setCameraError("Camera access was blocked or unavailable. Allow camera access or upload a photo instead.");
      }
    }
  }, [stopCamera]);

  const openCapture = React.useCallback((action: PunchAction) => {
    setCaptureAction(action);
    setSubmitError(null);
    setPhotoError(null);
    setCameraError(null);
    setPhotoFile(null);
    captureOpenRef.current = true;
    setCaptureOpen(true);
    void requestCamera();
  }, [requestCamera]);

  const closeCapture = React.useCallback((open: boolean) => {
    if (open) return;
    if (isSubmitting || submitLockRef.current) return;
    captureOpenRef.current = false;
    setCaptureOpen(false);
    setPhotoFile(null);
    setPhotoError(null);
    setCameraError(null);
    stopCamera();
  }, [isSubmitting, stopCamera]);

  const handlePhotoSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) {
      setPhotoError("Choose a photo no larger than 5 MB.");
      return;
    }
    if (!ACCEPTED_PHOTO_TYPES.includes(file.type)) {
      setPhotoError("Choose a JPEG, PNG, or WebP photo.");
      return;
    }
    setPhotoError(null);
    setCameraError(null);
    try {
      const safePhoto = await reencodePhoto(file);
      setPhotoFile(safePhoto);
      if (captureOpenRef.current) stopCamera();
    } catch {
      setPhotoFile(null);
      setPhotoError("This photo could not be prepared. Choose a different JPEG, PNG, or WebP photo.");
    }
  };

  const confirmPunch = async (action: PunchAction, photo: File) => {
    const beforeSessionId = duty?.openSession?.id ?? null;
    const scheduleId = selectedSchedule?.id;
    if (!duty || (!beforeSessionId && !scheduleId)) {
      setSubmitError("Choose an available shift before recording Time-In.");
      return false;
    }

    setSubmitError(null);
    try {
      const body = new FormData();
      body.set("action", action);
      body.set("photo", photo);
      if (action === "TIME_IN" && scheduleId) {
        body.set("scheduleId", scheduleId);
        body.set("shiftDate", duty.shiftDate);
      }
      if (action === "TIME_OUT" && beforeSessionId) body.set("attendanceId", beforeSessionId);

      const response = await fetch("/api/attendance", { method: "POST", body });
      const result = (await response.json().catch(() => null)) as {
        receipt?: { id?: string; action?: PunchAction; confirmedAt?: string };
        error?: string;
        attendance?: AttendanceRecord & { timeOut?: string | null };
      } | null;

      if (response.ok && result?.receipt?.id) {
        const confirmedReceipt = {
          id: result.receipt.id,
          action,
          confirmedAt: result.receipt.confirmedAt ?? new Date().toISOString(),
        };
        setReceipt(confirmedReceipt);
        setPhotoFile(null);
        captureOpenRef.current = false;
        setCaptureOpen(false);
        stopCamera();
        await loadData();
        return true;
      }

      if (!response.ok) {
        if (response.status === 409) {
          try {
            const latest = await fetchCurrentDuty();
            setDuty(latest);
            setServerSnapshot({ timestamp: Date.parse(latest.serverTime), receivedAt: Date.now() });
            setDutyFresh(true);
            await loadData();
          } catch {
            setDutyFresh(false);
          }
        }
        setSubmitError(result?.error ?? "The server could not record this punch. Check the details and try again.");
        return false;
      }

      throw new Error("The server response did not include a receipt.");
    } catch {
      try {
        const latest = await fetchCurrentDuty();
        setDuty(latest);
        setServerSnapshot({ timestamp: Date.parse(latest.serverTime), receivedAt: Date.now() });
        setDutyFresh(true);
        setLoadError(null);
        const confirmedTimeIn = action === "TIME_IN" && !beforeSessionId && Boolean(latest.openSession);
        const confirmedTimeOut = action === "TIME_OUT" && Boolean(beforeSessionId) && latest.openSession?.id !== beforeSessionId;
        if (confirmedTimeIn && latest.openSession) {
          setReceipt({ id: latest.openSession.id, action, confirmedAt: latest.openSession.timeIn });
          setPhotoFile(null);
          captureOpenRef.current = false;
          setCaptureOpen(false);
          stopCamera();
          await loadData();
          return true;
        }
        if (confirmedTimeOut && beforeSessionId) {
          setReceipt({ id: beforeSessionId, action, confirmedAt: latest.serverTime });
          setPhotoFile(null);
          captureOpenRef.current = false;
          setCaptureOpen(false);
          stopCamera();
          await loadData();
          return true;
        }
        setSubmitError("The server did not confirm this punch. Current duty was refreshed; your photo is ready if you need to retry.");
      } catch {
        setDutyFresh(false);
        setSubmitError("The connection dropped and current duty could not be confirmed. Check status before sending again.");
      }
      return false;
    }
  };

  const captureAndSubmit = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setCameraError(null);
    try {
      const video = videoRef.current;
      if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        setCameraError("Camera preview is still starting. Wait a moment and try again.");
        return;
      }
      const originalWidth = video.videoWidth;
      const originalHeight = video.videoHeight;
      if (!originalWidth || !originalHeight) {
        setCameraError("Camera preview is unavailable. Retry or upload a photo instead.");
        return;
      }

      const maxWidth = 1920;
      const scale = Math.min(1, maxWidth / originalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(originalWidth * scale);
      canvas.height = Math.round(originalHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) {
        setCameraError("Camera capture failed. Retry or upload a photo instead.");
        return;
      }
      if (mirrorCamera) {
        context.translate(canvas.width, 0);
        context.scale(-1, 1);
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      let captured: Blob | null = null;
      for (const quality of [0.82, 0.68, 0.54]) {
        captured = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (captured && captured.size <= MAX_PHOTO_BYTES) break;
      }
      if (!captured || captured.size > MAX_PHOTO_BYTES) {
        setCameraError("The captured photo is larger than 5 MB. Upload a smaller image instead.");
        return;
      }
      const photo = new File([captured], "attendance-evidence.jpg", { type: "image/jpeg" });
      const confirmed = await confirmPunch(captureAction, photo);
      if (!confirmed) {
        setPhotoFile(photo);
        stopCamera();
      }
    } catch {
      setCameraError("Camera capture failed. Retry or upload a photo instead.");
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const submitSelectedPhoto = async (action?: PunchAction) => {
    if (submitLockRef.current || !photoFile || !duty) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      await confirmPunch(action ?? (duty.openSession ? "TIME_OUT" : "TIME_IN"), photoFile);
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const stateLabel = isLoading
    ? "Loading duty"
    : !duty
      ? "Unavailable"
      : isOnDuty
        ? "On duty"
        : sessionEnded || receipt?.action === "TIME_OUT"
          ? "Session ended"
          : "Ready";

  const actionLabel = isOnDuty
    ? "Time Out"
    : selectedCompleted || (!duty?.canTimeIn && sessionEnded)
      ? "Shift completed"
      : "Time In";
  const captureLabel = isOnDuty ? "Capture & Time Out" : "Capture & Time In";
  const uploadSubmitLabel = isOnDuty ? "Upload & Time Out" : "Upload & Time In";
  const lockReasons = [
    progress.remainingHours > 0 ? progress.remainingHours.toFixed(2) + " credited hours remaining" : "",
    !allAssignedTasksAccepted ? "Assigned tasks still need acceptance" : "",
  ].filter(Boolean);

  return (
    <section
      aria-label="Today's duty"
      data-testid="smart-duty-clock"
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs"
    >
      <div className={`grid min-w-0 ${variant === "compact" ? "grid-cols-1" : "lg:grid-cols-[minmax(17rem,0.82fr)_minmax(0,1.18fr)]"}`}>
        <div className={`min-w-0 ${variant === "compact" ? "p-3 sm:p-4" : "p-4 sm:p-5 lg:border-r lg:border-border lg:p-6"}`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Today’s duty</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {duty ? (variant === "compact" ? formatCompactMandaueDate(duty.shiftDate) : formatMandaueDate(duty.shiftDate)) : variant === "compact" ? "Shift status" : "Server-aligned shift status"}
              </p>
            </div>
            <span
              className={
                isOnDuty
                  ? "inline-flex min-h-7 items-center rounded-full border border-success-surface/35 bg-success-surface/10 px-2.5 text-xs font-medium text-success"
                  : "inline-flex min-h-7 items-center rounded-full border border-border bg-muted px-2.5 text-xs font-medium text-muted-foreground"
              }
              data-testid="smart-duty-state"
            >
              {stateLabel}
            </span>
          </div>

          {isLoading ? (
            <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
              <Loader2 className="size-6 animate-spin" aria-hidden="true" />
              Checking current duty…
            </div>
          ) : !duty ? (
            <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/5 p-4" role="alert">
              <p className="flex items-center gap-2 text-sm font-medium text-destructive">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                {loadError ?? "Current duty is unavailable."}
              </p>
              <Button type="button" variant="outline" className="mt-3 min-h-11 sm:min-h-11" onClick={() => { setIsRefreshing(true); void loadData(); }} disabled={isRefreshing}>
                {isRefreshing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                Refresh duty status
              </Button>
            </div>
          ) : (
            <>
              <div className={`${variant === "compact" ? "mt-3 text-left" : "mt-7 text-center"}`}>
                <p className={`font-mono ${variant === "compact" ? "text-2xl" : "text-4xl"} font-semibold tracking-tight tabular-ledger text-foreground`} data-testid="smart-duty-time">
                  {serverClockLabel}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">Philippine time · confirmed by server</p>
                {duty.openSession && activeElapsed && (
                  <div className="mt-5">
                    <p className="font-mono text-3xl font-semibold tabular-ledger" aria-label={"Elapsed duty time " + activeElapsed}>
                      {activeElapsed}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">Elapsed duty time</p>
                    <p className="mt-3 text-xs text-muted-foreground">
                      Time-In recorded {formatMandaueDateTime(duty.openSession.timeIn)}
                    </p>
                  </div>
                )}
              </div>

              <div className={`${variant === "compact" ? "mt-3" : "mt-6"} rounded-lg border border-border bg-muted/40 px-4 py-3`}>
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold" data-testid="smart-duty-shift">
                      {activeSchedule?.label ?? (duty.openSession ? "Scheduled shift" : "No shift selected")}
                    </p>
                    {activeSchedule && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatShiftRange(activeSchedule.startTime, activeSchedule.endTime)}
                      </p>
                    )}
                  </div>
                  {showScheduleChoice && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-11 shrink-0 px-2 text-primary sm:min-h-11"
                      data-testid="smart-duty-schedule-change"
                      onClick={() => setScheduleDialogOpen(true)}
                    >
                      {selectedSchedule ? "Change" : "Choose shift"}
                    </Button>
                  )}
                </div>
              </div>

              {duty.warning && (
                <p className={`${variant === "compact" ? "mt-2 px-3 py-2 text-xs" : "mt-3 px-3 py-3 text-sm"} rounded-lg border border-warning-surface/35 bg-warning-surface/10 text-warning`} role="status" data-testid="smart-duty-warning">
                  {duty.warning}
                </p>
              )}
              {selectedSchedule && !eligibleSchedules.some((schedule) => schedule.id === selectedSchedule.id) && !duty.openSession && (
                <p className="mt-3 rounded-lg border border-warning-surface/35 bg-warning-surface/10 px-3 py-3 text-sm text-warning" role="status">
                  This shift is outside its scheduled window. Your punch may need coordinator review.
                </p>
              )}

              {loadError && duty && (
                <p className="mt-3 text-sm text-destructive" role="alert">{loadError}</p>
              )}
              {!dutyFresh && (
                <Button type="button" variant="outline" className="mt-2 min-h-11 sm:min-h-11" onClick={() => { setIsRefreshing(true); void loadData(); }} disabled={isRefreshing}>
                  {isRefreshing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                  Check current duty status
                </Button>
              )}
              {submitError && (
                <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive" role="alert" data-testid="smart-duty-error">
                  {submitError}
                </p>
              )}
              {photoError && (
                <p className="mt-3 text-sm text-destructive" role="alert">{photoError}</p>
              )}

              <input
                ref={photoInputRef}
                id="smart-duty-photo"
                name="photo"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={handlePhotoSelect}
                className="sr-only"
                aria-hidden="true"
                tabIndex={-1}
              />

              {photoFile ? (
                <div className="mt-5 rounded-lg border border-border bg-muted/30 p-4" data-testid="smart-duty-photo-ready">
                  <p className="truncate text-sm font-medium">{photoFile.name}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Photo ready · {(photoFile.size / 1024 / 1024).toFixed(2)} MB · server checks image contents
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" className="min-h-11 flex-1 sm:min-h-11" data-testid="smart-duty-primary" onClick={() => void submitSelectedPhoto()} disabled={!canPunch || isSubmitting}>
                      {isSubmitting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="size-4" aria-hidden="true" />}
                      {isSubmitting ? "Recording…" : uploadSubmitLabel}
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" onClick={() => setPhotoFile(null)} disabled={isSubmitting}>
                      Remove
                    </Button>
                  </div>
                </div>
              ) : (
                <div className={`${variant === "compact" ? "mt-3" : "mt-5"} space-y-2.5`}>
                  <Button
                    type="button"
                    className="min-h-12 w-full sm:min-h-12"
                    data-testid="smart-duty-primary"
                    onClick={() => openCapture(isOnDuty ? "TIME_OUT" : "TIME_IN")}
                    disabled={!canPunch || isSubmitting}
                  >
                    <Camera className="size-4" aria-hidden="true" />
                    {actionLabel}
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">Photo evidence required · no GPS</p>
                </div>
              )}

              {receipt && (
                <div className="mt-4 rounded-lg border border-success-surface/35 bg-success-surface/10 p-4" role="status" data-testid="smart-duty-receipt">
                  <p className="flex items-center gap-2 text-sm font-semibold text-success">
                    <CheckCircle2 className="size-4" aria-hidden="true" />
                    {receipt.action === "TIME_IN" ? "Time-In recorded" : "Time-Out recorded"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Server confirmed at {formatMandaueDateTime(receipt.confirmedAt)} · Receipt {receipt.id}
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        <div className={`min-w-0 border-t border-border ${variant === "compact" ? "" : "lg:border-t-0"}`}>
          {variant === "compact" ? (
            <section aria-label="Attendance summary" className="p-3 sm:p-4" data-testid="smart-duty-progress">
              <div className="grid grid-cols-3 gap-2">
                <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
                  <p className="text-xs text-muted-foreground">Credited</p>
                  <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? `${progress.creditedHours.toFixed(2)}h` : "—"}</p>
                </div>
                <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
                  <p className="text-xs text-muted-foreground">Pending</p>
                  <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? `${progress.pendingHours.toFixed(2)}h` : "—"}</p>
                </div>
                <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
                  <p className="text-xs text-muted-foreground">{sessionCount === undefined ? "Remaining" : "Sessions"}</p>
                  <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{sessionCount === undefined ? progressReady ? `${progress.remainingHours.toFixed(2)}h` : "—" : sessionCount}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <p className="text-xs text-muted-foreground" data-testid="smart-duty-lock-reason">
                  {!progressReady ? "Accreditation status is unavailable until attendance and tasks load." : isAccreditationUnlocked ? "Required hours and task acceptance complete." : progress.remainingHours > 0 ? `${progress.remainingHours.toFixed(2)}h remain${allAssignedTasksAccepted ? "" : " · tasks need acceptance"}` : !allAssignedTasksAccepted ? "Get assigned tasks accepted." : "Finish the remaining accreditation steps."}
                </p>
                {isAccreditationUnlocked ? (
                  <a href={`/api/attendance/accreditation-pdf?studentId=${encodeURIComponent(studentId)}`} className={buttonVariants({ variant: "outline", className: "min-h-11" })} data-testid="smart-duty-accreditation-link">Download log</a>
                ) : progressReady && progress.remainingHours <= 0 && !allAssignedTasksAccepted ? (
                  <Link href="/tasks" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>Review tasks</Link>
                ) : <Button type="button" variant="outline" className="min-h-11" disabled title="Accreditation unlocks after the credited-hour requirement and task acceptance are complete.">Accreditation PDF locked</Button>}
              </div>
            </section>
          ) : (
            <>
          <section aria-label="Pre-OJT progress" className="p-4 sm:p-5 lg:p-6" data-testid="smart-duty-progress">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold">Pre-OJT progress</h3>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2" aria-label="Pre-OJT hour summary">
              <div className="min-w-0 border-r border-border pr-2"><p className="text-xs text-muted-foreground">Credited</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? `${progress.creditedHours.toFixed(2)} hrs` : "—"}</p></div>
              <div className="min-w-0 border-r border-border px-2"><p className="text-xs text-muted-foreground">Pending</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? `${progress.pendingHours.toFixed(2)} hrs` : "—"}</p></div>
              <div className="min-w-0 pl-2"><p className="text-xs text-muted-foreground">Remaining</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? `${progress.remainingHours.toFixed(2)} hrs` : "—"}</p></div>
            </div>
            {progressReady ? (
              <Progress value={progress.percentCredited} className="mt-3 h-2.5 w-full" aria-label="Credited hours toward the Pre-OJT requirement" />
            ) : (
              <p className="mt-3 text-sm text-muted-foreground" role="status">{progressError ?? "Loading attendance and task totals…"}</p>
            )}
            {progressError && progressReady && <p className="mt-2 text-xs text-destructive" role="alert">{progressError}</p>}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Accreditation PDF</p>
                <p className="mt-1 text-xs text-muted-foreground" data-testid="smart-duty-lock-reason">
                  {!progressReady
                    ? "Status is unavailable until attendance and tasks load."
                    : isAccreditationUnlocked
                      ? "100 credited hours reached and assigned tasks accepted."
                      : lockReasons.length
                        ? lockReasons.join(" · ")
                        : "Finish all assigned tasks and meet your credited-hour requirement."}
                </p>
              </div>
                {isAccreditationUnlocked ? (
                <a
                  href={"/api/attendance/accreditation-pdf?studentId=" + encodeURIComponent(studentId)}
                  className={buttonVariants({ variant: "outline", className: "min-h-11" })}
                  data-testid="smart-duty-accreditation-link"
                >
                  Download log <ChevronRight className="size-4" aria-hidden="true" />
                </a>
                ) : progressReady && progress.remainingHours <= 0 && !allAssignedTasksAccepted ? (
                  <Link href="/tasks" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>
                    Review outstanding tasks <ChevronRight className="size-4" aria-hidden="true" />
                  </Link>
                ) : (
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" disabled title="Accreditation unlocks after the credited-hour requirement and task acceptance are complete.">
                  Locked
                </Button>
              )}
            </div>
          </section>

          {showRecentAttendance && <section aria-label="Recent attendance" className="border-t border-border p-4 sm:p-5 lg:p-6" data-testid="smart-duty-recent-records">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Recent attendance</h3>
              {showViewAll && (
                <Link href="/attendance" className="inline-flex min-h-11 shrink-0 items-center gap-1 px-2 text-sm font-medium text-primary hover:underline hover:underline-offset-4" data-testid="smart-duty-view-all">
                  View all <ChevronRight className="size-4" aria-hidden="true" />
                </Link>
              )}
            </div>
            {isLoading && records.length === 0 ? (
              <p className="py-6 text-sm text-muted-foreground" role="status">Loading attendance records…</p>
            ) : records.length === 0 ? (
              <EmptyState kind="empty" title="No duty records yet" description="Your confirmed sessions will appear here." />
            ) : (
              <ul className="mt-2 divide-y divide-border">
                {records.slice(0, 5).map((record) => (
                  <li key={record.id} className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {formatMandaueDate(record.shiftDate)}
                        {record.schedule?.label ? " · " + record.schedule.label : ""}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {record.timeOut
                          ? record.status === "APPROVED"
                            ? record.creditedHours.toFixed(2) + " hrs credited"
                            : record.recordedHours.toFixed(2) + " hrs recorded"
                          : "Awaiting Time-Out"}
                        {record.isIrregular ? " · Irregular" : ""}
                      </p>
                    </div>
                    <StatusBadge status={record.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>}
            </>
          )}
        </div>
      </div>

      <Dialog open={captureOpen} onOpenChange={closeCapture}>
        <DialogContent
          className="fixed inset-0 top-0 left-0 flex h-[100dvh] max-h-[100dvh] w-full max-w-none -translate-x-0 -translate-y-0 flex-col gap-0 overflow-hidden overscroll-contain rounded-none p-0 sm:top-1/2 sm:left-1/2 sm:right-auto sm:bottom-auto sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[540px] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl [&_[data-slot=dialog-close]]:min-h-11 [&_[data-slot=dialog-close]]:min-w-11"
          showCloseButton={!isSubmitting}
          data-testid="smart-duty-capture-dialog"
        >
          <DialogHeader className="min-w-0 shrink-0 px-4 pt-[max(1rem,env(safe-area-inset-top))] pr-14 pb-3 sm:px-6 sm:pt-5 sm:pr-14">
            <DialogTitle
              aria-label={captureAction === "TIME_IN" ? "Time-In evidence" : "Time-Out evidence"}
              className="flex min-w-0 items-center gap-3 text-base font-semibold leading-tight"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
                <Camera className="size-5" aria-hidden="true" />
              </span>
              <span className="min-w-0">{captureAction === "TIME_IN" ? "Time in" : "Time out"}</span>
            </DialogTitle>
            <DialogDescription className="min-w-0 break-words text-pretty leading-5">
              {duty?.warning ?? "Capture your attendance evidence."}
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3 sm:px-6 sm:pb-4">
            <div className="relative aspect-video min-h-40 w-full shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-950 sm:h-60 sm:aspect-auto">
              {cameraStarting ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-slate-200" role="status">
                  <Loader2 className="size-6 animate-spin text-slate-300" aria-hidden="true" />
                  Starting camera…
                </div>
              ) : cameraStream ? (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedData={() => setCameraReady(true)}
                    className={`absolute inset-0 h-full w-full object-cover ${mirrorCamera ? "-scale-x-100" : ""}`}
                    aria-label="Live evidence camera preview"
                  />
                  {!cameraReady && (
                    <div className="absolute inset-0 flex items-end justify-center bg-slate-950/55 px-4 pb-4 text-xs text-white" role="status">
                      <span className="flex items-center gap-2">
                        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        Starting camera…
                      </span>
                    </div>
                  )}
                  {cameraReady && (
                    <span className="absolute top-3 left-3 inline-flex min-h-7 items-center gap-2 rounded-full border border-white/30 bg-slate-950/75 px-2.5 text-xs font-medium text-white">
                      <span className="size-2 rounded-full bg-emerald-400" aria-hidden="true" />
                      Camera preview
                    </span>
                  )}
                  <div className="pointer-events-none absolute inset-4" aria-hidden="true">
                    <span className="absolute top-0 left-0 size-5 rounded-tl-sm border-t-2 border-l-2 border-white/70" />
                    <span className="absolute top-0 right-0 size-5 rounded-tr-sm border-t-2 border-r-2 border-white/70" />
                    <span className="absolute bottom-0 left-0 size-5 rounded-bl-sm border-b-2 border-l-2 border-white/70" />
                    <span className="absolute right-0 bottom-0 size-5 rounded-br-sm border-r-2 border-b-2 border-white/70" />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    className="absolute top-3 right-3 z-10 min-h-11 min-w-11 rounded-lg border border-border bg-card p-0 shadow-xs hover:bg-muted lg:min-h-11 lg:min-w-11"
                    aria-label="Mirror"
                    aria-pressed={mirrorCamera}
                    onClick={() => {
                      const next = !mirrorCamera;
                      setMirrorCamera(next);
                      try {
                        window.localStorage.setItem("techtracker-camera-mirror", String(next));
                      } catch {
                        // Mirroring still works for this session when browser storage is disabled.
                      }
                    }}
                    disabled={isSubmitting}
                  >
                    <FlipHorizontal2 className="size-4" aria-hidden="true" />
                    <span className="sr-only">Mirror</span>
                  </Button>
                </>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center text-sm text-slate-200">
                  {photoFile ? (
                    <>
                      <Upload className="size-7 text-slate-300" aria-hidden="true" />
                      <p className="max-w-full truncate font-medium" title={photoFile.name}>Photo selected: {photoFile.name}</p>
                      <p className="text-xs text-slate-300">Confirm below to send it.</p>
                    </>
                  ) : (
                    <>
                      <CameraOff className="size-7 text-slate-300" aria-hidden="true" />
                      <p className="font-medium">Camera unavailable</p>
                      <p className="text-xs text-slate-300">Allow camera access or upload a photo.</p>
                    </>
                  )}
                </div>
              )}
            </div>

            {cameraError && (
              <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
                <p className="min-w-0 flex-1 break-words text-sm text-destructive">{cameraError}</p>
                <Button type="button" variant="outline" className="min-h-11 shrink-0" onClick={() => void requestCamera()} disabled={isSubmitting || cameraStarting}>
                  Retry camera
                </Button>
              </div>
            )}
            {submitError && <p className="break-words rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">{submitError}</p>}
            {photoError && <p className="break-words text-sm text-destructive" role="alert">{photoError}</p>}

            <div className="flex min-w-0 items-center gap-3">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 min-w-0 flex-1 justify-start"
                onClick={() => photoInputRef.current?.click()}
                disabled={isSubmitting}
              >
                <Upload className="size-4 shrink-0" aria-hidden="true" />
                {photoFile ? "Change photo" : "Upload photo instead"}
              </Button>
              <span className="shrink-0 text-xs text-muted-foreground">Max. 5 MB</span>
            </div>

            <p className="flex min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground">
              <ShieldCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
              <span>Your photo is sent only when you confirm.</span>
            </p>
          </div>

          <DialogFooter className="mx-0 mb-0 w-full shrink-0 flex-col gap-2 rounded-none border-0 bg-transparent px-4 pt-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:flex-col sm:rounded-b-xl sm:px-6 sm:pb-5">
            <Button
              type="button"
              className="h-12 min-h-12 w-full sm:min-h-12"
              data-testid="smart-duty-capture-confirm"
              onClick={() => {
                if (photoFile) void submitSelectedPhoto(captureAction);
                else void captureAndSubmit();
              }}
              disabled={isSubmitting || (!photoFile && (!cameraStream || !cameraReady)) || !canPunch}
            >
              {isSubmitting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Camera className="size-4" aria-hidden="true" />}
              {isSubmitting ? "Recording…" : photoFile ? uploadSubmitLabel : captureLabel}
            </Button>
            <Button type="button" variant="ghost" className="min-h-11 w-full" onClick={() => closeCapture(false)} disabled={isSubmitting}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scheduleDialogOpen} onOpenChange={setScheduleDialogOpen}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" data-testid="smart-duty-schedule-dialog">
          <DialogHeader>
            <DialogTitle>Choose your shift</DialogTitle>
            <DialogDescription>
              {eligibleSchedules.length > 1
                ? "More than one shift matches the server time. Choose the one you are attending."
                : "No shift currently matches the schedule window. Choose the shift you intend to record; it may be marked irregular."}
            </DialogDescription>
          </DialogHeader>
          <div role="group" aria-label="Available scheduled shifts" className="grid gap-2">
            {duty?.schedules.map((schedule) => {
              const selected = selectedSchedule?.id === schedule.id;
              return (
                <button
                  key={schedule.id}
                  type="button"
                  aria-pressed={selected}
                  className={
                    "flex min-h-14 items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 " +
                    (selected ? "border-primary bg-accent" : "border-border bg-card hover:bg-muted")
                  }
                  data-testid={"smart-duty-schedule-" + schedule.id}
                  onClick={() => {
                    setManualScheduleId(schedule.id);
                    setScheduleDialogOpen(false);
                  }}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{schedule.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {formatShiftRange(schedule.startTime, schedule.endTime)}
                      {isWithinSchedule(eligibilityTime ?? duty.serverTime, schedule) ? " · In schedule" : " · Outside window"}
                    </span>
                  </span>
                  <span className={selected ? "size-3 shrink-0 rounded-full bg-primary" : "size-3 shrink-0 rounded-full border border-input"} aria-hidden="true" />
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" onClick={() => setScheduleDialogOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
