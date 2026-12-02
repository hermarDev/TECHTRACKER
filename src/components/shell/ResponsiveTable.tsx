import * as React from "react";
import { EmptyState } from "./EmptyState";
import { cn } from "cn";

export interface ResponsiveTableColumn<Row> {
  key: string;
  header: React.ReactNode;
  render: (row: Row) => React.ReactNode;
  mobileLabel?: string;
  rowHeader?: boolean;
  align?: "left" | "right";
}

export interface ResponsiveTableProps<Row> {
  caption: string;
  columns: ResponsiveTableColumn<Row>[];
  rows: Row[];
  getRowKey: (row: Row, index: number) => React.Key;
  emptyState?: React.ReactNode;
  className?: string;
}

export function ResponsiveTable<Row>({
  caption,
  columns,
  rows,
  getRowKey,
  emptyState,
  className,
}: ResponsiveTableProps<Row>) {
  if (rows.length === 0) {
    return <div data-testid="responsive-table" className={className}>{emptyState ?? <EmptyState kind="empty" />}</div>;
  }

  const titleColumnIndex = Math.max(0, columns.findIndex((column) => column.rowHeader));
  const titleColumn = columns[titleColumnIndex];

  return (
    <div data-testid="responsive-table" className={cn("min-w-0", className)}>
      <div
        role="region"
        aria-label={caption}
        tabIndex={0}
        data-testid="responsive-table-desktop"
        className="hidden max-w-full overflow-x-auto rounded-xl border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:block"
      >
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-muted/60 text-xs text-muted-foreground">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    "whitespace-nowrap px-4 py-3 font-medium",
                    column.align === "right" && "text-right",
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row, rowIndex) => (
              <tr key={getRowKey(row, rowIndex)} className="align-top">
                {columns.map((column, columnIndex) => {
                  const isRowHeader = column.rowHeader ?? columnIndex === 0;
                  const content = column.render(row);
                  return isRowHeader
                    ? <th key={column.key} scope="row" className={cn("px-4 py-3 font-medium text-foreground", column.align === "right" && "text-right")}>{content}</th>
                    : <td key={column.key} className={cn("px-4 py-3 text-foreground", column.align === "right" && "text-right")}>{content}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div data-testid="responsive-table-mobile" className="space-y-3 md:hidden">
        {rows.map((row, rowIndex) => (
          <article key={getRowKey(row, rowIndex)} data-testid="responsive-table-row" className="rounded-xl border border-border bg-card p-4">
            {titleColumn && <h2 className="mb-3 break-words text-sm font-semibold text-foreground">{titleColumn.render(row)}</h2>}
            <dl className="space-y-2">
              {columns.map((column, columnIndex) => {
                if ((column.rowHeader ?? columnIndex === 0) && columnIndex === titleColumnIndex) return null;
                return (
                  <div key={column.key} className="grid min-w-0 grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-3 text-sm">
                    <dt className="text-muted-foreground">{column.mobileLabel ?? (typeof column.header === "string" ? column.header : "Details")}</dt>
                    <dd className="min-w-0 break-words text-right text-foreground">{column.render(row)}</dd>
                  </div>
                );
              })}
            </dl>
          </article>
        ))}
      </div>
    </div>
  );
}
