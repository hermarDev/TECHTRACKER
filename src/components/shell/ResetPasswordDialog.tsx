"use client";

import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PasswordInput } from "@/components/shell/PasswordInput";

export function ResetPasswordDialog({
  target,
  onClose,
}: {
  target: { id: string; fullName: string };
  onClose: () => void;
}) {
  const inputId = useId();
  const helpId = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if ([...password].length < 8 || new TextEncoder().encode(password).length > 72) {
      setError("Use at least 8 characters and no more than 72 UTF-8 bytes.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/superadmin/users/${encodeURIComponent(target.id)}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ temporaryPassword: password }),
      });
      const body = (await response.json()) as { error?: string; message?: string };
      if (!response.ok) {
        throw new Error(body.error ?? "Could not reset the password. Try again.");
      }
      toast.success(body.message ?? "Temporary password set.");
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not reset the password. Try again.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={false} className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">Reset password for {target.fullName}</DialogTitle>
          <DialogDescription>
            Revokes active sessions and requires a new password on next sign-in.
          </DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4" onSubmit={submit} noValidate>
          <div className="space-y-2">
            <PasswordInput
              id={inputId}
              name="temporaryPassword"
              label="Temporary password"
              autoComplete="new-password"
              aria-describedby={helpId}
              minLength={8}
              required
              disabled={busy}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError("");
              }}
            />
            <p id={helpId} className="text-xs text-muted-foreground">
              Use at least 8 characters and no more than 72 UTF-8 bytes.
            </p>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-11" disabled={busy}>
              {busy ? "Resetting…" : "Reset password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
