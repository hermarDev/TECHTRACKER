import { Camera, CameraOff, FlipHorizontal2, Loader2, ShieldCheck, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { useSmartDutyClock } from "./useSmartDutyClock";

type DutyCaptureDialogProps = {
  clock: Pick<ReturnType<typeof useSmartDutyClock>,
    | "cameraError"
    | "cameraReady"
    | "cameraStarting"
    | "cameraStream"
    | "canConfirmCapture"
    | "captureAction"
    | "captureAndSubmit"
    | "captureLabel"
    | "captureOpen"
    | "closeCapture"
    | "duty"
    | "isSubmitting"
    | "mirrorCamera"
    | "photoError"
    | "photoFile"
    | "photoInputRef"
    | "requestCamera"
    | "setCameraReady"
    | "setMirrorCamera"
    | "submitError"
    | "submitSelectedPhoto"
    | "uploadSubmitLabel"
    | "videoRef"
  >;
};

export function DutyCaptureDialog({ clock }: DutyCaptureDialogProps) {
  const {
    cameraError,
    cameraReady,
    cameraStarting,
    cameraStream,
    canConfirmCapture,
    captureAction,
    captureAndSubmit,
    captureLabel,
    captureOpen,
    closeCapture,
    duty,
    isSubmitting,
    mirrorCamera,
    photoError,
    photoFile,
    photoInputRef,
    requestCamera,
    setCameraReady,
    setMirrorCamera,
    submitError,
    submitSelectedPhoto,
    uploadSubmitLabel,
    videoRef,
  } = clock;

  return (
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
            disabled={isSubmitting || (!photoFile && (!cameraStream || !cameraReady)) || !canConfirmCapture}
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
  );
}
