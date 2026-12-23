import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PDF_SETTINGS,
  PDF_SETTINGS_KEY,
  buildPdfFooterText,
  clearLegacyPdfSettings,
  hexToRgb,
  isValidLogoDataUrl,
  normalizePdfSettings,
  pdfSettingsKeyForContractor,
  readPdfSettings,
  resetPdfSettings,
  savePdfSettings,
  type PdfSettings,
} from "./pdf-settings";

function makeBranding(overrides: Partial<PdfSettings> = {}): PdfSettings {
  return {
    theme: "dark",
    accentColor: "#2563eb",
    businessName: "Acme Electric",
    contactLine: "(555) 010-2200 · Lic #99",
    licenseOrTaxId: "CA Lic #123456",
    taxStatusLabel: "Osek Patur — VAT exempt",
    paymentMethods: "Zelle, Check, Card",
    termsNote: "1-year workmanship warranty. Change orders priced before work.",
    footerText: "Net 15 upon completion",
    validityDays: 14,
    logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    showApprovalLink: false,
    showSignatureBlock: false,
    showQrCode: false,
    ...overrides,
  };
}

describe("pdf-settings", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns defaults when nothing is saved or JSON is corrupt", () => {
    expect(readPdfSettings("contractor-a")).toEqual(DEFAULT_PDF_SETTINGS);
    storage.set(pdfSettingsKeyForContractor("contractor-a")!, "{not-json");
    expect(readPdfSettings("contractor-a")).toEqual(DEFAULT_PDF_SETTINGS);
  });

  it("saves, normalizes, reads, and resets settings scoped by contractor id", () => {
    savePdfSettings(makeBranding(), "contractor-a");

    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);
    expect(readPdfSettings("contractor-a")).toEqual({
      theme: "dark",
      accentColor: "#2563EB",
      businessName: "Acme Electric",
      contactLine: "(555) 010-2200 · Lic #99",
      licenseOrTaxId: "CA Lic #123456",
      taxStatusLabel: "Osek Patur — VAT exempt",
      paymentMethods: "Zelle, Check, Card",
      termsNote: "1-year workmanship warranty. Change orders priced before work.",
      footerText: "Net 15 upon completion",
      validityDays: 14,
      logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      showApprovalLink: false,
      showSignatureBlock: false,
      showQrCode: false,
    });

    resetPdfSettings("contractor-a");
    expect(readPdfSettings("contractor-a")).toEqual(DEFAULT_PDF_SETTINGS);
  });

  it("isolates branding between contractors and demo mode", () => {
    const brandingA = makeBranding({ businessName: "Alpha Plumbing" });
    savePdfSettings(brandingA, "contractor-a");

    expect(readPdfSettings("contractor-b")).toEqual(DEFAULT_PDF_SETTINGS);
    expect(readPdfSettings("demo-contractor")).toEqual(DEFAULT_PDF_SETTINGS);
    expect(readPdfSettings("contractor-a").businessName).toBe("Alpha Plumbing");

    const brandingB = makeBranding({ businessName: "Beta HVAC" });
    savePdfSettings(brandingB, "contractor-b");
    resetPdfSettings("contractor-b");

    expect(readPdfSettings("contractor-b")).toEqual(DEFAULT_PDF_SETTINGS);
    expect(readPdfSettings("contractor-a").businessName).toBe("Alpha Plumbing");
  });

  it("returns defaults and refuses unscoped writes or resets when signed out", () => {
    savePdfSettings(makeBranding({ businessName: "Alpha Plumbing" }), "contractor-a");

    expect(readPdfSettings(null)).toEqual(DEFAULT_PDF_SETTINGS);
    expect(readPdfSettings(undefined)).toEqual(DEFAULT_PDF_SETTINGS);
    expect(readPdfSettings("   ")).toEqual(DEFAULT_PDF_SETTINGS);

    savePdfSettings(makeBranding({ businessName: "Ghost Co" }), null);
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);
    expect(storage.size).toBe(1);

    resetPdfSettings(null);
    expect(readPdfSettings("contractor-a").businessName).toBe("Alpha Plumbing");
  });

  it("drops the legacy unscoped key without attributing it to any contractor", () => {
    storage.set(PDF_SETTINGS_KEY, JSON.stringify(makeBranding({ businessName: "Legacy Co" })));

    expect(readPdfSettings("contractor-a")).toEqual(DEFAULT_PDF_SETTINGS);
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);
    expect(storage.has("vela_pdf_settings_v1:contractor-a")).toBe(false);

    storage.set(PDF_SETTINGS_KEY, JSON.stringify(makeBranding({ businessName: "Legacy Co" })));
    clearLegacyPdfSettings();
    expect(storage.has(PDF_SETTINGS_KEY)).toBe(false);
    expect(readPdfSettings("demo-contractor")).toEqual(DEFAULT_PDF_SETTINGS);
  });

  it("builds a scoped key only for non-empty contractor ids", () => {
    expect(pdfSettingsKeyForContractor("abc-123")).toBe("vela_pdf_settings_v1:abc-123");
    expect(pdfSettingsKeyForContractor(" demo-contractor ")).toBe(
      "vela_pdf_settings_v1:demo-contractor",
    );
    expect(pdfSettingsKeyForContractor("")).toBeNull();
    expect(pdfSettingsKeyForContractor("   ")).toBeNull();
    expect(pdfSettingsKeyForContractor(null)).toBeNull();
    expect(pdfSettingsKeyForContractor(undefined)).toBeNull();
  });

  it("sanitizes invalid accent colors, validity, toggles, long strings, and logo URLs", () => {
    const normalized = normalizePdfSettings({
      theme: "neon",
      accentColor: "javascript:alert(1)",
      validityDays: 999,
      logoDataUrl: "https://evil.example/logo.png",
      licenseOrTaxId: "x".repeat(120),
      taxStatusLabel: "y".repeat(120),
      paymentMethods: "z".repeat(200),
      termsNote: "t".repeat(400),
      showSignatureBlock: "yes",
      showQrCode: 1,
    });
    expect(normalized.theme).toBe("light");
    expect(normalized.accentColor).toBe("#FF6B2C");
    expect(normalized.validityDays).toBe(14);
    expect(normalized.logoDataUrl).toBeNull();
    expect(normalized.licenseOrTaxId).toHaveLength(80);
    expect(normalized.taxStatusLabel).toHaveLength(80);
    expect(normalized.paymentMethods).toHaveLength(160);
    expect(normalized.termsNote).toHaveLength(320);
    expect(normalized.showSignatureBlock).toBe(true);
    expect(normalized.showQrCode).toBe(true);
    expect(isValidLogoDataUrl("data:image/svg+xml;base64,AAAA")).toBe(false);
  });

  it("parses hex colors to RGB tuples", () => {
    expect(hexToRgb("#2563EB")).toEqual([37, 99, 235]);
    expect(hexToRgb("bad")).toEqual([255, 107, 44]);
  });

  it("builds footer text with custom override, validity, and pagination", () => {
    expect(buildPdfFooterText({ footerText: "", validityDays: 3 }, 1, 1)).toBe(
      "Estimate valid 72 hours · Prepared with Vela",
    );
    expect(buildPdfFooterText({ footerText: "", validityDays: 14 }, 2, 3)).toBe(
      "Estimate valid 14 days · Prepared with Vela · Page 2 of 3",
    );
    expect(buildPdfFooterText({ footerText: "50% deposit due", validityDays: 7 }, 1, 2)).toBe(
      "50% deposit due · Page 1 of 2",
    );
  });
});
