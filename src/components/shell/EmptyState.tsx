import * as React from "react";
import { AlertCircle, Inbox, ListFilter, LoaderCircle, type LucideIcon } from "lucide-react";
import { cn } from "cn";

export type EmptyStateKind = "loading" | "error" | "filtered" | "empty";

const defaults: Record<EmptyStateKind, { title: string; description: string }> = {
  loading: { title: "Loading", description: "Please wait while this information loads." },
  error: { title: "Could not load this information", description: "Try again in a moment." },
  filtered: { title: "No matching results", description: "Change or clear the filters to see more results." },
  empty: { title: "Nothing here yet", description: "New information will appear here when available." },
};

const icons: Record<EmptyStateKind, LucideIcon> = {
  loading: LoaderCircle,
  error: AlertCircle,
  filtered: ListFilter,
  empty: Inbox,
};

export interface EmptyStateProps {
  kind: EmptyStateKind;
  title?: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  testId?: string;
}

export function EmptyState({ kind, title, description, action, className, testId = "empty-state" }: EmptyStateProps) {
  const Icon = icons[kind];
  const copy = defaults[kind];

  return (
    <div
      data-testid={testId}
      data-state={kind}
      role={kind === "loading" ? "status" : kind === "error" ? "alert" : undefined}
      aria-live={kind === "loading" ? "polite" : undefined}
      className={cn("flex min-h-36 flex-col items-center justify-center gap-2 p-6 text-center", className)}
    >
      <Icon className={cn("size-5 text-muted-foreground", kind === "loading" && "animate-spin")} aria-hidden="true" />
      <h2 className="text-sm font-semibold text-foreground">{title ?? copy.title}</h2>
      <div className="max-w-md text-sm text-muted-foreground">{description ?? copy.description}</div>
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
