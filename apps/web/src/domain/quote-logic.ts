import type {
  ContractorProfile,
  PriceSource,
  QuantitySource,
  Quote,
  QuoteLineItem,
  QuoteStatus,
} from "../types/models";
import { formatQuantity, POSTGRES_INTEGER_MAX } from "./money";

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
  return Math.round(line.quantity * (line.unitPriceCents ?? 0));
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

type ShareLine = Pick<QuoteLineItem, "optionRole" | "unitPriceCents">;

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

export function displayQuoteTitle(quote: Quote): string {
  if (quote.customerName?.trim()) return quote.customerName.trim();
  if (quote.jobTitle?.trim()) return quote.jobTitle.trim();
  if (quote.customerPhone?.trim()) return quote.customerPhone.trim();
  if (quote.rooms.length > 0) return quote.rooms.map((r) => r.name).join(" + ");
  if (quote.lineItems.length > 0) return quote.lineItems[0]!.name;
  return "New quote";
}

export function displayQuoteSubtitle(quote: Quote): string {
  const hasExplicitTitle = Boolean(
    quote.customerName?.trim() || quote.jobTitle?.trim() || quote.customerPhone?.trim(),
  );
  if (quote.jobTitle?.trim() && quote.customerName?.trim()) {
    return quote.jobTitle.trim();
  }
  if (hasExplicitTitle && quote.rooms.length > 0) {
    return quote.rooms.map((r) => r.name).join(" + ");
  }
  if (quote.lineItems.length > 0) {
    const first = quote.lineItems[0]!.name;
    const more = quote.lineItems.length - 1;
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

export interface CustomerQuotePayload {
  customerPhone: string | null;
  customerName: string | null;
  jobTitle: string | null;
  totalCents: number;
  clientSentence: string | null;
  exclusions: string | null;
  currencyCode: "USD" | "ILS";
  vatPercent: number | null;
  countryCode: "US" | "IL" | null;
  lineItems: Array<{
    name: string;
    quantity: number;
    unitPriceCents: number | null;
    unit: string | null;
    roomName: string | null;
  }>;
}

/**
 * Strict customer allowlist: NEVER includes privateNote, photos, priceSource,
 * quantitySource, or unselected alternate lines.
 */
export function toCustomerQuotePayload(
  quote: Quote,
  contractor: ContractorProfile | null,
): CustomerQuotePayload {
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
