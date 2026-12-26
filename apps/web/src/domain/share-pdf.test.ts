import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCustomerQuotePdf,
  buildCustomerQuotePdfDoc,
  buildFollowUpMessage,
  buildPdfFilename,
  buildQuoteShareMessage,
  computeQuoteReference,
  shareOrDownloadPdf,
} from "./share";
import { DEFAULT_PDF_SETTINGS, type PdfSettings } from "./pdf-settings";
import { toCustomerQuotePayload } from "./quote-logic";
import { containsHebrew, reorderBidiLine } from "./pdf-hebrew";
import type { ContractorProfile, Quote, QuoteLineItem } from "../types/models";

const usContractor: ContractorProfile = {
  id: "c-us",
  email: "sam@acmeplumbing.example",
  phone: "(555) 019-3344",
  displayName: "Acme Plumbing LLC",
  trade: "plumbing",
  hourlyRateCents: 11000,
  markupPercent: 25,
  countryCode: "US",
  currencyCode: "USD",
  unitSystem: "imperial",
  vatPercent: 0,
};

const ilContractor: ContractorProfile = {
  id: "c-il",
  email: "avi@avihvac.co.il",
  phone: "054-555-1234",
  displayName: "אבי מיזוג והתקנות",
  trade: "hvac",
  hourlyRateCents: 30000,
  markupPercent: 20,
  countryCode: "IL",
  currencyCode: "ILS",
  unitSystem: "metric",
  vatPercent: 18,
};

function makeLine(overrides: Partial<QuoteLineItem> = {}): QuoteLineItem {
  return {
    id: "line-1",
    clientId: "line-1",
    name: "Water heater replacement",
    quantity: 1,
    unitPriceCents: 145000,
    unit: "each",
    confidence: 0.96,
    catalogItemId: null,
    privateNote: "SECRET_LINE_NOTE_DO_NOT_LEAK",
    priceSource: "learned",
    quantitySource: "heard",
    optionGroupId: null,
    optionRole: null,
    roomId: "r-1",
    ...overrides,
  };
}

function makeQuote(overrides: Partial<Quote> = {}, profile = usContractor): Quote {
  const quote: Quote = {
    localId: "abc12345-local-id",
    serverId: "9f8e7d6c-server-id",
    clientKey: "ck-1",
    status: "sent",
    customerName: "Jordan Miller",
    jobTitle: "Main bathroom & water heater upgrade",
    customerPhone: "(555) 010-9988",
    totalCents: 145000,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    serverRevision: "1",
    sentAt: "2026-11-02T12:00:00.000Z",
    voiceJobId: null,
    isArchived: false,
    privateNote: "SECRET_QUOTE_NOTE_DO_NOT_LEAK",
    clientSentence: "Includes haul-away of old tank and standard copper tie-in.",
    exclusions: "Permit fees and drywall patching excluded.",
    rooms: [{ id: "r-1", name: "Utility Room", privateNote: "SECRET_ROOM_NOTE" }],
    lineItems: [makeLine()],
    photos: [
      {
        id: "p1",
        clientId: "p1",
        mime: "image/jpeg",
        roomId: null,
        lineClientId: "line-1",
        uploaded: true,
        localDataUrl: "data:image/jpeg;base64,SECRETPHOTO",
      },
    ],
    ...overrides,
  };
  if (quote.status === "sent" && !("customerQuote" in overrides)) {
    quote.customerQuote = toCustomerQuotePayload({ ...quote, status: "draft_local" }, profile);
  }
  return quote;
}

describe("customer sharing", () => {
  it("keeps half-cent lines, rooms, taxes and messages on the same issued version", async () => {
    for (const [quantity, unitPriceCents, vatPercent, subtotal, tax, total] of [
      [0.69, 1150, 0, "$7.94", "", "$7.94"],
      [1, 10250, 8.2, "$102.50", "$8.41", "$110.91"],
      [1, 100000, 8.25, "$1,000.00", "$82.50", "$1,082.50"],
    ] as const) {
      const quote = makeQuote({ lineItems: [makeLine({ quantity, unitPriceCents })] }, { ...usContractor, vatPercent });
      const pdf = await buildCustomerQuotePdfDoc(quote, ilContractor, null, DEFAULT_PDF_SETTINGS);
      expect(pdf.renderedText.filter(text => text.includes(subtotal)).length).toBeGreaterThanOrEqual(2);
      if (quantity === 0.69) expect(pdf.renderedText.join(" ")).not.toContain("$7.93");
      if (tax) expect(pdf.renderedText).toContain(tax);
      expect(pdf.renderedText).toContain(total);
      expect(buildQuoteShareMessage(quote, ilContractor, null)).toContain(total);
      expect(buildFollowUpMessage(quote, ilContractor, null)).toContain(total);
    }
  });

  it("preserves an older issued line and blocks reshare when old PDF and approval tax disagree", async () => {
    const old = makeQuote({ lineItems: [makeLine({ quantity: 0.69, unitPriceCents: 1150 })] });
    delete old.customerQuote!.rounding;
    old.customerQuote!.totalCents = 793;
    expect(buildFollowUpMessage(old, ilContractor, null)).toContain("$7.93");
    const pdf = await buildCustomerQuotePdfDoc(old, ilContractor, null, DEFAULT_PDF_SETTINGS);
    expect(pdf.renderedText).toContain("$7.93");
    expect(pdf.renderedText).not.toContain("$7.94");
    const ambiguous = makeQuote({ lineItems: [makeLine({ unitPriceCents: 10250 })] }, { ...usContractor, vatPercent: 8.2 });
    delete ambiguous.customerQuote!.rounding;
    expect(() => buildFollowUpMessage(ambiguous, ilContractor, null)).toThrow(/duplicate/i);
    await expect(buildCustomerQuotePdfDoc(ambiguous, ilContractor, null)).rejects.toThrow(/duplicate/i);
  });

  function installation(valvePrice: number | null) {
    return makeQuote({
      status: "draft_local",
      sentAt: null,
      totalCents: 83000,
      lineItems: [
        makeLine({ name: "Installation", unit: "job", unitPriceCents: 83000 }),
        makeLine({
          id: "v", clientId: "v", name: "Valves", quantity: 2, unitPriceCents: valvePrice,
          optionGroupId: "g1", optionRole: "base",
        }),
        makeLine({
          id: "alt", clientId: "alt", name: "Premium valves", unitPriceCents: null,
          optionGroupId: "g1", optionRole: "alt",
        }),
      ],
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the sent recipient, work and taxed USD total after the profile and local fields change", async () => {
    const original = makeQuote({}, { ...usContractor, vatPercent: 8.25 });
    const quote = {
      ...original,
      customerName: "Changed Customer",
      customerPhone: "5550001000",
      jobTitle: "Changed Title",
      clientSentence: "Changed Scope",
      exclusions: "Changed Exclusions",
      lineItems: [makeLine({ name: "Changed Item", unitPriceCents: null })],
      totalCents: 0,
    };
    const pdf = await buildCustomerQuotePdfDoc(quote, ilContractor, null, DEFAULT_PDF_SETTINGS);
    const text = pdf.renderedText.join("\n");
    expect(pdf.filename).toBe("jordan-miller.pdf");
    expect(pdf.format).toBe("letter");
    for (const expected of ["Jordan Miller", "(555) 010-9988", "Water heater replacement",
      "Includes haul-away", "Permit fees", "$1,450.00", "$119.63", "$1,569.63"]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toMatch(/Changed|5550001000|₪/);
    for (const message of [buildQuoteShareMessage, buildFollowUpMessage]) {
      const body = message(quote, ilContractor, null);
      expect(body).toContain("Hi Jordan");
      expect(body).toContain("Main bathroom & water heater upgrade");
      expect(body).toContain("$1,569.63");
    }
    const share = vi.fn();
    vi.stubGlobal("navigator", { canShare: () => true, share });
    await shareOrDownloadPdf(quote, ilContractor, null);
    expect(share).toHaveBeenCalledWith(expect.objectContaining({
      title: "Main bathroom & water heater upgrade",
      text: expect.stringContaining("$1,569.63"),
    }));
  });

  it("blocks PDF and messages without the original version or with missing snapshot prices", async () => {
    const share = vi.fn();
    vi.stubGlobal("navigator", { canShare: () => true, share });
    const missing = makeQuote({ customerQuote: null });
    const incomplete = makeQuote({ lineItems: [makeLine({ unitPriceCents: null })] });
    incomplete.lineItems = [makeLine()];
    for (const quote of [missing, incomplete]) {
      expect(() => buildQuoteShareMessage(quote, usContractor, null)).toThrow();
      expect(() => buildFollowUpMessage(quote, usContractor, null)).toThrow();
      await expect(buildCustomerQuotePdf(quote, usContractor, null)).rejects.toThrow();
      await expect(shareOrDownloadPdf(quote, usContractor, null)).rejects.toThrow();
    }
    expect(share).not.toHaveBeenCalled();
  });

  it("blocks the partial $830 quote before generating a PDF, message or browser action", async () => {
    const quote = installation(null);
    const snapshot = structuredClone(quote);
    const link = "https://vela.example/q/test";
    const canShare = vi.fn(() => true);
    const share = vi.fn();
    const createUrl = vi.spyOn(URL, "createObjectURL");
    const check = vi.fn(async () => {});
    vi.stubGlobal("navigator", { canShare, share });
    expect(() => buildQuoteShareMessage(quote, usContractor, link)).toThrow(/positive price/);
    expect(() => buildFollowUpMessage(quote, usContractor, link)).toThrow(/positive price/);
    await expect(buildCustomerQuotePdfDoc(quote, usContractor, link)).rejects.toThrow(/positive price/);
    await expect(buildCustomerQuotePdf(quote, usContractor, link)).rejects.toThrow(/positive price/);
    await expect(shareOrDownloadPdf(quote, usContractor, link, undefined, check))
      .rejects.toThrow(/positive price/);
    expect(check).not.toHaveBeenCalled();
    expect(canShare).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(createUrl).not.toHaveBeenCalled();
    expect(quote).toEqual(snapshot);
  });

  it("shows $900 after pricing two valves at $35, excluding the unpriced alternate", async () => {
    const quote = installation(3500);
    const result = await buildCustomerQuotePdfDoc(quote, usContractor, null, DEFAULT_PDF_SETTINGS);
    const text = result.renderedText.join("\n");
    expect(text).toContain("$900.00");
    expect(text).toContain("Valves");
    expect(text).not.toContain("Premium valves");
    expect(text).not.toContain("TBD");
    expect(buildQuoteShareMessage(quote, usContractor, null)).toContain("$900.00");
    expect(buildFollowUpMessage(quote, usContractor, null)).toContain("$900.00");
    const share = vi.fn();
    vi.stubGlobal("navigator", { canShare: () => true, share });
    await expect(shareOrDownloadPdf(quote, usContractor, null)).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining("$900.00"),
      files: [expect.any(File)],
    }));
  });

  it("downloads a completed PDF after the final check when native sharing is unavailable", async () => {
    vi.useFakeTimers();
    const anchor = { click: vi.fn(), remove: vi.fn(), href: "", download: "" };
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", { createElement: () => anchor, body: { appendChild: vi.fn() } });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:estimate");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const check = vi.fn(async () => { expect(anchor.click).not.toHaveBeenCalled(); });
    await expect(shareOrDownloadPdf(installation(3500), usContractor, null, undefined, check))
      .resolves.toBe("downloaded");
    expect(check).toHaveBeenCalledOnce();
    expect(anchor.href).toBe("blob:estimate");
    expect(anchor.download).toMatch(/\.pdf$/);
    expect(anchor.click).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:estimate");
  });

  it.each([true, false])("stops a stale PDF before handoff (native sharing: %s)", async (native) => {
    const share = vi.fn();
    vi.stubGlobal("navigator", { canShare: () => native, share });
    const createUrl = vi.spyOn(URL, "createObjectURL");
    const check = vi.fn(async () => { throw new Error("Quote changed"); });
    await expect(shareOrDownloadPdf(installation(3500), usContractor, null, undefined, check))
      .rejects.toThrow("Quote changed");
    expect(check).toHaveBeenCalledOnce();
    expect(share).not.toHaveBeenCalled();
    expect(createUrl).not.toHaveBeenCalled();
  });
});

describe("quote PDF v1 generation", () => {
  it("builds a deterministic US Letter Light PDF with trust header, dates, and closing block", async () => {
    const settings: PdfSettings = {
      ...DEFAULT_PDF_SETTINGS,
      businessName: "Miller & Sons Plumbing",
      licenseOrTaxId: "CA Lic #998877",
      paymentMethods: "Zelle, Check, Credit Card",
      termsNote: "1-year workmanship warranty. Change orders approved in writing.",
      showSignatureBlock: true,
      showQrCode: true,
    };

    const result = await buildCustomerQuotePdfDoc(
      makeQuote(),
      usContractor,
      "https://vela.app/q/test-token-123",
      settings,
    );

    expect(result.format).toBe("letter");
    expect(result.isRtl).toBe(false);
    expect(result.unicodeFontActive).toBe(false);
    expect(result.doc.getNumberOfPages()).toBe(1);

    const joined = result.renderedText.join("\n");
    expect(joined).toContain("Q-9F8E7D");
    expect(joined).toContain("Issued: Nov 2, 2026");
    expect(joined).toContain("Valid until: Nov 16, 2026");
    expect(joined).toContain("Miller & Sons Plumbing");
    expect(joined).toContain("CA Lic #998877");
    expect(joined).toContain("(555) 019-3344 · sam@acmeplumbing.example");
    expect(joined).toContain("Jordan Miller");
    expect(joined).toContain("(555) 010-9988");
    expect(joined).toContain("Zelle, Check, Credit Card");
    expect(joined).toContain("1-year workmanship warranty");
    expect(joined).toContain("Signature");
    expect(joined).toContain("Printed Name");
    expect(joined).toContain("Date");
    expect(joined).toContain("Estimate valid 14 days · Prepared with Vela");

    const blob = await buildCustomerQuotePdf(
      makeQuote(),
      usContractor,
      "https://vela.app/q/test-token-123",
      settings,
    );
    expect(blob.size).toBeGreaterThan(1000);
  });

  it("enforces privacy allowlist and never leaks private notes, photos, provenance, or alt lines", async () => {
    const quote = makeQuote({
      lineItems: [
        makeLine({ optionGroupId: "g1", optionRole: "base", name: "Standard Valve" }),
        makeLine({
          id: "line-alt",
          clientId: "line-alt",
          name: "ALT_OPTION_SHOULD_STAY_HIDDEN",
          optionGroupId: "g1",
          optionRole: "alt",
          unitPriceCents: 999900,
        }),
      ],
    });
    const result = await buildCustomerQuotePdfDoc(quote, usContractor, null, DEFAULT_PDF_SETTINGS);
    const joined = result.renderedText.join("\n");
    expect(joined).toContain("Standard Valve");
    expect(joined).not.toContain("ALT_OPTION_SHOULD_STAY_HIDDEN");
    expect(joined).not.toContain("SECRET_LINE_NOTE_DO_NOT_LEAK");
    expect(joined).not.toContain("SECRET_QUOTE_NOTE_DO_NOT_LEAK");
    expect(joined).not.toContain("SECRET_ROOM_NOTE");
    expect(joined).not.toContain("SECRETPHOTO");
    expect(joined).not.toContain("priceSource");
    expect(joined).not.toContain("learned");
  });

  it("generates IL A4 Hebrew/RTL PDF with real ₪ glyph and 18% VAT labels", async () => {
    const ilQuote = makeQuote({
      serverId: null,
      localId: "il998877-local",
      customerName: "דנה כהן",
      jobTitle: "התקנת מזגן מיני מרכזי בסלון",
      customerPhone: "052-111-2233",
      rooms: [{ id: "r-il", name: "סלון", privateNote: null }],
      lineItems: [
        makeLine({
          id: "l-il-1",
          roomId: "r-il",
          name: "מזגן תדיראן 3.5 כ״ס",
          quantity: 1,
          unitPriceCents: 450000,
        }),
      ],
      clientSentence: "כולל התקנה תקנית והפעלה.",
      exclusions: "לא כולל עבודות גבס.",
    }, ilContractor);

    const settings: PdfSettings = {
      ...DEFAULT_PDF_SETTINGS,
      licenseOrTaxId: "ע.מ. 515253545",
      paymentMethods: "ביט / העברה בנקאית",
    };

    const result = await buildCustomerQuotePdfDoc(
      ilQuote,
      ilContractor,
      "https://vela.app/q/il-token",
      settings,
    );

    expect(result.format).toBe("a4");
    expect(result.isRtl).toBe(true);
    expect(result.unicodeFontActive).toBe(true);
    expect(result.filename).toBe("דנה-כהן.pdf");

    const joined = result.renderedText.join("\n");
    expect(joined).toContain("₪4,500.00");
    expect(joined).not.toContain("ILS ");
    expect(joined).toContain("Subtotal (before VAT)");
    expect(joined).toContain("VAT (18%)");
    expect(joined).toContain("TOTAL (incl. VAT)");
    expect(joined).toContain("₪810.00");
    expect(joined).toContain("₪5,310.00");
    expect(joined).toContain("ע.מ. 515253545");
    expect(joined).toContain("Q-IL9988");
  });

  it("shows Osek Patur tax status label when IL VAT is 0%", async () => {
    const osekContractor: ContractorProfile = { ...ilContractor, vatPercent: 0 };
    const result = await buildCustomerQuotePdfDoc(
      makeQuote({ customerName: "Yossi Levi" }, osekContractor),
      osekContractor,
      null,
      {
        ...DEFAULT_PDF_SETTINGS,
        businessName: "Yossi Electric",
        taxStatusLabel: "Osek Patur — VAT exempt",
      },
    );
    expect(result.format).toBe("a4");
    const joined = result.renderedText.join("\n");
    expect(joined).toContain("Osek Patur — VAT exempt");
    expect(joined).not.toContain("VAT (18%)");
  });

  it("rejects a PDF when multiple selected items still need prices", async () => {
    const quote = makeQuote({
      lineItems: [
        makeLine({ id: "l1", name: "Outlet swap", unitPriceCents: 15000 }),
        makeLine({ id: "l2", name: "Panel inspection", unitPriceCents: null }),
        makeLine({ id: "l3", name: "Surge protector", unitPriceCents: null }),
      ],
    });
    await expect(buildCustomerQuotePdfDoc(quote, usContractor, null, DEFAULT_PDF_SETTINGS))
      .rejects.toThrow(/positive price/);
  });

  it("paginates very long scope/exclusions text across multiple pages", async () => {
    const longParagraph = Array.from(
      { length: 70 },
      (_, i) => `Clause ${i + 1}: Contractor will verify line pressure, fittings, and code compliance before closing.`,
    ).join(" ");

    const quote = makeQuote({
      clientSentence: longParagraph,
      exclusions: longParagraph,
    });
    const result = await buildCustomerQuotePdfDoc(
      quote,
      usContractor,
      "https://vela.app/q/multi",
      DEFAULT_PDF_SETTINGS,
    );
    expect(result.doc.getNumberOfPages()).toBeGreaterThan(1);
    const joined = result.renderedText.join("\n");
    expect(joined).toContain("Page 1 of");
    expect(joined).toContain("Clause 70:");
  });

  it("supports dark theme, hiding QR/signature, and Unicode filename sanitization", async () => {
    const result = await buildCustomerQuotePdfDoc(
      makeQuote({ customerName: "משפחת לוי!" }),
      usContractor,
      "https://vela.app/q/dark",
      {
        ...DEFAULT_PDF_SETTINGS,
        theme: "dark",
        accentColor: "#2563EB",
        showQrCode: false,
        showSignatureBlock: false,
      },
    );
    const joined = result.renderedText.join("\n");
    expect(joined).not.toContain("Printed Name");
    expect(result.filename).toBe("משפחת-לוי.pdf");
    expect(buildPdfFilename({ customerName: "!!!", jobTitle: null })).toBe("vela-quote.pdf");
    expect(computeQuoteReference({ serverId: null, localId: "ab-cd-1234" })).toBe("Q-ABCD12");
  });

  it("handles Hebrew detection and bidi reordering safely", () => {
    expect(containsHebrew("שלום")).toBe(true);
    expect(containsHebrew("Hello")).toBe(false);
    expect(reorderBidiLine("Hello $120.00", "ltr")).toBe("Hello $120.00");
    const reordered = reorderBidiLine("ברז (מטבח) ₪250.00", "rtl");
    expect(reordered).toContain("₪250.00");
    expect(reordered).not.toBe("ברז (מטבח) ₪250.00");
  });
});
