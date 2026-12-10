"use client";

import * as React from "react";
import {
  Camera,
  FileText,
  ImageUp,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineError } from "@/components/shell/InlineError";
import { ACCEPTED_UPLOAD_MIMES, MAX_UPLOAD_BYTES } from "./types";

export interface InspectionPhotoCaptureProps {
  unitId: string;
  unitCode: string;
  photoKey?: string;
  photoName?: string;
  disabled?: boolean;
  uploading?: boolean;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded: (file: { key: string; name: string }) => void;
  onRemove: () => void;
  onAuthExpired?: () => void;
}

async function stripImageExif(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return file;
  }
  let bitmap: ImageBitmap | null = null;
  const canvas = document.createElement("canvas");
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1920 / Math.max(1, bitmap.width));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const targetType = file.type === "image/png" ? "image/png" : file.type === "image/webp" ? "image/webp" : "image/jpeg";
    for (const quality of [0.85, 0.72, 0.58]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, targetType, quality)
      );
      if (!blob) break;
      if (blob.size <= MAX_UPLOAD_BYTES) {
        const baseName = file.name.replace(/\.[^.]+$/, "") || "inspection-evidence";
        const ext = targetType === "image/png" ? "png" : targetType === "image/webp" ? "webp" : "jpg";
        return new File([blob], `${baseName}.${ext}`, { type: targetType });
      }
    }
    return file;
  } catch {
    // Synthetic or unsupported bitmaps fall back to original file after size/MIME check.
    return file;
  } finally {
    bitmap?.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function InspectionPhotoCapture({
  unitId,
  unitCode,
  photoKey,
  photoName,
  disabled = false,
  uploading = false,
  onUploadingChange,
  onUploaded,
  onRemove,
  onAuthExpired,
}: InspectionPhotoCaptureProps) {
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);
  const captureInputRef = React.useRef<HTMLInputElement | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const cameraSessionRef = React.useRef(0);

  const [error, setError] = React.useState<string | null>(null);
  const [failedFile, setFailedFile] = React.useState<File | null>(null);
  const [cameraOpen, setCameraOpen] = React.useState(false);
  const [cameraError, setCameraError] = React.useState<string | null>(null);
  const [cameraStarting, setCameraStarting] = React.useState(false);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = React.useState<string | null>(null);
  const [capturedFile, setCapturedFile] = React.useState<File | null>(null);
  const [failedPreviewKey, setFailedPreviewKey] = React.useState<string | null>(null);
  const imagePreviewError = Boolean(photoKey && failedPreviewKey === photoKey);

  const stopCameraStream = React.useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      cameraSessionRef.current += 1;
      stopCameraStream();
      if (capturedPreviewUrl) URL.revokeObjectURL(capturedPreviewUrl);
    };
  }, [stopCameraStream, capturedPreviewUrl]);

  const validateAndUpload = React.useCallback(
    async (rawFile: File) => {
      if (disabled || uploading) return;
      if (!ACCEPTED_UPLOAD_MIMES.includes(rawFile.type as (typeof ACCEPTED_UPLOAD_MIMES)[number])) {
        setError("Unsupported file type. Use JPEG, PNG, WEBP, or PDF.");
        setFailedFile(null);
        return;
      }
      if (rawFile.size > MAX_UPLOAD_BYTES) {
        setError("Photo evidence must be 5 MB or smaller.");
        setFailedFile(null);
        return;
      }

      setError(null);
      setFailedFile(null);
      onUploadingChange?.(true);

      try {
        const prepared = await stripImageExif(rawFile);
        if (prepared.size > MAX_UPLOAD_BYTES) {
          setError("Photo evidence must be 5 MB or smaller.");
          onUploadingChange?.(false);
          return;
        }
        const body = new FormData();
        body.set("file", prepared);
        body.set("category", "inspections");

        const res = await fetch("/api/uploads", { method: "POST", body });
        if (res.status === 401) {
          onAuthExpired?.();
          return;
        }
        const payload = (await res.json()) as {
          file?: { key: string; name: string };
          error?: string;
        };
        if (!res.ok || !payload.file) {
          const msg = payload.error ?? "Photo upload failed. Retry or keep editing your remarks.";
          setError(msg);
          setFailedFile(rawFile);
          toast.error(msg);
          return;
        }
        onUploaded(payload.file);
        toast.success(`Photo evidence attached to ${unitCode}.`);
      } catch {
        const msg = "Photo upload failed. Check your connection and retry.";
        setError(msg);
        setFailedFile(rawFile);
        toast.error(msg);
      } finally {
        onUploadingChange?.(false);
      }
    },
    [disabled, uploading, onUploadingChange, onAuthExpired, onUploaded, unitCode]
  );

  const startCamera = React.useCallback(async () => {
    stopCameraStream();
    if (capturedPreviewUrl) {
      URL.revokeObjectURL(capturedPreviewUrl);
      setCapturedPreviewUrl(null);
    }
    setCapturedFile(null);
    setCameraError(null);
    setCameraStarting(true);
    const session = ++cameraSessionRef.current;

    if (
      typeof window === "undefined" ||
      !window.isSecureContext ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setCameraStarting(false);
      setCameraError("Live camera is unavailable in this browser or context. Use Upload photo or device capture instead.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (session !== cameraSessionRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err) {
      if (session !== cameraSessionRef.current) return;
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setCameraError("Camera permission was denied. Allow camera access or use Upload photo instead.");
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setCameraError("No camera was detected on this device. Use Upload photo instead.");
      } else {
        setCameraError("Could not start the camera. Use Upload photo instead.");
      }
    } finally {
      if (session === cameraSessionRef.current) setCameraStarting(false);
    }
  }, [stopCameraStream, capturedPreviewUrl]);

  const handleOpenCamera = () => {
    setError(null);
    setCameraOpen(true);
    void startCamera();
  };

  const handleCloseCamera = () => {
    cameraSessionRef.current += 1;
    stopCameraStream();
    if (capturedPreviewUrl) {
      URL.revokeObjectURL(capturedPreviewUrl);
      setCapturedPreviewUrl(null);
    }
    setCapturedFile(null);
    setCameraError(null);
    setCameraOpen(false);
  };

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setCameraError("Camera feed is not ready yet.");
      return;
    }
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1920 / video.videoWidth);
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setCameraError("Could not capture frame.");
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.85)
    );
    canvas.width = 0;
    canvas.height = 0;

    if (!blob) {
      setCameraError("Could not capture photo from camera.");
      return;
    }
    const file = new File([blob], `${unitCode.toLowerCase()}-evidence.jpg`, {
      type: "image/jpeg",
    });
    const url = URL.createObjectURL(blob);
    stopCameraStream();
    setCapturedFile(file);
    setCapturedPreviewUrl(url);
  };

  const handleUseCapturedPhoto = async () => {
    if (!capturedFile) return;
    const fileToUpload = capturedFile;
    handleCloseCamera();
    await validateAndUpload(fileToUpload);
  };

  const isPdf = Boolean(photoName?.toLowerCase().endsWith(".pdf") || photoKey?.toLowerCase().endsWith(".pdf"));

  return (
    <div className="grid gap-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-foreground">Photo evidence</span>
        <span className="text-xs text-muted-foreground">Optional · JPEG, PNG, WEBP, PDF ≤ 5 MB</span>
      </div>

      {/* Side-by-side Take photo & Upload photo */}
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 justify-start gap-2 px-3 text-left"
          disabled={disabled || uploading}
          onClick={handleOpenCamera}
        >
          <Camera className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-sm font-medium leading-tight">Take photo</span>
            <span className="block text-[11px] font-normal text-muted-foreground leading-tight">Open camera</span>
          </span>
        </Button>

        <Button
          type="button"
          variant="outline"
          className="min-h-11 justify-start gap-2 px-3 text-left"
          disabled={disabled || uploading}
          onClick={() => uploadInputRef.current?.click()}
        >
          <ImageUp className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-sm font-medium leading-tight">
              {uploading ? "Uploading…" : "Upload photo"}
            </span>
            <span className="block text-[11px] font-normal text-muted-foreground leading-tight">Choose file</span>
          </span>
        </Button>
      </div>

      {/* Hidden inputs */}
      <input
        ref={uploadInputRef}
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        data-testid={`upload-input-${unitId}`}
        disabled={disabled || uploading}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void validateAndUpload(file);
        }}
      />
      <input
        ref={captureInputRef}
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        data-testid={`capture-input-${unitId}`}
        disabled={disabled || uploading}
        accept="image/*"
        capture="environment"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) {
            handleCloseCamera();
            void validateAndUpload(file);
          }
        }}
      />

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
          <InlineError message={error} id={`photo-${unitId}-error`} />
          {failedFile && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              disabled={disabled || uploading}
              onClick={() => void validateAndUpload(failedFile)}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Retry upload
            </Button>
          )}
        </div>
      )}

      {photoKey && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/30 p-2.5">
          {isPdf || imagePreviewError ? (
            <div className="flex size-12 shrink-0 items-center justify-center rounded-md border border-border bg-card">
              <FileText className="size-5 text-muted-foreground" aria-hidden="true" />
            </div>
          ) : (
            <a
              href={`/api/files/${photoKey}`}
              target="_blank"
              rel="noreferrer"
              className="block size-12 shrink-0 overflow-hidden rounded-md border border-border bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Open ${photoName ?? "attached photo"} in new tab`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/files/${photoKey}`}
                alt={`Evidence for ${unitCode}`}
                className="size-full object-cover"
                onError={() => setFailedPreviewKey(photoKey ?? null)}
              />
            </a>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground">
              {photoName ?? "Attached evidence"}
            </p>
            <p className="text-xs text-success">Attached to draft</p>
            <div className="mt-1 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={handleOpenCamera}
                className="min-h-11 px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0"
              >
                Retake
              </button>
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={() => uploadInputRef.current?.click()}
                className="min-h-11 px-1 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0"
              >
                Replace
              </button>
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={() => {
                  setError(null);
                  setFailedFile(null);
                  onRemove();
                }}
                className="inline-flex min-h-11 items-center gap-1 px-1 text-xs font-medium text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0"
              >
                <Trash2 className="size-3" aria-hidden="true" />
                Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Camera capture modal */}
      <Dialog open={cameraOpen} onOpenChange={(open) => !open && handleCloseCamera()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Capture evidence — {unitCode}</DialogTitle>
            <DialogDescription>
              Take a clear photo of the workstation issue. EXIF metadata is stripped before upload.
            </DialogDescription>
          </DialogHeader>

          {cameraError ? (
            <div role="alert" className="grid gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              <p>{cameraError}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => captureInputRef.current?.click()}
                >
                  <Camera className="size-4" aria-hidden="true" />
                  Device camera app
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => {
                    handleCloseCamera();
                    uploadInputRef.current?.click();
                  }}
                >
                  <ImageUp className="size-4" aria-hidden="true" />
                  Upload photo instead
                </Button>
              </div>
            </div>
          ) : capturedPreviewUrl ? (
            <div className="grid gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={capturedPreviewUrl}
                alt={`Captured preview for ${unitCode}`}
                className="max-h-72 w-full rounded-lg border border-border object-contain bg-muted"
              />
            </div>
          ) : (
            <div className="relative overflow-hidden rounded-lg border border-border bg-black">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="aspect-video w-full object-cover"
              />
              {cameraStarting && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/60 text-xs text-white">
                  Starting camera…
                </div>
              )}
            </div>
          )}

          <DialogFooter className="flex-row flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={handleCloseCamera}>
              <X className="size-4" aria-hidden="true" />
              Cancel
            </Button>
            {capturedPreviewUrl ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void startCamera()}
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                  Retake
                </Button>
                <Button
                  type="button"
                  className="min-h-11"
                  onClick={() => void handleUseCapturedPhoto()}
                >
                  Use photo
                </Button>
              </>
            ) : !cameraError ? (
              <Button
                type="button"
                className="min-h-11"
                disabled={cameraStarting}
                onClick={() => void handleCaptureFrame()}
              >
                <Camera className="size-4" aria-hidden="true" />
                Capture
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
