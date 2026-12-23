import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCustomerQuotePdf,
  buildCustomerQuotePdfDoc,
  buildPdfFilename,
  computeQuoteReference,
} from "./share";
import { DEFAULT_PDF_SETTINGS, PDF_SETTINGS_KEY, type PdfSettings } from "./pdf-settings";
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

function makeQuote(overrides: Partial<Quote> = {}): Quote {
  return {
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
}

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
    });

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
      makeQuote({ customerName: "Yossi Levi" }),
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

  it("annotates TBD items honestly on hero and summary totals", async () => {
    const quote = makeQuote({
      lineItems: [
        makeLine({ id: "l1", name: "Outlet swap", unitPriceCents: 15000 }),
        makeLine({ id: "l2", name: "Panel inspection", unitPriceCents: null }),
        makeLine({ id: "l3", name: "Surge protector", unitPriceCents: null }),
      ],
    });
    const result = await buildCustomerQuotePdfDoc(quote, usContractor, null, DEFAULT_PDF_SETTINGS);
    const joined = result.renderedText.join("\n");
    expect(joined).toContain("Excludes 2 TBD items");
    expect(joined).toContain("TBD");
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

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads saved PDF branding only for the matching contractor id", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });

    storage.set(
      `${PDF_SETTINGS_KEY}:${usContractor.id}`,
      JSON.stringify({
        ...DEFAULT_PDF_SETTINGS,
        businessName: "Contractor A Custom Brand",
        licenseOrTaxId: "LIC-A-999",
      }),
    );

    const quote = makeQuote();
    const forA = await buildCustomerQuotePdfDoc(quote, usContractor, null);
    expect(forA.renderedText.join("\n")).toContain("Contractor A Custom Brand");
    expect(forA.renderedText.join("\n")).toContain("LIC-A-999");

    const otherContractor: ContractorProfile = {
      ...usContractor,
      id: "c-other",
      displayName: "Other Plumbing",
    };
    const forB = await buildCustomerQuotePdfDoc(quote, otherContractor, null);
    expect(forB.renderedText.join("\n")).not.toContain("Contractor A Custom Brand");
    expect(forB.renderedText.join("\n")).not.toContain("LIC-A-999");

    const demoContractor: ContractorProfile = {
      ...usContractor,
      id: "demo-contractor",
      displayName: "Vela Demo Plumbing",
    };
    const forDemo = await buildCustomerQuotePdfDoc(quote, demoContractor, null);
    expect(forDemo.renderedText.join("\n")).not.toContain("Contractor A Custom Brand");

    const forSignedOut = await buildCustomerQuotePdfDoc(quote, null, null);
    expect(forSignedOut.renderedText.join("\n")).not.toContain("Contractor A Custom Brand");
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
