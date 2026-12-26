import type {
  ContractorProfile,
  CustomerQuotePayload,
  PriceSource,
  QuantitySource,
  Quote,
  QuoteLineItem,
  QuoteStatus,
} from "../types/models";
import { computeTaxTotals, formatMoneyCents, formatQuantity, POSTGRES_INTEGER_MAX } from "./money";

export type { CustomerQuotePayload } from "../types/models";

export const FOLLOW_UP_AFTER_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export const FROZEN_STATUSES: ReadonlySet<QuoteStatus> = new Set([
  "sent",
  "approved",
  "declined",
  "expired",
  "failed_send",
]);

export function isFrozenStatus(status: QuoteStatus): boolean {
  return FROZEN_STATUSES.has(status);
}

export type ConfidenceTier = "clean" | "review" | "needs_input";

export function confidenceTier(confidence: number | null | undefined): ConfidenceTier {
  if (confidence == null) return "clean";
  if (confidence < 0.6) return "needs_input";
  if (confidence < 0.85) return "review";
  return "clean";
}

export function isLineUnpriced(line: Pick<QuoteLineItem, "unitPriceCents">): boolean {
  return line.unitPriceCents == null || line.unitPriceCents <= 0;
}

export function lineTotalCents(line: Pick<QuoteLineItem, "quantity" | "unitPriceCents">): number {
  if (isLineUnpriced(line)) return 0;
  const cents = line.unitPriceCents ?? 0;
  const hundredths = Math.round(line.quantity * 100);
  if (hundredths / 100 !== line.quantity || !Number.isInteger(cents)) return Math.round(line.quantity * cents);
  return Math.floor((hundredths * cents + 50) / 100);
}

export function customerLineCents(
  line: Pick<QuoteLineItem, "quantity" | "unitPriceCents">,
  snapshot: CustomerQuotePayload | null,
) {
  return snapshot?.rounding === "half-up"
    ? lineTotalCents(line) : Math.round(line.quantity * (line.unitPriceCents ?? 0));
}

export function quoteTotalCents(lines: QuoteLineItem[]): number {
  return lines
    .filter((l) => l.optionRole !== "alt")
    .reduce((sum, l) => sum + lineTotalCents(l), 0);
}

export function roomTotalCents(lines: QuoteLineItem[], roomId: string | null): number {
  return lines
    .filter((l) => (l.roomId ?? null) === roomId && l.optionRole !== "alt")
    .reduce((sum, l) => sum + lineTotalCents(l), 0);
}

export function priceOriginLabel(source: PriceSource | null | undefined): string | null {
  switch (source) {
    case "spoken":
      return "price you said";
    case "catalog":
      return "price from your catalog";
    case "learned":
      return "price from your rate card";
    case "computed":
      return "computed from your rate";
    case "known":
      return "price you typed";
    default:
      return null;
  }
}

export function quantityOriginLabel(
  source: QuantitySource | null | undefined,
  quantity: number,
): string | null {
  const q = formatQuantity(quantity);
  switch (source) {
    case "heard":
      return `You said "${q}"`;
    case "defaulted":
      return `Qty ${q} assumed`;
    case "typed":
      return `Qty ${q} typed`;
    default:
      return null;
  }
}

export function provenanceCaption(line: QuoteLineItem): string | null {
  const parts: string[] = [];
  const qLabel = quantityOriginLabel(line.quantitySource, line.quantity);
  if (qLabel) parts.push(qLabel);
  if (!isLineUnpriced(line)) {
    const pLabel = priceOriginLabel(line.priceSource);
    if (pLabel) parts.push(pLabel);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function countLinesToCheck(lines: QuoteLineItem[]): number {
  return lines.filter(
    (l) => l.optionRole !== "alt" && confidenceTier(l.confidence) !== "clean",
  ).length;
}

export function hasInvalidSharePrice(line: Pick<QuoteLineItem, "unitPriceCents">): boolean {
  const cents = line.unitPriceCents;
  return cents == null || !Number.isInteger(cents) || cents <= 0 || cents > POSTGRES_INTEGER_MAX;
}

type ShareLine = { unitPriceCents: number | null; optionRole?: QuoteLineItem["optionRole"] };

export function countUnpricedLines(lines: readonly ShareLine[]): number {
  return lines.filter((line) => line.optionRole !== "alt" && hasInvalidSharePrice(line)).length;
}

export function quoteShareError(lines: readonly ShareLine[]): string | null {
  if (!lines.some((line) => line.optionRole !== "alt")) {
    return "Add at least one item before sending";
  }
  if (countUnpricedLines(lines) > 0) {
    return "Enter a positive price for every item shown to the customer before sending";
  }
  return null;
}

function nullableText(value: unknown): boolean {
  return value === null || typeof value === "string";
}

export function frozenCustomerQuote(quote: Quote): CustomerQuotePayload | null {
  const payload = quote.customerQuote;
  if (!isFrozenStatus(quote.status) || !payload) return null;
  const { currencyCode, countryCode, totalCents, vatPercent, lineItems } = payload;
  if (
    (payload.rounding !== undefined && payload.rounding !== "half-up") ||
    (currencyCode !== "USD" && currencyCode !== "ILS") ||
    (countryCode !== "US" && countryCode !== "IL" && countryCode !== null) ||
    vatPercent == null || !Number.isFinite(vatPercent) || vatPercent < 0 || vatPercent > 100 ||
    !Number.isInteger(totalCents) || totalCents < 0 || totalCents > POSTGRES_INTEGER_MAX ||
    ![payload.customerName, payload.customerPhone, payload.jobTitle, payload.clientSentence, payload.exclusions].every(nullableText) ||
    !Array.isArray(lineItems) || !lineItems.every((line) =>
      line && typeof line.name === "string" && line.name.trim() &&
      Number.isFinite(line.quantity) && line.quantity > 0 &&
      nullableText(line.unit) && nullableText(line.roomName) && !("optionRole" in line)
    )
  ) return null;
  return payload;
}

export function customerTotalError(payload: CustomerQuotePayload): string | null {
  const rate = payload.vatPercent;
  if (rate == null || !Number.isFinite(rate) || rate < 0 || rate > 100 ||
      Math.abs(rate * 1000 - Math.round(rate * 1000)) > 1e-6) return "Review the tax rate before sharing.";
  const { totalCents } = computeTaxTotals(payload.totalCents, rate);
  if (!Number.isInteger(totalCents) || totalCents < 0 || totalCents > POSTGRES_INTEGER_MAX) {
    return "The total is outside the supported range. Review the quote before sharing.";
  }
  return null;
}

export function frozenQuoteError(quote: Quote): string | null {
  if (!isFrozenStatus(quote.status)) return null;
  const snapshot = frozenCustomerQuote(quote);
  if (!snapshot) return "The original customer version is unavailable. Duplicate to review and share a new quote.";
  const error = quoteShareError(snapshot.lineItems) ?? customerTotalError(snapshot);
  if (error) return error;
  if (snapshot.lineItems.reduce((sum, line) => sum + customerLineCents(line, snapshot), 0) !== snapshot.totalCents) {
    return "The saved total does not match the items. Duplicate to review and share a new quote.";
  }
  if (!snapshot.rounding && legacyTaxCents(snapshot) !== computeTaxTotals(snapshot.totalCents, snapshot.vatPercent).taxCents) {
    return "The original PDF and approval totals differ. Duplicate to review and share a new quote.";
  }
  return null;
}

function legacyTaxCents(snapshot: CustomerQuotePayload) {
  return Math.round(snapshot.totalCents * (snapshot.vatPercent ?? 0) / 100);
}

export function frozenTotalLabel(quote: Quote): string {
  const snapshot = frozenCustomerQuote(quote);
  if (!snapshot) return `Subtotal ${(quote.totalCents / 100).toFixed(2)}`;
  if (!snapshot.rounding) return formatMoneyCents(snapshot.totalCents + legacyTaxCents(snapshot), snapshot.currencyCode);
  const totals = computeTaxTotals(snapshot.totalCents, snapshot.vatPercent);
  return formatMoneyCents(totals.totalCents, snapshot.currencyCode);
}

function displayFields(quote: Quote) {
  const snapshot = frozenCustomerQuote(quote);
  const rooms = snapshot
    ? [...new Set(snapshot.lineItems.map((line) => line.roomName).filter(Boolean))]
    : quote.rooms.map((room) => room.name);
  return { customer: snapshot ?? quote, rooms };
}

export function displayQuoteTitle(quote: Quote): string {
  const { customer, rooms } = displayFields(quote);
  if (customer.customerName?.trim()) return customer.customerName.trim();
  if (customer.jobTitle?.trim()) return customer.jobTitle.trim();
  if (customer.customerPhone?.trim()) return customer.customerPhone.trim();
  if (rooms.length > 0) return rooms.join(" + ");
  if (customer.lineItems.length > 0) return customer.lineItems[0]!.name;
  return "New quote";
}

export function displayQuoteSubtitle(quote: Quote): string {
  const { customer, rooms } = displayFields(quote);
  const hasExplicitTitle = Boolean(
    customer.customerName?.trim() || customer.jobTitle?.trim() || customer.customerPhone?.trim(),
  );
  if (customer.jobTitle?.trim() && customer.customerName?.trim()) {
    return customer.jobTitle.trim();
  }
  if (hasExplicitTitle && rooms.length > 0) {
    return rooms.join(" + ");
  }
  if (customer.lineItems.length > 0) {
    const first = customer.lineItems[0]!.name;
    const more = customer.lineItems.length - 1;
    return more > 0 ? `${first} + ${more} more` : first;
  }
  if (quote.status === "ai_processing") return "Building from your recording…";
  if (quote.status === "ai_failed") return "Recording needs attention";
  return "Draft quote";
}

export function needsFollowUp(quote: Quote, nowMs = Date.now()): boolean {
  if (quote.isArchived || quote.status !== "sent" || !quote.sentAt || quote.followUpDismissed) {
    return false;
  }
  const anchorIso = quote.followedUpAt || quote.sentAt;
  const anchorMs = Date.parse(anchorIso);
  if (!Number.isFinite(anchorMs)) return false;
  return nowMs - anchorMs >= FOLLOW_UP_AFTER_DAYS * DAY_MS;
}

export function daysSinceSent(quote: Quote, nowMs = Date.now()): number | null {
  if (!quote.sentAt) return null;
  const sentMs = Date.parse(quote.sentAt);
  if (!Number.isFinite(sentMs)) return null;
  return Math.max(0, Math.floor((nowMs - sentMs) / DAY_MS));
}

/**
 * Strict customer allowlist: NEVER includes privateNote, photos, priceSource,
 * quantitySource, or unselected alternate lines.
 */
export function toCustomerQuotePayload(
  quote: Quote,
  contractor: ContractorProfile | null,
): CustomerQuotePayload {
  if (isFrozenStatus(quote.status)) {
    const error = frozenQuoteError(quote);
    if (error) throw new Error(error);
    const {
      customerPhone, customerName, jobTitle, totalCents, clientSentence, exclusions,
      currencyCode, vatPercent, countryCode, lineItems, rounding,
    } = quote.customerQuote!;
    return {
      ...(rounding ? { rounding } : {}),
      customerPhone, customerName, jobTitle, totalCents, clientSentence, exclusions,
      currencyCode, vatPercent, countryCode,
      lineItems: lineItems.map(({ name, quantity, unitPriceCents, unit, roomName }) => ({
        name, quantity, unitPriceCents, unit, roomName,
      })),
    };
  }
  const roomMap = new Map(quote.rooms.map((r) => [r.id, r.name]));
  const customerLines = quote.lineItems
    .filter((l) => l.optionRole !== "alt")
    .map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents && l.unitPriceCents > 0 ? l.unitPriceCents : null,
      unit: l.unit ?? null,
      roomName: l.roomId ? (roomMap.get(l.roomId) ?? null) : null,
    }));

  return {
    rounding: "half-up",
    customerPhone: quote.customerPhone ?? null,
    customerName: quote.customerName?.trim() || null,
    jobTitle: quote.jobTitle?.trim() || null,
    totalCents: quoteTotalCents(quote.lineItems),
    clientSentence: quote.clientSentence?.trim() || null,
    exclusions: quote.exclusions?.trim() || null,
    currencyCode: contractor?.currencyCode ?? "USD",
    vatPercent: contractor?.vatPercent ?? 0,
    countryCode: contractor?.countryCode ?? null,
    lineItems: customerLines,
  };
}

export function buildDuplicateDraft(source: Quote): Quote {
  const now = new Date().toISOString();
  const localId = crypto.randomUUID();
  const roomIdMap = new Map<string, string>();
  const rooms = source.rooms.map((r) => {
    const nextId = crypto.randomUUID();
    roomIdMap.set(r.id, nextId);
    return { id: nextId, name: r.name, privateNote: r.privateNote };
  });
  const optionGroupMap = new Map<string, string>();
  const lineItems: QuoteLineItem[] = source.lineItems.map((l) => {
    let optionGroupId = l.optionGroupId;
    if (optionGroupId) {
      if (!optionGroupMap.has(optionGroupId)) {
        optionGroupMap.set(optionGroupId, crypto.randomUUID());
      }
      optionGroupId = optionGroupMap.get(optionGroupId)!;
    }
    const cid = crypto.randomUUID();
    return {
      ...l,
      id: cid,
      clientId: cid,
      roomId: l.roomId ? (roomIdMap.get(l.roomId) ?? null) : null,
      optionGroupId,
    };
  });

  return {
    localId,
    serverId: null,
    clientKey: localId,
    status: "draft_local",
    customerName: source.customerName,
    jobTitle: source.jobTitle,
    customerPhone: source.customerPhone,
    totalCents: quoteTotalCents(lineItems),
    createdAt: now,
    updatedAt: now,
    serverRevision: null,
    sentAt: null,
    voiceJobId: null,
    isArchived: false,
    privateNote: source.privateNote,
    clientSentence: source.clientSentence,
    exclusions: source.exclusions,
    rooms,
    lineItems,
    photos: [], // Photos are never copied on duplicate
    failureStage: null,
    customerQuote: null,
    approvalUrl: null,
    followedUpAt: null,
    followUpDismissed: false,
    needsReviewConflict: false,
    localDirty: true,
  };
}

export type StatsRange = "30d" | "month" | "all";

export function computeLocalStats(quotes: Quote[], range: StatsRange, now = new Date()) {
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const thirtyDaysAgo = now.getTime() - 30 * DAY_MS;

  const filtered = quotes.filter((q) => {
    if (q.isArchived) return false;
    const t = Date.parse(q.createdAt);
    if (!Number.isFinite(t)) return false;
    if (range === "30d") return t >= thirtyDaysAgo;
    if (range === "month") return t >= startOfMonth;
    return true;
  });

  let drafts = 0;
  let sent = 0;
  let approved = 0;
  let declined = 0;
  let sentTotalCents = 0;
  let approvedTotalCents = 0;

  for (const q of filtered) {
    if (q.status === "approved") {
      approved += 1;
      approvedTotalCents += q.totalCents;
      sentTotalCents += q.totalCents;
    } else if (q.status === "sent") {
      sent += 1;
      sentTotalCents += q.totalCents;
    } else if (q.status === "declined") {
      declined += 1;
      sentTotalCents += q.totalCents;
    } else if (q.status === "draft_local" || q.status === "draft_queued") {
      drafts += 1;
    }
  }

  const decided = approved + declined;
  const approvalRate = decided > 0 ? Math.round((approved / decided) * 100) : null;

  return {
    totalQuotes: filtered.length,
    drafts,
    sent,
    approved,
    declined,
    sentTotalCents,
    approvedTotalCents,
    approvalRate,
  };
}

export interface ParsedPasteRate {
  name: string;
  unit: string;
  unitPriceCents: number;
}

/** Local preview parser for pasted old quotes before POST /rate-card/import. */
export function previewPastedRates(raw: string): {
  parsed: ParsedPasteRate[];
  skipped: string[];
} {
  const parsed: ParsedPasteRate[] = [];
  const skipped: string[] = [];
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Match trailing price like "$185", "₪240.00", "120/hr", "95 per hour"
    const match = /^(.*?)[\s–—:-]+(?:[$₪])?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:[$₪])?\s*(?:(?:\/|per\s+)?(hr|hour|hours|ft|foot|feet|m|meter|meters|ea|each|sqft|sq ft|sqm|job))?$/i.exec(
      line,
    );
    if (!match) {
      skipped.push(line);
      continue;
    }
    const name = match[1]!.replace(/[-–—:,]+$/, "").trim();
    const num = Number(match[2]!.replace(/,/g, ""));
    const rawUnit = (match[3] ?? "each").toLowerCase();
    const unitMap: Record<string, string> = {
      hr: "hour",
      hour: "hour",
      hours: "hour",
      ft: "foot",
      foot: "foot",
      feet: "foot",
      m: "meter",
      meter: "meter",
      meters: "meter",
      ea: "each",
      each: "each",
      sqft: "sqft",
      "sq ft": "sqft",
      sqm: "sqm",
      job: "job",
    };
    if (!name || !Number.isFinite(num) || num <= 0) {
      skipped.push(line);
      continue;
    }
    parsed.push({
      name,
      unit: unitMap[rawUnit] ?? "each",
      unitPriceCents: Math.round(num * 100),
    });
  }
  return { parsed, skipped };
}
