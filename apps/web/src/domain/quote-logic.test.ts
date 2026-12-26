import { describe, expect, it } from "vitest";
import {
  computeMaterialSellCents,
  computeTaxTotals,
  formatMoneyCents,
  parseMoneyInputToCents,
  parseTaxRate,
} from "./money";
import {
  buildDuplicateDraft,
  computeLocalStats,
  confidenceTier,
  countUnpricedLines,
  displayQuoteSubtitle,
  displayQuoteTitle,
  frozenCustomerQuote,
  frozenQuoteError,
  frozenTotalLabel,
  needsFollowUp,
  previewPastedRates,
  provenanceCaption,
  quoteShareError,
  quoteTotalCents,
  toCustomerQuotePayload,
} from "./quote-logic";
import { buildFollowUpMessage, buildSmsHref, buildWhatsAppHref } from "./share";
import type { ContractorProfile, Quote, QuoteLineItem } from "../types/models";

const contractor: ContractorProfile = {
  id: "c1",
  email: "pro@vela.app",
  phone: null,
  displayName: "Vela Plumbing",
  trade: "plumbing",
  hourlyRateCents: 9500,
  markupPercent: 25,
  countryCode: "US",
  currencyCode: "USD",
  unitSystem: "imperial",
  vatPercent: 0,
};

function sampleLine(overrides: Partial<QuoteLineItem> = {}): QuoteLineItem {
  return {
    id: "l1",
    clientId: "l1",
    name: "Garbage disposal swap",
    quantity: 1,
    unitPriceCents: 24000,
    unit: "each",
    confidence: 0.94,
    catalogItemId: null,
    privateNote: "Secret subcontractor note",
    priceSource: "learned",
    quantitySource: "heard",
    optionGroupId: null,
    optionRole: null,
    roomId: "r1",
    ...overrides,
  };
}

function sampleQuote(overrides: Partial<Quote> = {}): Quote {
  return {
    localId: "q1",
    serverId: "s1",
    clientKey: "q1",
    status: "draft_local",
    customerName: "Maria Alvarez",
    jobTitle: "Kitchen + bath rough-in",
    customerPhone: "(555) 013-2044",
    totalCents: 24000,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    serverRevision: null,
    sentAt: null,
    voiceJobId: null,
    isArchived: false,
    privateNote: "Internal job note",
    clientSentence: "Standard fittings included.",
    exclusions: "No drywall work.",
    rooms: [{ id: "r1", name: "Kitchen", privateNote: "Room secret" }],
    lineItems: [sampleLine()],
    photos: [
      {
        id: "p1",
        clientId: "p1",
        mime: "image/jpeg",
        roomId: null,
        lineClientId: "l1",
        uploaded: true,
        localDataUrl: "data:image/jpeg;base64,abc",
      },
    ],
    ...overrides,
  };
}

describe("money and markup math", () => {
  it("preserves fractional rates and refuses invalid settings", () => {
    for (const rate of ["0", "8.25", "8.875", "100"]) expect(parseTaxRate(rate)).toBe(Number(rate));
    for (const rate of ["", " ", "-1", "101", "8.1234", "abc", "1e1"]) expect(parseTaxRate(rate)).toBeNull();
    expect(computeTaxTotals(100000, parseTaxRate("8.25"))).toMatchObject({ taxCents: 8250, totalCents: 108250 });
  });

  it("rounds each line half up before taxing the selected subtotal once", () => {
    const line = sampleLine({ quantity: 0.69, unitPriceCents: 1150 });
    expect(quoteTotalCents([line, line, sampleLine({ optionRole: "alt" })])).toBe(1588);
    expect(computeTaxTotals(10250, 8.2)).toMatchObject({ taxCents: 841, totalCents: 11091 });
  });

  it("blocks sharing when the taxed total exceeds the server limit", () => {
    const quote = sampleQuote({ lineItems: [sampleLine({ unitPriceCents: 2147483647 })] });
    const profile = { ...contractor, vatPercent: 8.25 };
    expect(() => buildFollowUpMessage(quote, profile, null)).toThrow(/total/i);
    const customerQuote = toCustomerQuotePayload(quote, profile);
    expect(frozenQuoteError({ ...quote, customerQuote, status: "sent" })).toMatch(/total/i);
  });

  it("formats USD and ILS integer cents cleanly", () => {
    expect(formatMoneyCents(89400, "USD")).toBe("$894.00");
    expect(formatMoneyCents(12550, "ILS")).toBe("₪125.50");
    expect(parseMoneyInputToCents("$240.00")).toBe(24000);
  });

  it("computes material sell cents half-up and never invents on missing input", () => {
    expect(computeMaterialSellCents(10000, 25)).toBe(12500);
    expect(computeMaterialSellCents(333, 15)).toBe(383);
    expect(computeMaterialSellCents(null, 25)).toBeNull();
    expect(computeMaterialSellCents(10000, null)).toBeNull();
  });

  it("computes tax totals", () => {
    expect(computeTaxTotals(10000, 18)).toEqual({
      subtotalCents: 10000,
      taxPercent: 18,
      taxCents: 1800,
      totalCents: 11800,
    });
  });
});

describe("quote logic invariants", () => {
  it("requires at least one selected item and ignores alternate prices", () => {
    const alt = sampleLine({ optionRole: "alt", unitPriceCents: null });
    expect(quoteShareError([])).toMatch(/at least one item/);
    expect(quoteShareError([alt])).toMatch(/at least one item/);
    expect(countUnpricedLines([alt])).toBe(0);
    for (const unitPriceCents of [1, 2147483647]) {
      const base = sampleLine({ optionRole: "base", unitPriceCents });
      expect(quoteShareError([base, alt])).toBeNull();
      expect(countUnpricedLines([base, alt])).toBe(0);
    }
  });

  it.each([null, 0, -1, NaN, Infinity, 1.5, 2147483648])(
    "blocks a selected line priced at %s cents even if other lines are priced",
    (unitPriceCents) => {
      const lines = [sampleLine(), sampleLine({ optionRole: "base", unitPriceCents })];
      expect(quoteShareError(lines)).toMatch(/positive price/);
      expect(countUnpricedLines(lines)).toBe(1);
    },
  );

  it("maps confidence thresholds into plain tiers", () => {
    expect(confidenceTier(0.9)).toBe("clean");
    expect(confidenceTier(0.75)).toBe("review");
    expect(confidenceTier(0.45)).toBe("needs_input");
  });

  it("builds provenance captions without inventing missing sources", () => {
    expect(provenanceCaption(sampleLine())).toBe('You said "1" · price from your rate card');
    expect(
      provenanceCaption(sampleLine({ priceSource: null, quantitySource: null })),
    ).toBeNull();
  });

  it("excludes unselected alternate options from totals and customer payload", () => {
    const base = sampleLine({ optionGroupId: "g1", optionRole: "base", unitPriceCents: 10000 });
    const alt = sampleLine({
      id: "l2",
      clientId: "l2",
      name: "Premium disposal",
      optionGroupId: "g1",
      optionRole: "alt",
      unitPriceCents: 40000,
    });
    expect(quoteTotalCents([base, alt])).toBe(10000);

    const payload = toCustomerQuotePayload(sampleQuote({ lineItems: [base, alt] }), contractor);
    expect(payload.lineItems).toHaveLength(1);
    expect(payload.lineItems[0]?.roomName).toBe("Kitchen");
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("Secret subcontractor note");
    expect(serialized).not.toContain("Internal job note");
    expect(serialized).not.toContain("Room secret");
    expect(serialized).not.toContain("base64");
    expect(serialized).not.toContain("priceSource");
  });

  it("duplicates a frozen quote into an unlocked local draft without photos", () => {
    const sent = sampleQuote({
      status: "sent",
      sentAt: "2026-10-01T00:00:00.000Z",
      customerQuote: toCustomerQuotePayload(sampleQuote(), contractor),
    });
    const copy = buildDuplicateDraft(sent);
    expect(copy.status).toBe("draft_local");
    expect(copy.serverId).toBeNull();
    expect(copy.sentAt).toBeNull();
    expect(copy.photos).toHaveLength(0);
    expect(copy.customerQuote).toBeNull();
    expect(copy.customerName).toBe("Maria Alvarez");
    expect(copy.jobTitle).toBe("Kitchen + bath rough-in");
  });

  it("uses the sent recipient and tax for the quote list, detail and follow-up destinations", () => {
    const original = toCustomerQuotePayload(sampleQuote(), { ...contractor, vatPercent: 8.25 });
    const quote = sampleQuote({
      status: "sent",
      customerQuote: original,
      customerName: "Changed name",
      customerPhone: null,
      jobTitle: "Changed job",
      totalCents: 90000,
    });
    expect(displayQuoteTitle(quote)).toBe("Maria Alvarez");
    expect(displayQuoteSubtitle(quote)).toBe("Kitchen + bath rough-in");
    expect(frozenTotalLabel(quote)).toBe("$259.80");
    expect(frozenQuoteError(quote)).toBeNull();
    const saved = frozenCustomerQuote(quote)!;
    expect(buildSmsHref(saved.customerPhone, "Hi")).toContain("sms:5550132044");
    expect(buildWhatsAppHref(saved.customerPhone, "Hi", saved.countryCode))
      .toBe("https://wa.me/15550132044?text=Hi");
    const draft: Quote = { ...quote, status: "draft_local" };
    expect(frozenCustomerQuote(draft)).toBeNull();
    expect(toCustomerQuotePayload(draft, contractor).customerName).toBe("Changed name");
  });

  it("preserves history without guessing a missing currency or tax and rejects inconsistent snapshots", () => {
    const quote = sampleQuote({ status: "approved" });
    const original = toCustomerQuotePayload(sampleQuote(), contractor);
    expect(displayQuoteTitle(quote)).toBe("Maria Alvarez");
    expect(frozenTotalLabel(quote)).toBe("Subtotal 240.00");
    expect(frozenQuoteError(quote)).toMatch(/unavailable/);
    for (const customerQuote of [
      { ...original, totalCents: 24001 },
      { ...original, vatPercent: null },
      { ...original, lineItems: [] },
      { ...original, lineItems: [{ ...original.lineItems[0]!, quantity: 0 }] },
    ]) {
      expect(() => toCustomerQuotePayload({ ...quote, customerQuote }, contractor)).toThrow();
    }
  });

  it("keeps the original customer allowlist when loading stored snapshots", () => {
    const original = toCustomerQuotePayload(sampleQuote(), contractor);
    const customerQuote = {
      ...original,
      privateNote: "Internal",
      lineItems: original.lineItems.map((line) => ({ ...line, privateNote: "Internal" })),
    };
    const quote = sampleQuote({ status: "sent", customerQuote });
    expect(toCustomerQuotePayload(quote, null)).toEqual(original);
  });

  it("flags follow-up after 3 days and computes local stats", () => {
    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const sentOld = sampleQuote({ status: "sent", sentAt: fourDaysAgo });
    expect(needsFollowUp(sentOld)).toBe(true);
    expect(needsFollowUp({ ...sentOld, followUpDismissed: true })).toBe(false);

    const stats = computeLocalStats(
      [sentOld, sampleQuote({ localId: "q2", status: "approved", totalCents: 50000 })],
      "30d",
    );
    expect(stats.approved).toBe(1);
    expect(stats.approvedTotalCents).toBe(50000);
  });

  it("parses pasted old quotes and skips lines without prices", () => {
    const res = previewPastedRates("Kitchen faucet - $185\nLabor - $95/hr\nJust a header");
    expect(res.parsed).toHaveLength(2);
    expect(res.parsed[0]?.unitPriceCents).toBe(18500);
    expect(res.parsed[1]?.unit).toBe("hour");
    expect(res.skipped).toEqual(["Just a header"]);
  });

  it("builds SMS and WhatsApp hrefs cleanly for US, IL, and blank phones", () => {
    expect(buildSmsHref("(555) 013-2044", "Hi Maria")).toContain("sms:5550132044");
    expect(buildWhatsAppHref("(555) 013-2044", "Hi Maria", "US")).toBe(
      "https://wa.me/15550132044?text=Hi%20Maria",
    );
    expect(buildWhatsAppHref("054-123-4567", "שלום", "IL")).toBe(
      `https://wa.me/972541234567?text=${encodeURIComponent("שלום")}`,
    );
    expect(buildWhatsAppHref("+44 7700 900077", "Hello", "US")).toBe(
      "https://wa.me/447700900077?text=Hello",
    );
    expect(buildWhatsAppHref("", "Hi there", "US")).toBe(
      "https://wa.me/?text=Hi%20there",
    );
  });

  it("builds polite follow-up messages without leaking private notes", () => {
    const msg = buildFollowUpMessage(
      sampleQuote(),
      contractor,
      "https://vela.example/q/abc",
    );
    expect(msg).toContain("Hi Maria");
    expect(msg).toContain("$240.00");
    expect(msg).toContain("https://vela.example/q/abc");
    expect(msg).not.toContain("Internal job note");
    expect(msg).not.toContain("Secret subcontractor note");
  });

  it("does not duplicate room names in title and subtitle", () => {
    const roomOnly = sampleQuote({
      customerName: null,
      jobTitle: null,
      customerPhone: null,
      rooms: [
        { id: "r1", name: "Living room", privateNote: null },
        { id: "r2", name: "Garage", privateNote: null },
      ],
    });
    expect(displayQuoteTitle(roomOnly)).toBe("Living room + Garage");
    expect(displayQuoteSubtitle(roomOnly)).toBe("Garbage disposal swap");
  });
});
