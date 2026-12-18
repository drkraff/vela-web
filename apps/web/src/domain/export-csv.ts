import type { CurrencyCode, Quote } from "../types/models";
import { quoteTotalCents } from "./quote-logic";

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTING_RE = /[",\r\n]/;

export const QUOTES_CSV_HEADERS = [
  "Date",
  "Status",
  "Customer",
  "Job Title",
  "Lines",
  "Total",
  "Currency",
  "Archived",
  "Sent At",
  "Quote ID",
] as const;

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula
 * injection for string values starting with =, +, -, @, \t, or \r.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  const neutralized = FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
  if (NEEDS_QUOTING_RE.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function formatIsoDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Builds an RFC 4180 CSV export of quote history using a strict allowlist.
 * Never includes privateNote, photos, or internal provenance fields
 * (priceSource, quantitySource).
 */
export function buildQuotesCsv(quotes: Quote[], currencyCode: CurrencyCode): string {
  const headerRow = QUOTES_CSV_HEADERS.map(escapeCsvCell).join(",");
  const rows = quotes.map((quote) => {
    const activeLinesCount = quote.lineItems.filter((line) => line.optionRole !== "alt").length;
    const totalCents = Number.isFinite(quote.totalCents)
      ? quote.totalCents
      : quoteTotalCents(quote.lineItems);
    const totalFormatted = (totalCents / 100).toFixed(2);
    const quoteId = quote.serverId || quote.localId;

    return [
      escapeCsvCell(formatIsoDate(quote.createdAt)),
      escapeCsvCell(quote.status),
      escapeCsvCell(quote.customerName ?? ""),
      escapeCsvCell(quote.jobTitle ?? ""),
      escapeCsvCell(activeLinesCount),
      escapeCsvCell(totalFormatted),
      escapeCsvCell(currencyCode),
      escapeCsvCell(quote.isArchived ? "Yes" : "No"),
      escapeCsvCell(formatIsoDate(quote.sentAt)),
      escapeCsvCell(quoteId),
    ].join(",");
  });

  return [headerRow, ...rows].join("\r\n");
}

/**
 * Triggers a browser download of quote history as `vela-quotes-YYYY-MM-DD.csv`
 * and cleans up the temporary object URL.
 */
export function downloadQuotesCsv(
  quotes: Quote[],
  currencyCode: CurrencyCode,
  now = new Date(),
): void {
  const csv = buildQuotesCsv(quotes, currencyCode);
  const dateStamp = now.toISOString().slice(0, 10);
  const filename = `vela-quotes-${dateStamp}.csv`;
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
