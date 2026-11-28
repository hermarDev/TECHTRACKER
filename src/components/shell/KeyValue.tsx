import * as React from "react";
import { cn } from "cn";

export interface KeyValueProps {
  label: React.ReactNode;
  value: React.ReactNode;
  className?: string;
  valueClassName?: string;
}

export function KeyValue({ label, value, className, valueClassName }: KeyValueProps) {
  return (
    <div data-testid="key-value" className={cn("grid min-w-0 gap-1", className)}>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 break-words text-sm text-foreground", valueClassName)}>{value}</dd>
    </div>
  );
}
