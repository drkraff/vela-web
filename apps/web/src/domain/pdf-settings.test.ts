import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PDF_SETTINGS,
  PDF_SETTINGS_KEY,
  buildPdfFooterText,
  hexToRgb,
  isValidLogoDataUrl,
  normalizePdfSettings,
  readPdfSettings,
  resetPdfSettings,
  savePdfSettings,
} from "./pdf-settings";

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
    expect(readPdfSettings()).toEqual(DEFAULT_PDF_SETTINGS);
    storage.set(PDF_SETTINGS_KEY, "{not-json");
    expect(readPdfSettings()).toEqual(DEFAULT_PDF_SETTINGS);
  });

  it("saves, normalizes, reads, and resets settings cleanly", () => {
    savePdfSettings({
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
    });

    expect(readPdfSettings()).toEqual({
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

    resetPdfSettings();
    expect(readPdfSettings()).toEqual(DEFAULT_PDF_SETTINGS);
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
