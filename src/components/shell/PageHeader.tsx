import * as React from "react";
import { cn } from "cn";

export interface PageHeaderProps {
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, description, action, className }: PageHeaderProps) {
  const titleId = React.useId();

  return (
    <header
      aria-labelledby={titleId}
      data-testid="page-header"
      className={cn("mb-6 flex flex-wrap items-end justify-between gap-4", className)}
    >
      <div className="min-w-0">
        <h1 id={titleId} data-testid="page-header-title" className="text-2xl font-semibold tracking-tight text-foreground lg:text-[28px]">
          {title}
        </h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {action && <div data-testid="page-header-action" className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{action}</div>}
    </header>
  );
}
