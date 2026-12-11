import * as React from "react";
import { computeHoursProgress, formatMinutesHm } from "@/lib/hours";
import { formatMandaueTime, manilaDateKey } from "@/lib/time";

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
  creditedMinutes?: number;
  pendingMinutes?: number;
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
  recordedMinutes?: number;
  creditedMinutes?: number;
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

async function fetchConfirmedTimeOut(id: string): Promise<string | null> {
  const response = await fetch(`/api/attendance/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error("Time-Out could not be checked.");
  const { attendance } = (await response.json()) as {
    attendance?: { id: string; status: string; timeOut: string | null };
  };
  if (attendance?.id !== id || typeof attendance.timeOut !== "string" ||
      !Number.isFinite(Date.parse(attendance.timeOut))) return null;
  return attendance.status === "PENDING" || attendance.status === "APPROVED"
    ? attendance.timeOut
    : null;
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

export function isWithinSchedule(serverTime: string, schedule: Schedule) {
  const minute = manilaMinutes(serverTime);
  const startMin = scheduleMinutes(schedule.startTime);
  const endMin = scheduleMinutes(schedule.endTime);
  const start = startMin - schedule.graceMinutes;
  // Match backend evaluate_time_in_regularity: regular only before start + grace (or start + 1 when grace is 0).
  const lateCutoff = schedule.graceMinutes > 0 ? startMin + schedule.graceMinutes : startMin + 1;
  return start <= minute && minute < lateCutoff && minute <= endMin + schedule.graceMinutes;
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

export function useSmartDutyClock({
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
  const [captureAttendanceId, setCaptureAttendanceId] = React.useState<string | null>(null);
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
      showRecentAttendance ? fetchAttendanceRecords() : Promise.resolve<AttendanceRecord[]>([]),
    ] as const);
  }, [fetchCurrentDuty, showRecentAttendance]);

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
    if (!duty?.openSession) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [duty?.openSession]);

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

  const isOnDuty = Boolean(duty?.openSession);
  const serverNow = serverSnapshot
    ? serverSnapshot.timestamp + (isOnDuty ? Math.max(0, tick - serverSnapshot.receivedAt) : 0)
    : null;
  const eligibilityTime = serverNow === null ? duty?.serverTime : new Date(serverNow).toISOString();
  const eligibleSchedules = duty?.schedules.filter((schedule) => isWithinSchedule(eligibilityTime ?? duty.serverTime, schedule)) ?? [];
  const selectedSchedule = duty?.schedules.find((schedule) => schedule.id === manualScheduleId)
    ?? (eligibleSchedules.length === 1 ? eligibleSchedules[0] : null)
    ?? (duty?.schedules.length === 1 ? duty.schedules[0] : null);
  const showScheduleChoice = Boolean(
    duty && !duty.openSession && duty.schedules.length > 1 && eligibleSchedules.length !== 1,
  );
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
      {
        status: "APPROVED",
        recordedHours: 0,
        creditedHours: duty?.creditedHours ?? 0,
        recordedMinutes: 0,
        creditedMinutes: duty?.creditedMinutes,
      },
      {
        status: "PENDING",
        recordedHours: duty?.pendingHours ?? 0,
        creditedHours: 0,
        recordedMinutes: duty?.pendingMinutes,
        creditedMinutes: 0,
      },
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
    setCaptureAttendanceId(action === "TIME_OUT" ? duty?.openSession?.id ?? null : null);
    setReceipt(null);
    setSubmitError(null);
    setPhotoError(null);
    setCameraError(null);
    setPhotoFile(null);
    captureOpenRef.current = true;
    setCaptureOpen(true);
    void requestCamera();
  }, [duty?.openSession?.id, requestCamera]);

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
      setPhotoFile(null);
      setPhotoError("Choose a photo no larger than 5 MB.");
      return;
    }
    if (!ACCEPTED_PHOTO_TYPES.includes(file.type)) {
      setPhotoFile(null);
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
    const openSessionId = duty?.openSession?.id ?? null;
    const beforeSessionId = action === "TIME_OUT" && captureOpen ? captureAttendanceId : openSessionId;
    if (action === "TIME_OUT" && (!beforeSessionId || beforeSessionId !== openSessionId)) {
      setSubmitError("This Duty Shift is no longer open. Close this dialog and check current duty.");
      return false;
    }
    const scheduleId = selectedSchedule?.id;
    if (!duty || (!beforeSessionId && !scheduleId)) {
      setSubmitError("Choose an available shift before recording Time-In.");
      return false;
    }

    const confirmReceipt = (id: string, confirmedAt: string) => {
      setReceipt({ id, action, confirmedAt });
      setPhotoFile(null);
      captureOpenRef.current = false;
      setCaptureOpen(false);
      stopCamera();
    };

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
        currentDuty?: CurrentDuty;
      } | null;

      if (response.ok && result?.receipt?.id) {
        confirmReceipt(result.receipt.id, result.receipt.confirmedAt ?? new Date().toISOString());
        if (result.currentDuty) {
          const recordsResult: PromiseSettledResult<AttendanceRecord[]> = showRecentAttendance
            ? await fetchAttendanceRecords().then(
                (value) => ({ status: "fulfilled" as const, value }),
                (reason: unknown) => ({ status: "rejected" as const, reason }),
              )
            : { status: "fulfilled", value: [] };
          applyClockData([
            { status: "fulfilled", value: result.currentDuty },
            recordsResult,
          ]);
        } else {
          await loadData();
        }
        return true;
      }

      if (!response.ok) {
        if (action === "TIME_OUT" && response.status >= 500) {
          throw new Error("Time-Out response was uncertain.");
        }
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
        setSubmitError(result?.error ?? "The server could not record this Duty Shift. Check the details and try again.");
        return false;
      }

      throw new Error("The server response did not include a receipt.");
    } catch {
      if (action === "TIME_OUT" && beforeSessionId) {
        try {
          const confirmedAt = await fetchConfirmedTimeOut(beforeSessionId);
          if (confirmedAt) {
            confirmReceipt(beforeSessionId, confirmedAt);
            await loadData();
            return true;
          }
          setSubmitError("The server did not confirm this Duty Shift. Your photo is ready if you need to retry.");
        } catch {
          setSubmitError("Time-Out could not be confirmed. Check current duty before sending again.");
        }
        await loadData();
        return false;
      }
      try {
        const latest = await fetchCurrentDuty();
        setDuty(latest);
        setServerSnapshot({ timestamp: Date.parse(latest.serverTime), receivedAt: Date.now() });
        setDutyFresh(true);
        setLoadError(null);
        const confirmedTimeIn = action === "TIME_IN" && !beforeSessionId && Boolean(latest.openSession);
        if (confirmedTimeIn && latest.openSession) {
          confirmReceipt(latest.openSession.id, latest.openSession.timeIn);
          await loadData();
          return true;
        }
        setSubmitError("The server did not confirm this Duty Shift. Current duty was refreshed; your photo is ready if you need to retry.");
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
          ? "Duty Shift ended"
          : "Ready";

  const actionLabel = isOnDuty
    ? "Time Out"
    : selectedCompleted || (!duty?.canTimeIn && sessionEnded)
      ? "Shift completed"
      : "Time In";
  const captureLabel = isOnDuty ? "Capture & Time Out" : "Capture & Time In";
  const uploadSubmitLabel = isOnDuty ? "Upload & Time Out" : "Upload & Time In";
  const lockReasons = [
    progress.remainingMinutes > 0 ? formatMinutesHm(progress.remainingMinutes) + " accredited time remaining" : "",
    !allAssignedTasksAccepted ? "Assigned tasks still need acceptance" : "",
  ].filter(Boolean);

  return {
    actionLabel,
    activeElapsed,
    activeSchedule,
    allAssignedTasksAccepted,
    cameraError,
    cameraReady,
    cameraStarting,
    cameraStream,
    canPunch,
    canConfirmCapture: canPunch && (captureAction !== "TIME_OUT" || duty?.openSession?.id === captureAttendanceId),
    captureAction,
    captureAndSubmit,
    captureLabel,
    captureOpen,
    closeCapture,
    duty,
    dutyFresh,
    eligibilityTime,
    eligibleSchedules,
    handlePhotoSelect,
    isAccreditationUnlocked,
    isLoading,
    isOnDuty,
    isRefreshing,
    isSubmitting,
    loadData,
    loadError,
    lockReasons,
    mirrorCamera,
    openCapture,
    photoError,
    photoFile,
    photoInputRef,
    progress,
    progressError,
    progressReady,
    receipt,
    records,
    requestCamera,
    scheduleDialogOpen,
    selectedSchedule,
    serverClockLabel,
    sessionCount,
    setCameraReady,
    setIsRefreshing,
    setManualScheduleId,
    setMirrorCamera,
    setPhotoFile,
    setScheduleDialogOpen,
    showRecentAttendance,
    showScheduleChoice,
    showViewAll,
    stateLabel,
    studentId,
    submitError,
    submitSelectedPhoto,
    uploadSubmitLabel,
    variant,
    videoRef,
  };
}
