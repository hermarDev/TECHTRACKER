"use client";

import * as React from "react";
import { Search } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

interface DataTableToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  searchLabel?: string;
  filters?: React.ReactNode;
  actions?: React.ReactNode;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  className?: string;
}

export function DataTableToolbar({
  search,
  onSearchChange,
  searchPlaceholder = "Search...",
  searchLabel,
  filters,
  actions,
  hasActiveFilters = false,
  onClearFilters,
  className,
}: DataTableToolbarProps) {
  return (
    <div data-testid="filter-bar" className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="flex flex-1 flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            className="min-h-11 pl-8 sm:h-11 sm:min-h-11 lg:h-9 lg:min-h-9"
            aria-label={searchLabel ?? searchPlaceholder}
            data-testid="filter-search"
          />
        </div>
        {filters}
        {hasActiveFilters && onClearFilters && (
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={onClearFilters}>
            Clear filters
          </Button>
        )}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
