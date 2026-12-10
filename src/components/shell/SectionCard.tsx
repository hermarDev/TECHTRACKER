import * as React from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";

export interface SectionCardProps {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
  disclosure?: { open: boolean; onToggle: () => void };
}

export function SectionCard({ title, description, action, children, className, contentClassName, disclosure }: SectionCardProps) {
  const titleId = React.useId();
  const contentId = `${titleId}-content`;

  return (
    <section aria-labelledby={titleId} data-testid="section-card" className={cn("min-w-0 rounded-xl border border-border bg-card text-card-foreground shadow-xs", className)}>
      <header className={cn("flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5", disclosure?.open !== false && "border-b border-border")}>
        <div className="min-w-0">
          <h2 id={titleId} className="text-base font-semibold text-foreground">
            {disclosure ? (
              <button type="button" aria-expanded={disclosure.open} aria-controls={contentId} onClick={disclosure.onToggle} className="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {title}<ChevronDown aria-hidden="true" className={cn("size-4 shrink-0", disclosure.open && "rotate-180")} />
              </button>
            ) : title}
          </h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex min-w-0 flex-wrap items-center gap-2">{action}</div>}
      </header>
      <div id={disclosure ? contentId : undefined} hidden={disclosure ? !disclosure.open : undefined} className={cn("p-4 sm:p-5", contentClassName)}>{children}</div>
    </section>
  );
}
