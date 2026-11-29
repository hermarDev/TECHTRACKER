import * as React from "react";
import { cn } from "cn";

export interface StickyActionBarProps {
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
}

export function StickyActionBar({ children, className, contentClassName }: StickyActionBarProps) {
  return (
    <div
      data-testid="sticky-action-bar"
      className={cn("fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 border-t border-border bg-card/95 px-4 pt-3 safe-area-pb safe-area-x lg:static lg:bottom-0 lg:z-auto lg:border-0 lg:bg-transparent lg:p-0", className)}
    >
      <div className={cn("mx-auto flex w-full max-w-7xl flex-col gap-2 sm:flex-row sm:justify-end", contentClassName)}>{children}</div>
    </div>
  );
}
