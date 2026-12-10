import Link from "next/link";
import { LayoutDashboard, LogIn } from "lucide-react";
import { BrandLogo } from "./BrandLogo";
import { ThemeToggle } from "./ThemeToggle";
import { buttonVariants } from "@/components/ui/button";
import type { Role } from "@/lib/types";
import { roleDashboardPath } from "@/lib/types";
import { cn } from "cn";

const ROLE_LABEL: Record<string, string> = {
  SUPERADMIN: "Technical Head console",
  ADMIN: "Technical Staff dashboard",
  STUDENT: "Student dashboard",
};

/**
 * Shared institutional public header for landing and auth entry routes.
 */
export function PublicHeader({
  sessionRole,
  showSignIn = true,
}: {
  sessionRole?: Role | null;
  showSignIn?: boolean;
}) {
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 lg:px-8">
        <Link href="/" className="flex min-h-11 min-w-11 items-center gap-3 rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card">
          <BrandLogo />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-foreground">TechTracker</p>
            <p className="truncate text-xs text-muted-foreground">ACLC College of Mandaue</p>
          </div>
        </Link>

        <nav aria-label="Account entry" className="flex items-center gap-1.5 sm:gap-2.5">
          <div className="[&>div>button+button]:hidden sm:[&>div>button+button]:inline-flex">
            <ThemeToggle />
          </div>
          {sessionRole ? (
            <Link
              href={roleDashboardPath(sessionRole)}
              className={cn(buttonVariants({ variant: "default" }), "gap-2")}
            >
              <LayoutDashboard className="size-4" aria-hidden="true" />
              <span className="hidden sm:inline">
                {ROLE_LABEL[sessionRole] ?? "Dashboard"}
              </span>
              <span className="sm:hidden">Dashboard</span>
            </Link>
          ) : (
            showSignIn && (
              <Link href="/login" className={cn(buttonVariants({ variant: "default" }), "gap-2")}>
                <LogIn className="size-4" aria-hidden="true" />
                <span>Sign in</span>
              </Link>
            )
          )}
        </nav>
      </div>
    </header>
  );
}
