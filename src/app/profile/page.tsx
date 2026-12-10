"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, KeyRound, Save, UserCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AppShell } from "@/components/shell/AppShell";
import { roleDashboardPath } from "@/lib/types";
import type { Role } from "@/lib/types";
import { PasswordInput } from "@/components/shell/PasswordInput";

interface ProfileUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  mustChangePassword?: boolean;
  studentIdNo: string | null;
  program: string | null;
  section: string | null;
  phone: string | null;
  status?: string;
}

type ProfileMode = "idle" | "success" | "error";
type PasswordMode = "idle" | "success" | "error";

function normalizeStoredPhone(value: string): string {
  const digits = value.replace(/[\s()-]/g, "");
  return /^09[0-9]{9}$/.test(digits) ? digits : value;
}

function formatPhone(value: string): string {
  if (!/^09[0-9]{9}$/.test(value)) return value;
  return `${value.slice(0, 4)}-${value.slice(4, 7)}-${value.slice(7)}`;
}

function isValidPasswordLength(password: string): boolean {
  return [...password].length >= 8 && new TextEncoder().encode(password).length <= 72;
}

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = React.useState<ProfileUser | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);

  const [fullName, setFullName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [phoneFocused, setPhoneFocused] = React.useState(false);
  const [phoneInputError, setPhoneInputError] = React.useState<string | null>(null);
  const [phoneTouched, setPhoneTouched] = React.useState(false);
  const [program, setProgram] = React.useState("");
  const [section, setSection] = React.useState("");
  const [detailsSubmitting, setDetailsSubmitting] = React.useState(false);
  const [detailsMode, setDetailsMode] = React.useState<ProfileMode>("idle");
  const [detailsMessage, setDetailsMessage] = React.useState("");

  const [currentPassword, setCurrentPassword] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [passwordSubmitting, setPasswordSubmitting] = React.useState(false);
  const [passwordMode, setPasswordMode] = React.useState<PasswordMode>("idle");
  const [passwordMessage, setPasswordMessage] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/profile");
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!res.ok) {
          if (!cancelled) {
            setLoadError("Could not load your profile. Please refresh the page.");
          }
          return;
        }
        const body = (await res.json()) as { user: ProfileUser };
        if (cancelled) return;
        setUser(body.user);
        setFullName(body.user.fullName ?? "");
        setPhone(normalizeStoredPhone(body.user.phone ?? ""));
        setProgram(body.user.program ?? "");
        setSection(body.user.section ?? "");
      } catch {
        if (!cancelled) setLoadError("Network error while loading your profile. Please refresh the page.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey, router]);

  const isStudent = user?.role === "STUDENT";
  const savedPhone = normalizeStoredPhone(user?.phone ?? "");
  const phoneChanged = Boolean(user && phone !== savedPhone);
  const phoneFormatValid = phone.length === 0 || /^09[0-9]{9}$/.test(phone);
  const phoneValid = (!phoneChanged || phoneFormatValid) && !phoneInputError;
  const phoneFieldError = phoneTouched
    ? phoneInputError ?? (
        phone.length > 0 && !phoneFormatValid
          ? phoneChanged
            ? "Enter exactly 11 digits starting with 09."
            : "Saved number uses an older format. Enter 11 digits starting with 09 to replace it."
          : null
      )
    : null;
  const fullNameLength = fullName.trim().length;
  const programLength = program.trim().length;
  const sectionLength = section.trim().length;
  const detailsDirty = Boolean(user && (
    fullName.trim() !== user.fullName.trim() ||
    phone !== savedPhone ||
    (isStudent && (program.trim() !== (user.program ?? "") || section.trim() !== (user.section ?? "")))
  ));
  const detailsValid =
    fullNameLength >= 2 && fullNameLength <= 120 &&
    phoneValid &&
    (!isStudent || (
      programLength >= 2 && programLength <= 40 &&
      sectionLength >= 1 && sectionLength <= 40
    ));

  const handleDetailsSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detailsValid) {
      setDetailsMode("error");
      setDetailsMessage("Review the profile details and phone number format.");
      return;
    }
    setDetailsSubmitting(true);
    setDetailsMode("idle");
    setDetailsMessage("");
    try {
      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fullName,
          ...(phoneChanged ? { phone } : {}),
          ...(isStudent ? { program, section } : {}),
        }),
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const body = (await res.json()) as { error?: string; message?: string };

      if (!res.ok) {
        const message = body.error ?? "Could not update your profile. Please try again.";
        setDetailsMode("error");
        setDetailsMessage(message);
        toast.error(message);
        return;
      }

      setUser((prev) =>
        prev
          ? {
              ...prev,
              fullName: fullName.trim(),
              ...(phoneChanged ? { phone: phone.trim() || null } : {}),
              ...(isStudent ? { program: program.trim() || null, section: section.trim() || null } : {}),
            }
          : prev
      );
      setDetailsMode("success");
      setDetailsMessage("Profile updated successfully.");
      toast.success("Profile updated successfully.");
    } catch {
      const message = "Network error. Please check your connection and try again.";
      setDetailsMode("error");
      setDetailsMessage(message);
      toast.error(message);
    } finally {
      setDetailsSubmitting(false);
    }
  };

  const handlePasswordSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isValidPasswordLength(newPassword)) {
      setPasswordMode("error");
      setPasswordMessage("Use at least 8 characters and no more than 72 UTF-8 bytes.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMode("error");
      setPasswordMessage("The new password and confirmation do not match.");
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordMode("error");
      setPasswordMessage("The new password must differ from your current password.");
      return;
    }
    setPasswordSubmitting(true);
    setPasswordMode("idle");
    setPasswordMessage("");
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const body = (await res.json()) as { error?: string; message?: string };

      if (!res.ok) {
        const message = body.error ?? "Could not change your password. Please try again.";
        setPasswordMode("error");
        setPasswordMessage(message);
        toast.error(message);
        return;
      }

      setPasswordMode("success");
      setPasswordMessage("Password changed successfully.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password changed successfully.");
      if (user?.mustChangePassword === true) {
        setUser({ ...user, mustChangePassword: false });
        // Full reload clears the provider's stale mustChangePassword gate.
        window.location.replace(roleDashboardPath(user.role));
        return;
      }
    } catch {
      const message = "Network error. Please check your connection and try again.";
      setPasswordMode("error");
      setPasswordMessage(message);
      toast.error(message);
    } finally {
      setPasswordSubmitting(false);
    }
  };

  if (loadError) {
    return (
      <div className="flex min-h-screen flex-1 items-center justify-center bg-muted/40 px-4">
        <div
          role="alert"
          className="flex max-w-md items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{loadError}</span>
          <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => setReloadKey((current) => current + 1)}>
            Retry loading profile
          </Button>
        </div>
      </div>
    );
  }

  if (!user) {
    return <main className="flex min-h-screen items-center justify-center p-8" role="status">Loading profile…</main>;
  }

  const shellUser = {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
        studentIdNo: user.studentIdNo,
        section: user.section,
      };

  const passwordLengthValid = isValidPasswordLength(newPassword);
  const passwordsMatch = confirmPassword.length > 0 && newPassword === confirmPassword;
  const passwordDiffers = newPassword.length > 0 && newPassword !== currentPassword;
  const passwordValid = currentPassword.length > 0 && passwordLengthValid && passwordsMatch && passwordDiffers;

  return (
    <AppShell
      user={shellUser}
      title="Account Settings"
      subtitle={user.mustChangePassword
        ? "Change your password to continue"
        : "View your details, update contact information and change your password"}
    >
      {user.mustChangePassword === true && (
        <p role="status" className="mb-5 rounded-lg border border-primary/30 bg-selected px-4 py-3 text-sm text-selected-foreground">
          Your account uses a temporary password. Set a new password below to continue.
        </p>
      )}
      <div className={`grid items-start gap-5 ${user.mustChangePassword ? "" : "lg:grid-cols-2"}`}>
        {/* Profile details */}
        <Card hidden={user.mustChangePassword === true}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <UserCog className="size-4 text-primary" aria-hidden="true" />
              Profile Details
            </CardTitle>
            <CardDescription>
              {isStudent
                ? "Update your name, phone number and class details. Email and student ID are managed by your Technical Staff contact."
                : "Update your name and phone number. Your email address is managed by the system administrator."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {detailsMode === "success" && (
              <div
                role="status"
                className="mb-4 flex items-start gap-3 rounded-lg border border-success-surface/40 bg-success-surface/10 px-4 py-3 text-sm text-success"
              >
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{detailsMessage}</span>
              </div>
            )}
            {detailsMode === "error" && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{detailsMessage}</span>
              </div>
            )}

            <form onSubmit={handleDetailsSubmit} className="grid gap-4" noValidate>
              <div className="space-y-2">
                <Label htmlFor="fullName">Full name</Label>
                <Input
                  id="fullName"
                  name="fullName"
                  autoComplete="name"
                  className="min-h-11"
                  required
                  minLength={2}
                  maxLength={120}
                  aria-describedby="full-name-help"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
                <p id="full-name-help" className="text-xs text-muted-foreground">Enter 2–120 characters.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" name="email" autoComplete="email" className="min-h-11 bg-muted/60" value={user.email} readOnly aria-describedby="email-managed" />
                  <p id="email-managed" className="text-xs text-muted-foreground">Read only · Managed by {isStudent ? "school" : "the system administrator"}.</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="phone">Phone number</Label>
                  <Input
                    id="phone"
                    name="phone"
                    className="min-h-11"
                    type="tel"
                    autoComplete="tel"
                    inputMode="numeric"
                    pattern="09[0-9]{9}|09[0-9]{2}-[0-9]{3}-[0-9]{4}"
                    minLength={11}
                    maxLength={13}
                    title="Enter 11 digits starting with 09; hyphens are for display only."
                    aria-invalid={Boolean(phoneFieldError)}
                    aria-describedby="phone-help"
                    value={phoneFocused ? phone : formatPhone(phone)}
                    onFocus={() => setPhoneFocused(true)}
                    onBlur={() => {
                      setPhoneFocused(false);
                      setPhoneTouched(true);
                    }}
                    onChange={(e) => {
                      const nextPhone = e.target.value;
                      const digits = nextPhone.replaceAll("-", "");
                      const isDigits = /^[0-9]*$/.test(nextPhone);
                      const isGrouped = nextPhone === formatPhone(digits);
                      if ((!isDigits && !isGrouped) || digits.length > 11) {
                        setPhoneInputError("Use digits only. Enter 11 digits starting with 09.");
                        return;
                      }
                      setPhone(digits);
                      setPhoneInputError(null);
                    }}
                  />
                  <p
                    id="phone-help"
                    role={phoneFieldError ? "alert" : undefined}
                    className={phoneFieldError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
                  >
                    {phoneFieldError ?? "Optional — 11-digit number (09XX-XXX-XXXX)"}
                  </p>
                </div>
              </div>
              {isStudent && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="studentIdNo">Student ID number</Label>
                      <Input
                        id="studentIdNo"
                        name="studentIdNo"
                        autoComplete="off"
                        spellCheck={false}
                        className="min-h-11 bg-muted/60"
                        value={user?.studentIdNo ?? "—"}
                        readOnly
                        aria-describedby="student-id-managed"
                      />
                      <p id="student-id-managed" className="text-xs text-muted-foreground">Read only · Managed by school.</p>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="program">Program</Label>
                      <Input
                        id="program"
                        name="program"
                        autoComplete="off"
                        className="min-h-11"
                        required
                        minLength={2}
                        maxLength={40}
                        aria-describedby="program-help"
                        value={program}
                        onChange={(e) => setProgram(e.target.value)}
                      />
                      <p id="program-help" className="text-xs text-muted-foreground">Enter 2–40 characters.</p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="section">Section</Label>
                    <Input
                      id="section"
                      name="section"
                      autoComplete="off"
                      className="min-h-11"
                      required
                      minLength={1}
                      maxLength={40}
                      aria-describedby="section-help"
                      value={section}
                      onChange={(e) => setSection(e.target.value)}
                    />
                    <p id="section-help" className="text-xs text-muted-foreground">Enter 1–40 characters.</p>
                  </div>
                </>
              )}
              <div className="pt-2">
                <Button type="submit" className="min-h-11 gap-2" disabled={detailsSubmitting || !detailsDirty || !detailsValid}>
                  <Save className="size-4" aria-hidden="true" />
                  <span>{detailsSubmitting ? "Saving..." : "Save changes"}</span>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Change password */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" aria-hidden="true" />
              Change Password
            </CardTitle>
            <CardDescription>
              Enter your current password, then choose a new one (at least 8 characters).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {passwordMode === "success" && (
              <div
                role="status"
                className="mb-4 flex items-start gap-3 rounded-lg border border-success-surface/40 bg-success-surface/10 px-4 py-3 text-sm text-success"
              >
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{passwordMessage}</span>
              </div>
            )}
            {passwordMode === "error" && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{passwordMessage}</span>
              </div>
            )}

            <form onSubmit={handlePasswordSubmit} className="grid gap-4" noValidate>
              <PasswordInput
                id="currentPassword"
                label="Current password"
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
              <PasswordInput
                id="newPassword"
                label="New password"
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <PasswordInput
                id="confirmPassword"
                label="Confirm new password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              <ul className="space-y-1 text-xs" aria-label="Password requirements">
                <li className={passwordLengthValid ? "flex items-center gap-2 text-success" : "flex items-center gap-2 text-muted-foreground"}>
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>At least 8 characters</span>
                </li>
                <li className={passwordDiffers ? "flex items-center gap-2 text-success" : "flex items-center gap-2 text-muted-foreground"}>
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Different from your current password</span>
                </li>
                <li className={passwordsMatch ? "flex items-center gap-2 text-success" : "flex items-center gap-2 text-muted-foreground"}>
                  <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>Passwords match</span>
                </li>
              </ul>
              <div className="pt-2">
                <Button type="submit" className="min-h-11 gap-2" disabled={passwordSubmitting || !passwordValid}>
                  <KeyRound className="size-4" aria-hidden="true" />
                  <span>{passwordSubmitting ? "Updating..." : "Change password"}</span>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
