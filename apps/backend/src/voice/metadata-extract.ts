import {
  CUSTOMER_NAME_MAX_LENGTH,
  JOB_TITLE_MAX_LENGTH,
  normalizeCustomerName,
  normalizeJobTitle,
} from "../quotes/customer-fields.js";

/**
 * Currency symbols, currency codes/words, and Hebrew currency markers.
 * Word boundaries avoid false positives on names like "Dennis" / "Nisan"
 * or Hebrew words like "שחר" / "שחזור".
 */
const CURRENCY_MARKER_RE =
  /[$₪€£]|\b(?:usd|nis|ils|eur|gbp|dollars?|shekels?|bucks)\b|ש["״]ח|שקל(?:ים)?|(?:^|[\s\d.,;:()\-/])שח(?:$|[\s\d.,;:()\-/])/i;

const UNIT_PRICE_AMOUNT_RE = /\b\d+(?:,\d{3})*(?:\.\d+)?\s*each\b/i;

const HAS_LETTER_OR_NUMBER_RE = /[\p{L}\p{N}]/u;

const PLACEHOLDER_CUSTOMER_NAMES = new Set([
  "unknown",
  "unknown customer",
  "unknown client",
  "customer",
  "the customer",
  "client",
  "the client",
  "n/a",
  "na",
  "n.a",
  "none",
  "null",
  "undefined",
  "nil",
  "tbd",
  "tba",
  "anonymous",
  "unnamed",
  "no name",
  "not provided",
  "not specified",
  "not mentioned",
  "not given",
  "לקוח",
  "לא ידוע",
  "ללא שם",
  "אין",
]);

function collapseWhitespace(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const collapsed = raw.trim().replace(/\s+/g, " ");
  return collapsed.length > 0 ? collapsed : null;
}

function containsCurrencyOrPrice(value: string): boolean {
  return CURRENCY_MARKER_RE.test(value) || UNIT_PRICE_AMOUNT_RE.test(value);
}

function isPlaceholderCustomerName(value: string): boolean {
  if (!HAS_LETTER_OR_NUMBER_RE.test(value)) {
    return true;
  }
  const normalized = value.toLowerCase().replace(/\.+$/, "").trim();
  return PLACEHOLDER_CUSTOMER_NAMES.has(normalized);
}

function capLength(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength).trim() : value;
}

/**
 * Sanitize an optional customer name extracted from voice transcription.
 * Collapses whitespace, drops empty/placeholder/currency strings, and caps
 * length to match the quotes.customer_name column limit.
 */
export function sanitizeVoiceCustomerName(raw: unknown): string | null {
  const collapsed = collapseWhitespace(raw);
  if (collapsed === null) {
    return null;
  }
  if (isPlaceholderCustomerName(collapsed) || containsCurrencyOrPrice(collapsed)) {
    return null;
  }
  return capLength(collapsed, CUSTOMER_NAME_MAX_LENGTH);
}

/**
 * Sanitize an optional job title extracted from voice transcription.
 * Collapses whitespace, drops empty or price/currency-containing strings,
 * and caps length to match the quotes.job_title column limit.
 */
export function sanitizeVoiceJobTitle(raw: unknown): string | null {
  const collapsed = collapseWhitespace(raw);
  if (collapsed === null) {
    return null;
  }
  if (containsCurrencyOrPrice(collapsed)) {
    return null;
  }
  return capLength(collapsed, JOB_TITLE_MAX_LENGTH);
}

/**
 * Merge voice-extracted metadata with existing contractor-entered values.
 * Existing non-empty values are never overwritten by voice extraction.
 */
export function resolveVoiceQuoteMetadata(
  parsed: { customerName?: unknown; jobTitle?: unknown },
  existing: { customerName?: string | null; jobTitle?: string | null } = {},
): { customerName: string | null; jobTitle: string | null } {
  const existingCustomerName = normalizeCustomerName(existing.customerName);
  const existingJobTitle = normalizeJobTitle(existing.jobTitle);

  return {
    customerName: existingCustomerName ?? sanitizeVoiceCustomerName(parsed.customerName),
    jobTitle: existingJobTitle ?? sanitizeVoiceJobTitle(parsed.jobTitle),
  };
}
