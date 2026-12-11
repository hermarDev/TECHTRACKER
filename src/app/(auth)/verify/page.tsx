"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, MailCheck } from "lucide-react";
import { PublicHeader } from "@/components/shell/PublicHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token")?.trim() ?? "";
  const [submitting, setSubmitting] = React.useState(false);
  const [verified, setVerified] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleVerify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = (await res.json()) as { error?: string; message?: string };
      if (!res.ok) {
        const message = body.error ?? "Invalid or expired verification token.";
        setError(message);
        toast.error(message);
        return;
      }
      setVerified(true);
      toast.success(body.message ?? "Email verified.");
    } catch {
      const message = "Network error. Please check your connection and try again.";
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-1 flex-col bg-background">
      <PublicHeader />
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-[480px] space-y-6">
          <div className="text-center">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              Verify your email
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Confirm your email address to activate your TechTracker account.
            </p>
          </div>

          <Card className="rounded-xl border-border bg-card shadow-xs">
            <CardContent className="p-6 sm:p-8">
              {verified ? (
                <div
                  role="status"
                  className="flex items-start gap-3 rounded-lg border border-success bg-success-fill px-4 py-3 text-sm text-success"
                >
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <div className="space-y-2">
                    <p className="font-medium">
                      Email verified. Your account is now active — you can sign in.
                    </p>
                    <Link
                      href="/login"
                      className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4"
                    >
                      Continue to sign in
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-3 rounded-lg border border-destructive bg-destructive-fill px-4 py-3 text-sm text-destructive"
                    >
                      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>{error}</span>
                    </div>
                  )}

                  {!token ? (
                    <div
                      role="alert"
                      className="flex items-start gap-3 rounded-lg border border-destructive bg-destructive-fill px-4 py-3 text-sm text-destructive"
                    >
                      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>
                        Missing verification token. Open the verification link from your email
                        inbox.
                      </span>
                    </div>
                  ) : (
                    <form onSubmit={handleVerify} className="space-y-4">
                      <p className="text-sm text-muted-foreground">
                        Click the button below to complete email verification for your account.
                      </p>
                      <Button
                        type="submit"
                        disabled={submitting}
                        className="min-h-11 w-full rounded-lg text-sm font-medium"
                      >
                        <MailCheck className="size-4" aria-hidden="true" />
                        {submitting ? "Verifying email..." : "Confirm email verification"}
                      </Button>
                    </form>
                  )}

                  <div className="text-center text-sm text-muted-foreground">
                    <Link
                      href="/login"
                      className="inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline"
                    >
                      Back to sign in
                    </Link>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-screen flex-1 items-center justify-center bg-background">
          <span className="text-sm text-muted-foreground">Loading...</span>
        </div>
      }
    >
      <VerifyEmailContent />
    </React.Suspense>
  );
}
