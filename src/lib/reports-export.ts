type CsvRow = Record<string, unknown>;

function sanitizeCsvCell(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
}

/** CSV export used by the Technical Head overview download. */
export function generateCsv(rows: readonly CsvRow[]): string {
  if (rows.length === 0) return "";
  const fields = Object.keys(rows[0]);
  const serializeCell = (value: unknown) => {
    const safeValue = sanitizeCsvCell(value);
    const cell = safeValue == null ? "" : String(safeValue);
    return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
  };
  return [
    fields.map(serializeCell).join(","),
    ...rows.map((row) => fields.map((field) => serializeCell(row[field])).join(",")),
  ].join("\r\n");
}
