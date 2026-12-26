/**
 * SMS-04 / SMS-06 / SMS-07 / SMS-09: public approval HTML from the snapshot.
 * Lookup treats a past expires_at as expired even before the pg-boss job runs.
 * A second tap, or the opposite tap, does not flip approved/declined.
 * That repeat POST is 409 with the same decided page. GET of it stays 200.
 *
 * An issued token is served for any quote that still has it, including a
 * draft. linkOnly mints the link before the contractor marks the quote sent.
 * Unknown tokens and deleted quotes (the token row cascades away) are 404.
 * The HTML is the snapshot. If a draft's lines or total no longer match that
 * snapshot, the page shows a notice and refuses approve/decline until the
 * next Send refreshes it. Frozen quotes keep the snapshot (SYNC-06) and do
 * not consult live lines. This path does not write quote_snapshots.
 */

import { customerUnitLabel } from "../catalog/units.js";
import { LINE_ITEM_COLUMNS, type QuoteLineItemRow } from "../routes/quotes-payload.js";
import {
  approvalSeenMoney,
  customerQuoteMoneyChanged,
  type CustomerQuotePayload,
} from "./customer-payload.js";
import { buildQuoteSnapshotPayload, normalizeSnapshotBrand, type SnapshotQueryFn } from "./quote-snapshot.js";
import { quoteSendError, validSnapshotTotals } from "./send-readiness.js";
import { lineAmountCents } from "./option-groups.js";
import { isFrozenQuoteStatus } from "./statuses.js";
import {
  formatMoneyCents,
  formatVatPercent,
  parseCountryCode,
  parseCurrencyCode,
  parseVatPercent,
  taxLabelForCountry,
  type CurrencyCode,
} from "../money/currency.js";
import { quoteVatTotals } from "../money/vat.js";
import { capitalizeItemName } from "./customer-fields.js";
import type { CustomerLineItemPayload } from "./customer-payload.js";
import { hashApprovalToken, isApprovalTokenShape } from "./approval-token.js";
import { APPROVAL_REFERRER_POLICY } from "./approval-security.js";

export const APPROVAL_NOT_FOUND_MESSAGE = "This quote could not be found.";
export const APPROVAL_EXPIRED_MESSAGE = "This quote has expired";
export const APPROVAL_UPDATED_MESSAGE =
  "This quote was updated, ask your contractor for the latest version";

export const SELECT_APPROVAL_QUOTE_SQL = `SELECT
    q.customer_phone, q.customer_name, q.job_title, q.total_cents,
    q.client_sentence, q.exclusions, q.rooms,
    c.display_name, c.trade, c.currency_code, c.vat_percent, c.country_code
  FROM quotes q
  JOIN contractors c ON c.id = q.contractor_id
  WHERE q.id = $1`;

export const SELECT_APPROVAL_LINES_SQL = `SELECT ${LINE_ITEM_COLUMNS}
  FROM quote_line_items
  WHERE quote_id = $1
  ORDER BY created_at ASC`;

export const SELECT_APPROVAL_SQL = `SELECT
    t.expires_at,
    t.quote_id,
    s.payload,
    s.contractor_display_name,
    s.contractor_trade,
    q.status,
    q.approved_at,
    q.declined_at
  FROM quote_approval_tokens t
  JOIN quote_snapshots s ON s.id = t.snapshot_id
  JOIN quotes q ON q.id = t.quote_id
  WHERE t.token_hash = $1`;

export const SELECT_APPROVAL_FOR_UPDATE_SQL = `${SELECT_APPROVAL_SQL}
  FOR UPDATE OF q`;

/**
 * First approval only. Decided and expired quotes cannot flip.
 * A draft (or any other still-open status) is decided in place and stamped
 * sent_at when that column is still null, so history matches a send.
 */
export const MARK_QUOTE_APPROVED_SQL = `UPDATE quotes
  SET status = 'approved',
      approved_at = COALESCE(approved_at, $2),
      sent_at = COALESCE(sent_at, $2)
  WHERE id = $1
    AND status NOT IN ('approved', 'declined', 'expired')
  RETURNING approved_at`;

/**
 * First decline only. Decided and expired quotes cannot flip.
 * sent_at is filled when it is still null (draft link, not yet marked sent).
 */
export const MARK_QUOTE_DECLINED_SQL = `UPDATE quotes
  SET status = 'declined',
      declined_at = COALESCE(declined_at, $2),
      sent_at = COALESCE(sent_at, $2)
  WHERE id = $1
    AND status NOT IN ('approved', 'declined', 'expired')
  RETURNING declined_at`;

export type ApprovalAction = "approve" | "decline";

export type ApprovalPageLine = {
  name: string;
  quantityLabel: string;
  unitPriceLabel: string;
  amountLabel: string;
  isTbd: boolean;
  roomName: string | null;
};

export type ApprovalPageModel = {
  contractorName: string | null;
  trade: string | null;
  clientSentence: string | null;
  exclusions: string | null;
  customerName: string | null;
  jobTitle: string | null;
  lines: ApprovalPageLine[];
  tbdCount: number;
  subtotalLabel: string;
  vatLabel: string | null;
  vatPercent: number | null;
  taxLabel: string;
  totalLabel: string;
  isRtl: boolean;
  token: string;
  seen: string;
};

export type ApprovalView =
  | { kind: "not_found" }
  | { kind: "expired" }
  | { kind: "open"; page: ApprovalPageModel }
  | { kind: "updated" }
  | { kind: "approved"; page: ApprovalPageModel; decidedAt: string | null; alreadyDecided?: boolean }
  | { kind: "declined"; page: ApprovalPageModel; decidedAt: string | null; alreadyDecided?: boolean };

export type ApprovalHttpResult = {
  status: number;
  html: string;
};

type ApprovalRow = {
  expires_at: Date | string;
  quote_id: string;
  payload: unknown;
  contractor_display_name: string | null;
  contractor_trade: string | null;
  status: string;
  approved_at: Date | string | null;
  declined_at: Date | string | null;
};

const TRADE_LABELS: Record<string, string> = {
  plumbing: "Plumbing",
  electrical: "Electrical",
  hvac: "HVAC",
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Blank / unknown prices stay blank — never $0.00 on a line. */
export function formatApprovalLineMoney(
  cents: number | null | undefined,
  currency: CurrencyCode = "USD",
): string {
  if (cents == null || cents === 0) {
    return "";
  }
  return formatMoneyCents(cents, currency);
}

export function formatApprovalDollars(cents: number): string {
  return formatMoneyCents(cents, "USD");
}

export function formatApprovalTrade(trade: string | null | undefined): string | null {
  if (trade == null) {
    return null;
  }
  const trimmed = trade.trim();
  if (trimmed === "") {
    return null;
  }
  const mapped = TRADE_LABELS[trimmed.toLowerCase()];
  if (mapped) {
    return mapped;
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatApprovalDisplayName(
  displayName: string | null | undefined,
): string | null {
  if (displayName == null) {
    return null;
  }
  const trimmed = displayName.trim();
  return trimmed === "" ? null : trimmed;
}

export function formatDecisionTimestamp(value: Date): string {
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  const hh = String(value.getUTCHours()).padStart(2, "0");
  const mm = String(value.getUTCMinutes()).padStart(2, "0");
  return `${value.getUTCDate()} ${months[value.getUTCMonth()]} ${value.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

function quantityLabel(quantity: number, unit: string | null): string {
  if (!unit) return String(quantity);
  const label = customerUnitLabel(unit);
  return label ? `${quantity} ${label}` : `${quantity} ${unit}`;
}

/**
 * A number is a quantity. Snapshots written before the pool parsed numeric
 * columns may still store decimal text ("10.00", "0.50"). Anything else is
 * not a quantity.
 */
function parseSnapshotQuantity(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) {
    return null;
  }
  return Math.round(n * 100) / 100;
}

export function parseSnapshotPayload(value: unknown): CustomerQuotePayload | null {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.rounding !== undefined && obj.rounding !== "half-up") return null;
  if (!Array.isArray(obj.lineItems)) {
    return null;
  }
  if (typeof obj.totalCents !== "number" || !Number.isInteger(obj.totalCents) || obj.totalCents < 0) {
    return null;
  }
  const lineItems: CustomerLineItemPayload[] = [];
  for (const entry of obj.lineItems) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      return null;
    }
    const line = entry as Record<string, unknown>;
    const quantity = parseSnapshotQuantity(line.quantity);
    if (typeof line.name !== "string" || quantity == null) {
      return null;
    }
    let unitPriceCents: number | null;
    if (line.unitPriceCents === null) {
      unitPriceCents = null;
    } else if (typeof line.unitPriceCents === "number") {
      unitPriceCents = line.unitPriceCents;
    } else {
      return null;
    }
    lineItems.push({
      name: line.name,
      quantity,
      unitPriceCents,
      unit: typeof line.unit === "string" ? line.unit : null,
      roomName: typeof line.roomName === "string" && line.roomName.trim() !== ""
        ? line.roomName
        : null,
    });
  }
  const vatPercent = parseVatPercent(obj.vatPercent);
  const currencyCode = obj.currencyCode === "ILS" || obj.currencyCode === "USD"
    ? obj.currencyCode
    : "USD";
  return {
    ...(obj.rounding === "half-up" ? { rounding: obj.rounding } : {}),
    customerPhone: typeof obj.customerPhone === "string" ? obj.customerPhone : null,
    customerName: typeof obj.customerName === "string" && obj.customerName.trim() !== ""
      ? obj.customerName.trim()
      : null,
    jobTitle: typeof obj.jobTitle === "string" && obj.jobTitle.trim() !== ""
      ? obj.jobTitle.trim()
      : null,
    totalCents: obj.totalCents,
    clientSentence: typeof obj.clientSentence === "string" && obj.clientSentence.trim() !== ""
      ? obj.clientSentence
      : null,
    exclusions: typeof obj.exclusions === "string" && obj.exclusions.trim() !== ""
      ? obj.exclusions.trim()
      : null,
    currencyCode,
    vatPercent,
    countryCode: parseCountryCode(obj.countryCode),
    lineItems,
  };
}

const HEBREW_RE = /[\u0590-\u05FF]/;

function hasHebrewText(parts: Array<string | null | undefined>): boolean {
  return parts.some((part) => typeof part === "string" && HEBREW_RE.test(part));
}

function tbdDisclaimer(count: number): string {
  return `Excludes ${count} TBD ${count === 1 ? "item" : "items"}`;
}

export function approvalPageModel(args: {
  payload: CustomerQuotePayload;
  contractorDisplayName: string | null;
  contractorTrade: string | null;
  token: string;
}): ApprovalPageModel {
  const currency = args.payload.currencyCode === "ILS" ? "ILS" : "USD";
  const contractorName = formatApprovalDisplayName(args.contractorDisplayName);
  const totals = args.payload.vatPercent == null
    ? null
    : quoteVatTotals(args.payload.totalCents, args.payload.vatPercent);
  const lines: ApprovalPageLine[] = args.payload.lineItems.map((item) => {
    const isTbd = item.unitPriceCents == null || item.unitPriceCents === 0;
    return {
      name: capitalizeItemName(item.name),
      quantityLabel: quantityLabel(item.quantity, item.unit),
      unitPriceLabel: formatApprovalLineMoney(item.unitPriceCents, currency),
      amountLabel: formatApprovalLineMoney(
        isTbd ? null : args.payload.rounding === "half-up"
          ? lineAmountCents(item) : Math.round(item.unitPriceCents! * item.quantity),
        currency,
      ),
      isTbd,
      roomName: item.roomName,
    };
  });
  const tbdCount = lines.filter((line) => line.isTbd).length;
  const isRtl = hasHebrewText([
    contractorName,
    args.payload.customerName,
    args.payload.jobTitle,
    args.payload.clientSentence,
    args.payload.exclusions,
    ...args.payload.lineItems.flatMap((item) => [item.name, item.roomName]),
  ]);
  return {
    contractorName,
    trade: formatApprovalTrade(args.contractorTrade),
    clientSentence: args.payload.clientSentence,
    exclusions: args.payload.exclusions,
    customerName: args.payload.customerName,
    jobTitle: args.payload.jobTitle ?? null,
    lines,
    tbdCount,
    subtotalLabel: formatMoneyCents(args.payload.totalCents, currency),
    vatPercent: totals ? totals.vatPercent : null,
    vatLabel: totals ? formatMoneyCents(totals.vatCents, currency) : null,
    taxLabel: taxLabelForCountry(args.payload.countryCode),
    totalLabel: formatMoneyCents(totals ? totals.totalCents : args.payload.totalCents, currency),
    isRtl,
    token: args.token,
    seen: approvalSeenMoney(args.payload),
  };
}

function asDate(value: Date | string | null): Date | null {
  if (value == null) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Approved and declined stay visible after the TTL. A quote whose token is
 * past expires_at, or whose status is already expired, is expired even when
 * the pg-boss job has not run. Every other status with this token is open,
 * including drafts. The page model is the snapshot payload.
 */
export function classifyApprovalRow(
  row: ApprovalRow,
  now: Date,
  token: string,
): ApprovalView {
  const payload = parseSnapshotPayload(row.payload);
  const expiresAt = asDate(row.expires_at);
  if (!payload || !expiresAt) {
    return { kind: "not_found" };
  }
  const page = approvalPageModel({
    payload,
    contractorDisplayName: row.contractor_display_name,
    contractorTrade: row.contractor_trade,
    token,
  });
  if (row.status === "approved") {
    const decided = asDate(row.approved_at);
    return {
      kind: "approved",
      page,
      decidedAt: decided ? formatDecisionTimestamp(decided) : null,
    };
  }
  if (row.status === "declined") {
    const decided = asDate(row.declined_at);
    return {
      kind: "declined",
      page,
      decidedAt: decided ? formatDecisionTimestamp(decided) : null,
    };
  }
  if (row.status === "expired" || expiresAt.getTime() <= now.getTime()) {
    return { kind: "expired" };
  }
  return { kind: "open", page };
}

const PAGE_STYLE = `*{box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,Inter,"Segoe UI",Helvetica,Arial,sans-serif;background:#0F0F0F;color:#fff;margin:0;padding:0 16px 56px;line-height:1.45;-webkit-font-smoothing:antialiased}
.bar{position:fixed;top:0;left:0;right:0;height:4px;background:#FF6B2C;z-index:10}
.wrap{max-width:560px;margin:0 auto;padding-top:24px}
.hero{background:#181818;border:1px solid #2E2E2E;border-radius:18px;padding:20px;margin-bottom:20px}
.hero-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
h1{font-size:1.45rem;font-weight:700;letter-spacing:-0.02em;margin:0;color:#fff}
.trade{display:inline-block;margin:8px 0 0;padding:3px 10px;border-radius:999px;background:rgba(255,107,44,.14);border:1px solid rgba(255,107,44,.32);color:#FF7D45;font-size:.72rem;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.hero-meta{text-align:end;flex-shrink:0}
.eyebrow{font-size:.7rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#FF6B2C;margin:0 0 4px}
.hero-total{font-size:1.35rem;font-weight:700;color:#fff;font-variant-numeric:tabular-nums;margin:0}
.hero-tbd{font-size:.72rem;font-weight:600;color:#FF7D45;margin:3px 0 0}
.prepared{margin-top:14px;padding-top:12px;border-top:1px solid #2E2E2E}
.prepared-label{font-size:.68rem;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#7A7A7A;margin:0 0 2px}
.prepared-name{font-size:1rem;font-weight:600;color:#fff;margin:0}
.prepared-job{font-size:.88rem;color:#A8A8A8;margin:2px 0 0}
.decision{padding:14px 16px;border-radius:14px;font-size:.95rem;font-weight:600;margin:0 0 18px;border:1px solid rgba(111,207,151,.35);background:rgba(111,207,151,.12);color:#6FCF97}
.decision.declined{border-color:rgba(227,93,93,.35);background:rgba(227,93,93,.12);color:#E35D5D}
.room-head{display:flex;justify-content:space-between;align-items:center;margin:20px 2px 10px;font-size:.74rem;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#A8A8A8}
.cards{display:flex;flex-direction:column;gap:8px}
.card{display:flex;justify-content:space-between;align-items:center;gap:12px;background:#1E1E1E;border:1px solid #2E2E2E;border-radius:16px;padding:14px 16px}
.card.tbd{border-inline-start:3px solid #FF6B2C}
.card-main{min-width:0;flex:1}
.card-name{font-size:1rem;font-weight:600;color:#fff;margin:0}
.card-sub{font-size:.82rem;color:#A8A8A8;margin:3px 0 0;font-variant-numeric:tabular-nums}
.card-amt{font-size:1.05rem;font-weight:700;color:#fff;white-space:nowrap;font-variant-numeric:tabular-nums}
.card-amt.tbd{color:#FF7D45;font-size:.9rem}
.summary{background:#181818;border:1px solid #3F3F3F;border-inline-start:4px solid #FF6B2C;border-radius:16px;padding:16px 18px;margin:20px 0}
.total-row{display:flex;justify-content:space-between;align-items:baseline;font-size:.92rem;color:#A8A8A8;margin:0 0 8px;font-variant-numeric:tabular-nums}
.total{display:flex;justify-content:space-between;align-items:baseline;font-size:1.35rem;font-weight:700;color:#fff;margin:6px 0 0;padding-top:10px;border-top:1px solid #2E2E2E;font-variant-numeric:tabular-nums}
.total.solo{margin:0;padding-top:0;border-top:0}
.total-label{font-size:.82rem;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#A8A8A8}
.tbd-note{font-size:.78rem;font-weight:600;color:#FF7D45;margin:6px 0 0}
.assumptions{background:#181818;border:1px solid #2E2E2E;border-radius:16px;padding:14px 16px;margin:0 0 12px}
.assumptions h2{font-size:.72rem;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#A8A8A8;margin:0 0 6px}
.sentence{white-space:pre-wrap;margin:0;font-size:.92rem;color:#E5E5E5}
.actions{display:flex;flex-direction:column;gap:10px;margin-top:22px}
.actions form{margin:0}
button{appearance:none;width:100%;min-height:52px;font-size:1rem;border-radius:14px;font-weight:700;cursor:pointer;font-family:inherit}
.approve{background:#FF6B2C;color:#0F0F0F;border:0}
.decline{background:#1E1E1E;color:#A8A8A8;border:1px solid #2E2E2E}
.neutral-card{background:#181818;border:1px solid #2E2E2E;border-radius:18px;padding:28px 20px;margin:48px 0;text-align:center}
.neutral{font-size:1.05rem;color:#E5E5E5;margin:0}
.foot{margin-top:32px;padding-top:14px;border-top:1px solid #222;text-align:center;font-size:.75rem;color:#7A7A7A}
@media print{
  body{background:#fff;color:#111827;padding:0}
  .bar{position:static;height:4px;margin-bottom:12px}
  .wrap{max-width:none;padding-top:0}
  .hero,.card,.summary,.assumptions,.neutral-card{background:#fff;border-color:#d1d5db;color:#111827}
  h1,.hero-total,.prepared-name,.card-name,.card-amt,.total,.neutral{color:#111827}
  .card-sub,.prepared-job,.total-row,.sentence,.foot,.prepared-label,.total-label,.room-head,.assumptions h2{color:#4b5563}
  .trade{background:#fff7ed;border-color:#fdba74;color:#c2410c}
  .card-amt.tbd,.hero-tbd,.tbd-note,.eyebrow{color:#c2410c}
  .actions{display:none!important}
  .hero,.card,.summary,.assumptions{break-inside:avoid;page-break-inside:avoid}
}`;

function htmlDocument(title: string, main: string, isRtl = false): string {
  const langAttr = isRtl ? ` lang="he" dir="rtl"` : ` lang="en"`;
  return `<!DOCTYPE html>
<html${langAttr}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="${APPROVAL_REFERRER_POLICY}">
<meta name="theme-color" content="#0F0F0F">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="bar"></div>
<main class="wrap">
${main}
<footer class="foot">Prepared with Vela</footer>
</main>
</body>
</html>
`;
}

export function renderNotFoundPage(): string {
  return htmlDocument(
    "Quote",
    `<div class="neutral-card"><p class="neutral">${escapeHtml(APPROVAL_NOT_FOUND_MESSAGE)}</p></div>`,
  );
}

export function renderExpiredPage(): string {
  return htmlDocument(
    "Quote",
    `<div class="neutral-card"><p class="neutral">${escapeHtml(APPROVAL_EXPIRED_MESSAGE)}</p></div>`,
  );
}

export function renderUpdatedPage(): string {
  return htmlDocument(
    "Quote",
    `<div class="neutral-card"><p class="neutral">${escapeHtml(APPROVAL_UPDATED_MESSAGE)}</p></div>`,
  );
}

function groupApprovalLines(
  lines: ApprovalPageLine[],
): Array<{ heading: string | null; lines: ApprovalPageLine[] }> {
  const hasRoom = lines.some((line) => line.roomName);
  if (!hasRoom) {
    return [{ heading: null, lines }];
  }
  const order: string[] = [];
  const buckets = new Map<string, ApprovalPageLine[]>();
  const ungrouped: ApprovalPageLine[] = [];
  for (const line of lines) {
    if (!line.roomName) {
      ungrouped.push(line);
      continue;
    }
    const existing = buckets.get(line.roomName);
    if (existing) {
      existing.push(line);
    } else {
      order.push(line.roomName);
      buckets.set(line.roomName, [line]);
    }
  }
  const sections = order.map((roomName) => ({
    heading: roomName,
    lines: buckets.get(roomName) ?? [],
  }));
  if (ungrouped.length > 0) {
    sections.push({ heading: "Job", lines: ungrouped });
  }
  return sections;
}

function renderLineCard(line: ApprovalPageLine): string {
  const detail = line.unitPriceLabel
    ? `${line.quantityLabel} × ${line.unitPriceLabel}`
    : `${line.quantityLabel} · price TBD`;
  const amtHtml = line.isTbd
    ? `<div class="card-amt tbd">TBD</div>`
    : `<div class="card-amt">${escapeHtml(line.amountLabel)}</div>`;
  return `<div class="card${line.isTbd ? " tbd" : ""}">
<div class="card-main">
<p class="card-name">${escapeHtml(line.name)}</p>
<p class="card-sub">${escapeHtml(detail)}</p>
</div>
${amtHtml}
</div>`;
}

function renderQuoteBody(page: ApprovalPageModel, decisionHtml: string, actionsHtml: string): string {
  const title = page.contractorName ?? "Quote";
  const trade = page.trade ? `<p class="trade">${escapeHtml(page.trade)}</p>` : "";
  const preparedParts: string[] = [];
  if (page.customerName) {
    preparedParts.push(`<p class="prepared-name">${escapeHtml(page.customerName)}</p>`);
  }
  if (page.jobTitle) {
    preparedParts.push(`<p class="prepared-job">${escapeHtml(page.jobTitle)}</p>`);
  }
  const prepared = preparedParts.length > 0
    ? `<div class="prepared"><p class="prepared-label">Prepared for</p>${preparedParts.join("")}</div>`
    : "";
  const tbdText = page.tbdCount > 0 ? tbdDisclaimer(page.tbdCount) : null;
  const heroTbd = tbdText ? `<p class="hero-tbd">${escapeHtml(tbdText)}</p>` : "";
  const summaryTbd = tbdText ? `<p class="tbd-note">${escapeHtml(tbdText)}</p>` : "";
  const sentence = page.clientSentence
    ? `<section class="assumptions"><h2>Note</h2><p class="sentence">${escapeHtml(page.clientSentence)}</p></section>`
    : "";
  const excluded = page.exclusions
    ? `<section class="assumptions"><h2>Not included</h2><p class="sentence">${escapeHtml(page.exclusions)}</p></section>`
    : "";
  const hasTax = page.vatLabel != null && page.vatPercent != null;
  const subtotalHtml = hasTax
    ? `<p class="total-row"><span>Subtotal</span><span>${escapeHtml(page.subtotalLabel)}</span></p>`
    : "";
  const vatHtml = hasTax
    ? `<p class="total-row"><span>${escapeHtml(page.taxLabel)} ${formatVatPercent(page.vatPercent!)}%</span><span>${escapeHtml(page.vatLabel!)}</span></p>`
    : "";
  const sectionsHtml = groupApprovalLines(page.lines).map((section) => {
    const heading = section.heading
      ? `<div class="room-head"><span>${escapeHtml(section.heading)}</span></div>`
      : "";
    return `${heading}<div class="cards">${section.lines.map(renderLineCard).join("")}</div>`;
  }).join("");
  return htmlDocument(
    title,
    `<header class="hero">
<div class="hero-top">
<div>
<h1>${escapeHtml(title)}</h1>
${trade}
</div>
<div class="hero-meta">
<p class="eyebrow">Estimate</p>
<p class="hero-total">${escapeHtml(page.totalLabel)}</p>
${heroTbd}
</div>
</div>
${prepared}
</header>
${decisionHtml}
${sectionsHtml}
<section class="summary">
${subtotalHtml}
${vatHtml}
<p class="total${hasTax ? "" : " solo"}"><span class="total-label">Total</span><span>${escapeHtml(page.totalLabel)}</span></p>
${summaryTbd}
</section>
${sentence}
${excluded}
${actionsHtml}`,
    page.isRtl,
  );
}

function actionForms(page: ApprovalPageModel): string {
  const encoded = escapeHtml(encodeURIComponent(page.token));
  const seen = escapeHtml(page.seen);
  return `<div class="actions">
<form method="post" action="/q/${encoded}/approve"><input type="hidden" name="seen" value="${seen}"><button class="approve" type="submit">Approve</button></form>
<form method="post" action="/q/${encoded}/decline"><input type="hidden" name="seen" value="${seen}"><button class="decline" type="submit">Decline</button></form>
</div>`;
}

export function renderApprovalView(view: ApprovalView): ApprovalHttpResult {
  if (view.kind === "not_found") {
    return { status: 404, html: renderNotFoundPage() };
  }
  if (view.kind === "expired") {
    return { status: 200, html: renderExpiredPage() };
  }
  if (view.kind === "updated") {
    return { status: 200, html: renderUpdatedPage() };
  }
  if (view.kind === "approved") {
    const when = view.decidedAt ? ` ${view.decidedAt}` : "";
    return {
      status: 200,
      html: renderQuoteBody(
        view.page,
        `<p class="decision">${escapeHtml(`You approved this quote.${when}`)}</p>`,
        "",
      ),
    };
  }
  if (view.kind === "declined") {
    const when = view.decidedAt ? ` ${view.decidedAt}` : "";
    return {
      status: 200,
      html: renderQuoteBody(
        view.page,
        `<p class="decision declined">${escapeHtml(`You declined this quote.${when}`)}</p>`,
        "",
      ),
    };
  }
  return {
    status: 200,
    html: renderQuoteBody(view.page, "", actionForms(view.page)),
  };
}

async function loadApprovalRow(
  queryFn: SnapshotQueryFn,
  tokenHash: string,
  forUpdate: boolean,
): Promise<ApprovalRow | null> {
  const sql = forUpdate ? SELECT_APPROVAL_FOR_UPDATE_SQL : SELECT_APPROVAL_SQL;
  const result = await queryFn(sql, [tokenHash]);
  if (result.rows.length === 0) {
    return null;
  }
  return result.rows[0] as ApprovalRow;
}

type LiveQuoteRow = {
  customer_phone: string | null;
  customer_name: string | null;
  job_title?: string | null;
  total_cents: number;
  client_sentence: string | null;
  exclusions: string | null;
  display_name?: string | null;
  trade?: string | null;
  currency_code?: string | null;
  vat_percent?: string | number | null;
  country_code?: string | null;
  rooms: unknown;
};

export async function draftSnapshotIsStale(
  queryFn: SnapshotQueryFn,
  row: ApprovalRow,
): Promise<boolean> {
  const issued = parseSnapshotPayload(row.payload);
  if (!issued || quoteSendError(issued.lineItems)) return true;
  const quoteResult = await queryFn(SELECT_APPROVAL_QUOTE_SQL, [row.quote_id]);
  if (quoteResult.rows.length === 0) return true;
  const live = quoteResult.rows[0] as LiveQuoteRow;
  if (live.vat_percent != null && parseVatPercent(live.vat_percent) == null) return true;
  const issuedBrand = normalizeSnapshotBrand(row.contractor_display_name, row.contractor_trade);
  const liveBrand = normalizeSnapshotBrand(live.display_name, live.trade);
  if (live.display_name !== undefined && liveBrand.displayName !== issuedBrand.displayName) return true;
  if (live.trade !== undefined && liveBrand.trade !== issuedBrand.trade) return true;
  const lineResult = await queryFn(SELECT_APPROVAL_LINES_SQL, [row.quote_id]);
  const current = buildQuoteSnapshotPayload({
    quote: {
      customer_phone: live.customer_phone,
      customer_name: live.customer_name,
      job_title: live.job_title ?? null,
      total_cents: live.total_cents,
      client_sentence: live.client_sentence,
      exclusions: live.exclusions,
      private_note: null,
      rooms: live.rooms,
    },
    lineItems: lineResult.rows as QuoteLineItemRow[],
    currencyCode: live.currency_code === undefined ? issued.currencyCode : parseCurrencyCode(live.currency_code),
    vatPercent: live.vat_percent === undefined ? issued.vatPercent : parseVatPercent(live.vat_percent),
    countryCode: live.country_code === undefined ? issued.countryCode : parseCountryCode(live.country_code),
  });
  return !validSnapshotTotals(current) || customerQuoteMoneyChanged(issued, current);
}

async function resolveApprovalView(
  queryFn: SnapshotQueryFn,
  row: ApprovalRow,
  now: Date,
  token: string,
): Promise<ApprovalView> {
  const classified = classifyApprovalRow(row, now, token);
  if (classified.kind !== "open" || isFrozenQuoteStatus(row.status)) {
    return classified;
  }
  if (await draftSnapshotIsStale(queryFn, row)) {
    return { kind: "updated" };
  }
  return classified;
}

export async function viewApproval(
  queryFn: SnapshotQueryFn,
  token: string,
  now: Date,
): Promise<ApprovalView> {
  if (!isApprovalTokenShape(token)) {
    return { kind: "not_found" };
  }
  const row = await loadApprovalRow(queryFn, hashApprovalToken(token), false);
  if (!row) {
    return { kind: "not_found" };
  }
  return resolveApprovalView(queryFn, row, now, token);
}

/**
 * The decision was already on the row before this POST wrote anything.
 * GET does not set this, so the same page stays 200 there.
 */
function flagAlreadyDecided(view: ApprovalView): ApprovalView {
  if (view.kind === "approved" || view.kind === "declined") {
    return { ...view, alreadyDecided: true };
  }
  return view;
}

/**
 * One-tap approve or decline. Decided quotes stay decided. Expired quotes
 * are not approved. A draft decision also stamps sent_at when it is null.
 * The snapshot row is never updated.
 */
export async function decideApproval(
  queryFn: SnapshotQueryFn,
  token: string,
  action: ApprovalAction,
  now: Date,
  seen?: string,
): Promise<ApprovalView> {
  if (!isApprovalTokenShape(token)) {
    return { kind: "not_found" };
  }
  const tokenHash = hashApprovalToken(token);
  const locked = await loadApprovalRow(queryFn, tokenHash, true);
  if (!locked) return { kind: "not_found" };
  const row = await loadApprovalRow(queryFn, tokenHash, false);
  if (!row || row.quote_id !== locked.quote_id) {
    return { kind: "not_found" };
  }
  const current = await resolveApprovalView(queryFn, row, now, token);
  if (current.kind !== "open") {
    return flagAlreadyDecided(current);
  }
  if (seen !== current.page.seen) {
    return { kind: "updated" };
  }
  const sql = action === "approve" ? MARK_QUOTE_APPROVED_SQL : MARK_QUOTE_DECLINED_SQL;
  const updated = await queryFn(sql, [row.quote_id, now]);
  if (updated.rows.length === 0) {
    const again = await loadApprovalRow(queryFn, tokenHash, false);
    if (!again) {
      return { kind: "not_found" };
    }
    return flagAlreadyDecided(await resolveApprovalView(queryFn, again, now, token));
  }
  const decidedAt = asDate(
    (updated.rows[0] as { approved_at?: Date | string | null; declined_at?: Date | string | null })[
      action === "approve" ? "approved_at" : "declined_at"
    ] ?? null,
  );
  if (action === "approve") {
    return {
      kind: "approved",
      page: current.page,
      decidedAt: decidedAt ? formatDecisionTimestamp(decidedAt) : null,
    };
  }
  return {
    kind: "declined",
    page: current.page,
    decidedAt: decidedAt ? formatDecisionTimestamp(decidedAt) : null,
  };
}

export async function approvalHttpResult(args: {
  token: string;
  action?: ApprovalAction;
  seen?: string;
  queryFn: SnapshotQueryFn;
  now: Date;
}): Promise<ApprovalHttpResult> {
  const view = args.action
    ? await decideApproval(args.queryFn, args.token, args.action, args.now, args.seen)
    : await viewApproval(args.queryFn, args.token, args.now);
  const rendered = renderApprovalView(view);
  if (
    args.action &&
    (view.kind === "updated" ||
      ((view.kind === "approved" || view.kind === "declined") && view.alreadyDecided))
  ) {
    return { status: 409, html: rendered.html };
  }
  return rendered;
}
