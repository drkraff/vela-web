export type PdfTheme = "dark" | "light";

export const PDF_ACCENT_PRESETS = [
  { id: "orange", label: "Vela Orange", hex: "#FF6B2C" },
  { id: "blue", label: "Royal Blue", hex: "#2563EB" },
  { id: "emerald", label: "Emerald", hex: "#10B981" },
  { id: "amber", label: "Amber", hex: "#F59E0B" },
  { id: "violet", label: "Violet", hex: "#8B5CF6" },
] as const;

export const PDF_VALIDITY_OPTIONS = [3, 7, 14, 30] as const;

export interface PdfSettings {
  theme: PdfTheme;
  accentColor: string;
  businessName: string;
  contactLine: string;
  licenseOrTaxId: string;
  taxStatusLabel: string;
  paymentMethods: string;
  termsNote: string;
  footerText: string;
  validityDays: number;
  logoDataUrl: string | null;
  showApprovalLink: boolean;
  showSignatureBlock: boolean;
  showQrCode: boolean;
}

export const PDF_SETTINGS_KEY = "vela_pdf_settings_v1";
export const MAX_LOGO_DATA_URL_LENGTH = 350_000;

export const DEFAULT_PDF_SETTINGS: PdfSettings = {
  theme: "light",
  accentColor: "#FF6B2C",
  businessName: "",
  contactLine: "",
  licenseOrTaxId: "",
  taxStatusLabel: "",
  paymentMethods: "",
  termsNote: "",
  footerText: "",
  validityDays: 14,
  logoDataUrl: null,
  showApprovalLink: true,
  showSignatureBlock: true,
  showQrCode: true,
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_RE.test(value.trim());
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = isValidHexColor(hex) ? hex.trim().slice(1) : DEFAULT_PDF_SETTINGS.accentColor.slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function isValidLogoDataUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length > MAX_LOGO_DATA_URL_LENGTH) return false;
  return /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value);
}

export function normalizePdfSettings(raw: unknown): PdfSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_PDF_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const theme: PdfTheme = obj.theme === "dark" ? "dark" : "light";
  const accentColor = isValidHexColor(obj.accentColor)
    ? obj.accentColor.trim().toUpperCase()
    : DEFAULT_PDF_SETTINGS.accentColor;
  const businessName =
    typeof obj.businessName === "string" ? obj.businessName.slice(0, 80) : "";
  const contactLine =
    typeof obj.contactLine === "string" ? obj.contactLine.slice(0, 120) : "";
  const licenseOrTaxId =
    typeof obj.licenseOrTaxId === "string" ? obj.licenseOrTaxId.slice(0, 80) : "";
  const taxStatusLabel =
    typeof obj.taxStatusLabel === "string" ? obj.taxStatusLabel.slice(0, 80) : "";
  const paymentMethods =
    typeof obj.paymentMethods === "string" ? obj.paymentMethods.slice(0, 160) : "";
  const termsNote =
    typeof obj.termsNote === "string" ? obj.termsNote.slice(0, 320) : "";
  const footerText =
    typeof obj.footerText === "string" ? obj.footerText.slice(0, 160) : "";
  const validityRaw = Number(obj.validityDays);
  const validityDays =
    Number.isInteger(validityRaw) && validityRaw >= 1 && validityRaw <= 365
      ? validityRaw
      : DEFAULT_PDF_SETTINGS.validityDays;
  const logoDataUrl = isValidLogoDataUrl(obj.logoDataUrl) ? obj.logoDataUrl : null;
  const showApprovalLink =
    typeof obj.showApprovalLink === "boolean"
      ? obj.showApprovalLink
      : DEFAULT_PDF_SETTINGS.showApprovalLink;
  const showSignatureBlock =
    typeof obj.showSignatureBlock === "boolean"
      ? obj.showSignatureBlock
      : DEFAULT_PDF_SETTINGS.showSignatureBlock;
  const showQrCode =
    typeof obj.showQrCode === "boolean"
      ? obj.showQrCode
      : DEFAULT_PDF_SETTINGS.showQrCode;

  return {
    theme,
    accentColor,
    businessName,
    contactLine,
    licenseOrTaxId,
    taxStatusLabel,
    paymentMethods,
    termsNote,
    footerText,
    validityDays,
    logoDataUrl,
    showApprovalLink,
    showSignatureBlock,
    showQrCode,
  };
}

export function pdfSettingsKeyForContractor(
  contractorId: string | null | undefined,
): string | null {
  const trimmed = typeof contractorId === "string" ? contractorId.trim() : "";
  if (!trimmed) return null;
  return `${PDF_SETTINGS_KEY}:${trimmed}`;
}

export function clearLegacyPdfSettings(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(PDF_SETTINGS_KEY);
  } catch {
  }
}

export function readPdfSettings(contractorId: string | null | undefined): PdfSettings {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_PDF_SETTINGS };
  }
  clearLegacyPdfSettings();
  const key = pdfSettingsKeyForContractor(contractorId);
  if (!key) {
    return { ...DEFAULT_PDF_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { ...DEFAULT_PDF_SETTINGS };
    return normalizePdfSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PDF_SETTINGS };
  }
}

export function savePdfSettings(
  settings: PdfSettings,
  contractorId: string | null | undefined,
): PdfSettings {
  const normalized = normalizePdfSettings(settings);
  clearLegacyPdfSettings();
  const key = pdfSettingsKeyForContractor(contractorId);
  if (key && typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(key, JSON.stringify(normalized));
    } catch {
    }
  }
  return normalized;
}

export function resetPdfSettings(contractorId: string | null | undefined): PdfSettings {
  clearLegacyPdfSettings();
  const key = pdfSettingsKeyForContractor(contractorId);
  if (key && typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(key);
    } catch {
    }
  }
  return { ...DEFAULT_PDF_SETTINGS };
}

export function buildPdfFooterText(
  settings: Pick<PdfSettings, "footerText" | "validityDays">,
  page: number,
  totalPages: number,
): string {
  const base =
    settings.footerText.trim() ||
    (settings.validityDays === 3
      ? "Estimate valid 72 hours · Prepared with Vela"
      : `Estimate valid ${settings.validityDays} days · Prepared with Vela`);
  return totalPages > 1 ? `${base} · Page ${page} of ${totalPages}` : base;
}

/**
 * Downscales an uploaded logo file to a lightweight PNG data URL suitable
 * for embedding in jsPDF and storing in localStorage.
 */
export async function compressLogoFile(file: File): Promise<string> {
  if (!/^image\/(?:png|jpeg|webp)$/i.test(file.type)) {
    throw new Error("Please choose a PNG, JPG, or WebP logo.");
  }
  const sourceUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read logo file."));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode logo image."));
    el.src = sourceUrl;
  });

  const maxW = 280;
  const maxH = 112;
  const scale = Math.min(1, maxW / img.width, maxH / img.height);
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable for logo resize.");
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let dataUrl = canvas.toDataURL("image/png");
  if (!isValidLogoDataUrl(dataUrl)) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  }
  if (!isValidLogoDataUrl(dataUrl)) {
    throw new Error("Logo is too large. Try a smaller image.");
  }
  return dataUrl;
}
