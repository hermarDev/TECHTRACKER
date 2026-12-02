"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";

export const FORCE_PASSWORD_CHANGE_PATH = "/profile?forcePasswordChange=1";

const workspacePath = /^\/(admin|student|superadmin|dashboard|attendance|tasks|inspections|messages|notifications)(\/|$)/;

export function PasswordChangeGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (!workspacePath.test(pathname)) return children;

  return <WorkspaceSessionCheck key={pathname}>{children}</WorkspaceSessionCheck>;
}

function WorkspaceSessionCheck({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    async function checkSession() {
      try {
        const response = await fetch("/api/auth/me", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok) {
          const { user } = (await response.json()) as { user?: { mustChangePassword?: boolean } };
          if (controller.signal.aborted) return;
          if (user?.mustChangePassword === true) {
            router.replace(FORCE_PASSWORD_CHANGE_PATH);
            return;
          }
        }
      } catch {
        // The page handles unavailable sessions, and the API enforces any password change.
      }
      if (!controller.signal.aborted) setChecked(true);
    }

    void checkSession();
    return () => controller.abort();
  }, [router]);

  return checked ? children : (
    <main className="grid min-h-screen place-items-center p-4" role="status">
      Checking your session…
    </main>
  );
}
