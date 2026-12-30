export type OutputFormat = "table" | "json" | "csv";

export interface ColorStream {
  isTTY?: boolean;
  columns?: number;
}

export function colorEnabled(stream: ColorStream = process.stdout): boolean {
  return Boolean(stream.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";
}

export function paint(code: string, text: string, stream: ColorStream = process.stdout): string {
  return colorEnabled(stream) ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function formatTable(columns: string[], rows: Record<string, unknown>[]): string {
  if (columns.length === 0) return "";
  const widths = columns.map((column) => {
    let width = column.length;
    for (const row of rows) {
      const cell = formatCell(row[column]);
      const longest = Math.max(...cell.split("\n").map((line) => line.length));
      if (longest > width) width = longest;
    }
    return width;
  });
  const formatLine = (values: string[]) =>
    values
      .map((value, index) => value.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const header = formatLine(columns);
  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  const body = rows.map((row) => formatLine(columns.map((column) => formatCell(row[column]))));
  return [header, separator, ...body].join("\n");
}

export function formatCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscape(row[column])).join(","));
  }
  return lines.join("\n");
}

export function formatOutput(
  columns: string[],
  rows: Record<string, unknown>[],
  format: OutputFormat,
  jsonData: unknown = rows,
): string {
  if (format === "json") return JSON.stringify(jsonData, null, 2);
  if (format === "csv") return formatCsv(columns, rows);
  return formatTable(columns, rows);
}

export interface StatusLike {
  name: string;
  state: string;
  pid?: number;
  detail?: string;
}

export function printStatuses(statuses: StatusLike[], json = false): void {
  if (json) {
    console.log(JSON.stringify(statuses));
    return;
  }
  const width = Math.max(...statuses.map((status) => status.name.length), 1);
  for (const status of statuses) {
    const suffix = status.pid !== undefined ? ` pid=${status.pid}` : "";
    const detail = status.detail ? ` ${status.detail}` : "";
    const color = status.state === "running" ? "32" : status.state === "stopped" ? "2" : "33";
    console.log(
      `${paint("1;32", status.name.padEnd(width))} ${paint(color, status.state)}${paint("2", suffix + detail)}`,
    );
  }
}
