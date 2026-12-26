import type { jsPDF } from "jspdf";
import qrcode from "qrcode-generator";
import type { ContractorProfile, Quote } from "../types/models";
import {
  computeTaxTotals,
  formatMoneyCents,
  formatQuantity,
  taxLabelForCountry,
  unitShortLabel,
} from "./money";
import {
  buildPdfFooterText,
  hexToRgb,
  normalizePdfSettings,
  readPdfSettings,
  type PdfSettings,
} from "./pdf-settings";
import {
  hasHebrewContent,
  needsUnicodePdfFont,
  registerHebrewFonts,
  reorderBidiLine,
} from "./pdf-hebrew";
import { customerLineCents, customerTotalError, isFrozenStatus, quoteShareError, toCustomerQuotePayload } from "./quote-logic";

type Rgb = [number, number, number];

interface PdfPalette {
  bg: Rgb;
  surface: Rgb;
  card: Rgb;
  border: Rgb;
  borderStrong: Rgb;
  text: Rgb;
  bodyText: Rgb;
  muted: Rgb;
  dim: Rgb;
  accent: Rgb;
  accentText: Rgb;
  accentSoftBg: Rgb;
  accentSoftBorder: Rgb;
  footerLine: Rgb;
  qrDark: Rgb;
  qrLight: Rgb;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function buildPalette(theme: PdfSettings["theme"], accentHex: string): PdfPalette {
  const accent = hexToRgb(accentHex);
  if (theme === "dark") {
    return {
      bg: [15, 15, 15],
      surface: [24, 24, 24],
      card: [30, 30, 30],
      border: [46, 46, 46],
      borderStrong: [63, 63, 63],
      text: [255, 255, 255],
      bodyText: [228, 228, 228],
      muted: [168, 168, 168],
      dim: [122, 122, 122],
      accent,
      accentText: mixRgb(accent, [255, 255, 255], 0.2),
      accentSoftBg: mixRgb([24, 24, 24], accent, 0.16),
      accentSoftBorder: mixRgb([24, 24, 24], accent, 0.42),
      footerLine: [38, 38, 38],
      qrDark: [17, 24, 39],
      qrLight: [255, 255, 255],
    };
  }
  return {
    bg: [255, 255, 255],
    surface: [248, 250, 252],
    card: [248, 250, 252],
    border: [229, 231, 235],
    borderStrong: [209, 213, 219],
    text: [17, 24, 39],
    bodyText: [55, 65, 81],
    muted: [75, 85, 99],
    dim: [107, 114, 128],
    accent,
    accentText: mixRgb(accent, [17, 24, 39], 0.18),
    accentSoftBg: mixRgb([255, 255, 255], accent, 0.11),
    accentSoftBorder: mixRgb([255, 255, 255], accent, 0.35),
    footerLine: [229, 231, 235],
    qrDark: [17, 24, 39],
    qrLight: [255, 255, 255],
  };
}

export function isIOSDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * Cross-platform sms: deep link (iOS uses &body=, Android uses ?body=).
 */
export function buildSmsHref(phone: string | null | undefined, message: string): string {
  const digits = (phone ?? "").replace(/[^\d+]/g, "");
  const sep = isIOSDevice() ? "&" : "?";
  return `sms:${digits}${sep}body=${encodeURIComponent(message)}`;
}

/**
 * Normalize a contractor-entered phone number for wa.me (digits only, E.164 without '+').
 * Returns empty string if no usable digits were provided so WhatsApp opens the contact picker.
 */
export function normalizeWhatsAppDigits(
  phone: string | null | undefined,
  countryCode?: "US" | "IL" | null,
): string {
  const raw = (phone ?? "").trim();
  if (!raw) return "";
  const hasPlus = raw.startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (hasPlus) return digits;
  if (countryCode === "IL" && digits.startsWith("0") && digits.length >= 9 && digits.length <= 10) {
    return `972${digits.slice(1)}`;
  }
  if (countryCode === "US" && digits.length === 10) {
    return `1${digits}`;
  }
  return digits;
}

export function buildWhatsAppHref(
  phone: string | null | undefined,
  message: string,
  countryCode?: "US" | "IL" | null,
): string {
  const digits = normalizeWhatsAppDigits(phone, countryCode);
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

function shareablePayload(quote: Quote, contractor: ContractorProfile | null) {
  const payload = toCustomerQuotePayload(quote, contractor);
  if (!isFrozenStatus(quote.status)) {
    const error = quoteShareError(quote.lineItems) ?? customerTotalError(payload);
    if (error) throw new Error(error);
  }
  return payload;
}

export function buildQuoteShareMessage(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): string {
  const payload = shareablePayload(quote, contractor);
  const greeting = payload.customerName ? `Hi ${payload.customerName}, ` : "Hi, ";
  const job = payload.jobTitle ? ` for ${payload.jobTitle}` : "";
  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  const totalStr = formatMoneyCents(totals.totalCents, payload.currencyCode);
  const linkPart = approvalUrl ? `\nReview & approve here: ${approvalUrl}` : "";
  return `${greeting}here is your quote${job} (${totalStr}).${linkPart}`;
}

export function buildFollowUpMessage(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): string {
  const payload = shareablePayload(quote, contractor);
  const firstName = payload.customerName?.trim().split(/\s+/)[0] || null;
  const greeting = firstName ? `Hi ${firstName}, ` : "Hi, ";
  const job = payload.jobTitle ? ` for ${payload.jobTitle}` : "";
  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  const totalStr = formatMoneyCents(totals.totalCents, payload.currencyCode);
  const linkPart = approvalUrl ? `\nYou can review & approve it here: ${approvalUrl}` : "";
  return `${greeting}just checking in on the quote${job} (${totalStr}). Let me know if you have any questions!${linkPart}`;
}

export function computeQuoteReference(quote: Pick<Quote, "serverId" | "localId">): string {
  const raw = (quote.serverId ?? quote.localId ?? "").replace(/[^a-zA-Z0-9]/g, "");
  const code = raw.slice(0, 6).toUpperCase() || "DRAFT";
  return `Q-${code}`;
}

export function resolveIssueDate(quote: Pick<Quote, "sentAt" | "createdAt">): Date | null {
  const raw = quote.sentAt ?? quote.createdAt;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export function formatPdfDate(date: Date, countryCode: "US" | "IL" | null): string {
  const locale = countryCode === "IL" ? "en-GB" : "en-US";
  return date.toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function buildPdfFilename(
  quote: Pick<Quote, "customerName" | "jobTitle">,
): string {
  const safeName = (quote.customerName || quote.jobTitle || "vela-quote")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  return `${safeName || "vela-quote"}.pdf`;
}

function pdfSafeText(text: string, unicodeFontActive: boolean): string {
  if (unicodeFontActive) {
    // Heebo supports ₪, ·, ×, —, –, ², • natively. Only replace arrows missing from compact subsets.
    return text.replace(/→/g, ">");
  }
  // Built-in jsPDF Helvetica uses WinAnsi encoding; replace symbols outside WinAnsi safely.
  return text.replace(/₪/g, "ILS ").replace(/→/g, ">");
}

function tbdDisclaimer(count: number): string {
  return `Excludes ${count} TBD ${count === 1 ? "item" : "items"}`;
}

function setRgbFill(doc: jsPDF, rgb: Rgb): void {
  doc.setFillColor(rgb[0], rgb[1], rgb[2]);
}

function setRgbDraw(doc: jsPDF, rgb: Rgb): void {
  doc.setDrawColor(rgb[0], rgb[1], rgb[2]);
}

function setRgbText(doc: jsPDF, rgb: Rgb): void {
  doc.setTextColor(rgb[0], rgb[1], rgb[2]);
}

function decodeBase64ToBytes(b64: string): Uint8Array | null {
  try {
    if (typeof atob === "function") {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts PNG aspect ratio from IHDR header without needing a browser DOM Image.
 * Falls back to 2.2 when unavailable or JPEG.
 */
function estimateLogoAspect(dataUrl: string): number {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return 2.2;
  const bytes = decodeBase64ToBytes(match[1]!.slice(0, 40));
  if (!bytes || bytes.length < 24) return 2.2;
  // PNG signature check: 137 80 78 71
  if (bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) return 2.2;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  if (w > 0 && h > 0) return w / h;
  return 2.2;
}

function drawVectorQrCode(
  doc: jsPDF,
  url: string,
  x: number,
  y: number,
  size: number,
  darkRgb: Rgb,
  lightRgb: Rgb,
): boolean {
  try {
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    const quiet = 2;
    const cell = size / (count + quiet * 2);
    setRgbFill(doc, lightRgb);
    doc.rect(x, y, size, size, "F");
    setRgbFill(doc, darkRgb);
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          doc.rect(
            x + (c + quiet) * cell,
            y + (r + quiet) * cell,
            cell + 0.08,
            cell + 0.08,
            "F",
          );
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the jsPDF document strictly from toCustomerQuotePayload + PdfSettings.
 * Exported primarily so unit tests can inspect page dimensions, page count, and
 * rendered text cleanly without inflating compressed PDF streams.
 */
export async function buildCustomerQuotePdfDoc(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
  rawSettings?: PdfSettings,
): Promise<{
  doc: jsPDF;
  format: "a4" | "letter";
  isRtl: boolean;
  unicodeFontActive: boolean;
  filename: string;
  shareTitle: string;
  renderedText: string[];
}> {
  const payload = shareablePayload(quote, contractor);
  const { jsPDF: JsPDF } = await import("jspdf");
  const settings = normalizePdfSettings(rawSettings ?? readPdfSettings());
  const format: "a4" | "letter" = payload.countryCode === "IL" ? "a4" : "letter";
  const palette = buildPalette(settings.theme, settings.accentColor);

  const fallbackContact = [contractor?.phone, contractor?.email]
    .map((v) => v?.trim())
    .filter(Boolean)
    .join(" · ");
  const businessNameRaw = settings.businessName.trim() || contractor?.displayName?.trim() || "Estimate";
  const contactLineRaw = settings.contactLine.trim() || fallbackContact;
  const licenseRaw = settings.licenseOrTaxId.trim();
  const taxStatusRaw = settings.taxStatusLabel.trim();
  const paymentMethodsRaw = settings.paymentMethods.trim();
  const termsNoteRaw = settings.termsNote.trim();
  const footerOverrideRaw = settings.footerText.trim();

  const textCorpus: Array<string | null | undefined> = [
    businessNameRaw,
    contactLineRaw,
    licenseRaw,
    taxStatusRaw,
    paymentMethodsRaw,
    termsNoteRaw,
    footerOverrideRaw,
    payload.customerName,
    payload.customerPhone,
    payload.jobTitle,
    payload.clientSentence,
    payload.exclusions,
    ...payload.lineItems.flatMap((l) => [l.name, l.roomName]),
  ];

  const isRtl = hasHebrewContent(textCorpus);
  const unicodeFontActive = needsUnicodePdfFont(textCorpus, payload.currencyCode);
  const doc = new JsPDF({ unit: "pt", format });

  const fontFamily = unicodeFontActive ? await registerHebrewFonts(doc) : "helvetica";
  const baseDir: "rtl" | "auto" = isRtl ? "rtl" : "auto";
  const startAlign: "left" | "right" = isRtl ? "right" : "left";
  const endAlign: "left" | "right" = isRtl ? "left" : "right";

  const margin = 36;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 54;
  const startX = isRtl ? margin + contentWidth : margin;
  const endX = isRtl ? margin : margin + contentWidth;

  const renderedText: string[] = [];

  const safe = (text: string) => pdfSafeText(text, unicodeFontActive);
  const shape = (line: string) => (isRtl || /[\u0590-\u05FF]/.test(line) ? reorderBidiLine(line, baseDir) : line);

  const wrapLogical = (text: string, maxWidth: number): string[] => {
    const cleaned = safe(text);
    const wrapped = doc.splitTextToSize(cleaned, maxWidth) as string[];
    return wrapped.length > 0 ? wrapped : [""];
  };

  const drawText = (
    text: string,
    x: number,
    ty: number,
    opts?: { align?: "left" | "center" | "right" },
  ) => {
    renderedText.push(text);
    const visual = shape(safe(text));
    if (opts?.align) {
      doc.text(visual, x, ty, { align: opts.align });
    } else {
      doc.text(visual, x, ty);
    }
  };

  const drawLines = (
    logicalLines: string[],
    x: number,
    ty: number,
    lineHeight: number,
    align: "left" | "center" | "right",
  ) => {
    for (let i = 0; i < logicalLines.length; i++) {
      const line = logicalLines[i] ?? "";
      renderedText.push(line);
      doc.text(shape(line), x, ty + i * lineHeight, { align });
    }
  };

  const paintPage = (isFirstPage: boolean) => {
    setRgbFill(doc, palette.bg);
    doc.rect(0, 0, pageWidth, pageHeight, "F");
    if (isFirstPage) {
      setRgbFill(doc, palette.accent);
      doc.rect(0, 0, pageWidth, 5, "F");
    }
  };

  paintPage(true);
  let y = 24;

  const ensureSpace = (heightNeeded: number) => {
    if (y + heightNeeded > bottomLimit) {
      doc.addPage();
      paintPage(false);
      y = 28;
    }
  };

  // Totals & metadata
  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  const tbdCount = payload.lineItems.filter((item) => item.unitPriceCents == null).length;
  const quoteRef = computeQuoteReference(quote);
  const issueDateObj = resolveIssueDate(quote);
  const issueDateStr = issueDateObj ? formatPdfDate(issueDateObj, payload.countryCode) : null;
  const validUntilStr = issueDateObj
    ? formatPdfDate(addDaysUtc(issueDateObj, settings.validityDays), payload.countryCode)
    : null;
  const tradeLabel = contractor?.trade ? contractor.trade.toUpperCase() : null;
  const isIsrael = payload.countryCode === "IL";

  // ── Hero Header Card ──────────────────────────────────────────────────────
  const innerPad = 18;
  const heroInnerW = contentWidth - innerPad * 2;
  const metaColW = 152;
  const brandColW = heroInnerW - metaColW - 16;

  // Optional logo dimensions
  const logoMaxW = 74;
  const logoMaxH = 30;
  let hasLogo = false;
  let logoW = 0;
  let logoH = 0;
  if (settings.logoDataUrl) {
    const aspect = estimateLogoAspect(settings.logoDataUrl);
    logoW = Math.min(logoMaxW, logoMaxH * aspect);
    logoH = Math.min(logoMaxH, logoW / aspect);
    if (logoW > 0 && logoH > 0) hasLogo = true;
  }

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(17.5);
  const businessLines = wrapLogical(businessNameRaw, brandColW);
  const contactLines = contactLineRaw
    ? (() => {
        doc.setFont(fontFamily, "normal");
        doc.setFontSize(8.5);
        return wrapLogical(contactLineRaw, brandColW);
      })()
    : [];
  const licenseLines = licenseRaw
    ? (() => {
        doc.setFont(fontFamily, "normal");
        doc.setFontSize(8);
        return wrapLogical(licenseRaw, brandColW);
      })()
    : [];

  let brandHeight = hasLogo ? logoH + 8 : 0;
  brandHeight += businessLines.length * 19;
  if (tradeLabel) brandHeight += 20;
  if (contactLines.length > 0) brandHeight += 4 + contactLines.length * 11.5;
  if (licenseLines.length > 0) brandHeight += 2 + licenseLines.length * 11;

  let metaHeight = 14 + 13; // ESTIMATE + ref
  if (issueDateStr) metaHeight += 12;
  if (validUntilStr) metaHeight += 12;
  metaHeight += 22; // Total amount
  if (tbdCount > 0) metaHeight += 12;

  const topBandH = Math.max(brandHeight, metaHeight) + 20;

  const hasCustomerBlock = Boolean(
    payload.customerName || payload.customerPhone || payload.jobTitle,
  );
  const customerNameLines = payload.customerName
    ? (() => {
        doc.setFont(fontFamily, "bold");
        doc.setFontSize(11);
        return wrapLogical(payload.customerName, heroInnerW);
      })()
    : [];
  const jobTitleLines = payload.jobTitle
    ? (() => {
        doc.setFont(fontFamily, "normal");
        doc.setFontSize(9.5);
        return wrapLogical(payload.jobTitle, heroInnerW);
      })()
    : [];
  const customerPhoneLines = payload.customerPhone
    ? (() => {
        doc.setFont(fontFamily, "normal");
        doc.setFontSize(9);
        return wrapLogical(payload.customerPhone, heroInnerW);
      })()
    : [];

  const customerBandH = hasCustomerBlock
    ? 18 +
      customerNameLines.length * 13.5 +
      customerPhoneLines.length * 12 +
      jobTitleLines.length * 12.5 +
      8
    : 0;
  const heroH = topBandH + customerBandH + 6;

  setRgbFill(doc, palette.surface);
  setRgbDraw(doc, palette.border);
  doc.setLineWidth(0.9);
  doc.roundedRect(margin, y, contentWidth, heroH, 12, 12, "FD");

  const heroBrandX = isRtl ? startX - innerPad : startX + innerPad;
  const heroMetaX = isRtl ? endX + innerPad : endX - innerPad;

  // Brand column (start side)
  let by = y + 18;
  if (hasLogo && settings.logoDataUrl) {
    try {
      const logoFormat = settings.logoDataUrl.startsWith("data:image/jpeg") ? "JPEG" : "PNG";
      const logoX = isRtl ? heroBrandX - logoW : heroBrandX;
      doc.addImage(settings.logoDataUrl, logoFormat, logoX, y + 12, logoW, logoH, undefined, "FAST");
      by = y + 12 + logoH + 14;
    } catch {
      // Ignore invalid logo payload gracefully
    }
  }

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(17.5);
  setRgbText(doc, palette.text);
  drawLines(businessLines, heroBrandX, by, 19, startAlign);
  by += businessLines.length * 19 - 5;

  if (tradeLabel) {
    by += 6;
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(7.5);
    const pillW = doc.getTextWidth(tradeLabel) + 14;
    const pillX = isRtl ? heroBrandX - pillW : heroBrandX;
    setRgbFill(doc, palette.accentSoftBg);
    setRgbDraw(doc, palette.accentSoftBorder);
    doc.setLineWidth(0.6);
    doc.roundedRect(pillX, by, pillW, 15, 7.5, 7.5, "FD");
    setRgbText(doc, palette.accentText);
    drawText(tradeLabel, pillX + pillW / 2, by + 10.5, { align: "center" });
    by += 22;
  } else {
    by += 8;
  }

  if (contactLines.length > 0) {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8.5);
    setRgbText(doc, palette.muted);
    drawLines(contactLines, heroBrandX, by, 11.5, startAlign);
    by += contactLines.length * 11.5;
  }
  if (licenseLines.length > 0) {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8);
    setRgbText(doc, palette.dim);
    drawLines(licenseLines, heroBrandX, by + 1, 11, startAlign);
  }

  // Meta column (end side)
  let my = y + 20;
  doc.setFont(fontFamily, "bold");
  doc.setFontSize(8);
  setRgbText(doc, palette.accentText);
  drawText("ESTIMATE", heroMetaX, my, { align: endAlign });
  my += 12.5;

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(9);
  setRgbText(doc, palette.text);
  drawText(quoteRef, heroMetaX, my, { align: endAlign });
  my += 12;

  doc.setFont(fontFamily, "normal");
  doc.setFontSize(8.2);
  setRgbText(doc, palette.muted);
  if (issueDateStr) {
    drawText(`Issued: ${issueDateStr}`, heroMetaX, my, { align: endAlign });
    my += 11.5;
  }
  if (validUntilStr) {
    drawText(`Valid until: ${validUntilStr}`, heroMetaX, my, { align: endAlign });
    my += 13;
  } else {
    my += 4;
  }

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(15);
  setRgbText(doc, palette.text);
  drawText(formatMoneyCents(totals.totalCents, payload.currencyCode), heroMetaX, my + 4, {
    align: endAlign,
  });
  my += 16;

  if (tbdCount > 0) {
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(7.5);
    setRgbText(doc, palette.accentText);
    drawText(tbdDisclaimer(tbdCount), heroMetaX, my, { align: endAlign });
  }

  // Customer Block
  if (hasCustomerBlock) {
    const divY = y + topBandH;
    setRgbDraw(doc, palette.border);
    doc.setLineWidth(0.75);
    doc.line(margin + innerPad, divY, margin + contentWidth - innerPad, divY);

    let cy = divY + 14;
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(7.5);
    setRgbText(doc, palette.dim);
    drawText("PREPARED FOR", heroBrandX, cy, { align: startAlign });
    cy += 13;

    if (customerNameLines.length > 0) {
      doc.setFont(fontFamily, "bold");
      doc.setFontSize(11);
      setRgbText(doc, palette.text);
      drawLines(customerNameLines, heroBrandX, cy, 13.5, startAlign);
      cy += customerNameLines.length * 13.5;
    }
    if (customerPhoneLines.length > 0) {
      doc.setFont(fontFamily, "normal");
      doc.setFontSize(9);
      setRgbText(doc, palette.muted);
      drawLines(customerPhoneLines, heroBrandX, cy, 12, startAlign);
      cy += customerPhoneLines.length * 12;
    }
    if (jobTitleLines.length > 0) {
      doc.setFont(fontFamily, "normal");
      doc.setFontSize(9.5);
      setRgbText(doc, palette.muted);
      drawLines(jobTitleLines, heroBrandX, cy, 12.5, startAlign);
    }
  }

  y += heroH + 14;

  // ── Group lines: named rooms first, ungrouped lines last ──────────────────
  const namedRooms = new Map<string, typeof payload.lineItems>();
  const ungrouped: typeof payload.lineItems = [];
  for (const item of payload.lineItems) {
    if (item.roomName) {
      const list = namedRooms.get(item.roomName) ?? [];
      list.push(item);
      namedRooms.set(item.roomName, list);
    } else {
      ungrouped.push(item);
    }
  }

  const orderedSections: Array<{ label: string | null; items: typeof payload.lineItems }> = [];
  for (const [roomName, items] of namedRooms.entries()) {
    orderedSections.push({ label: roomName, items });
  }
  if (ungrouped.length > 0) {
    orderedSections.push({
      label: namedRooms.size > 0 ? "Other items" : "Line items",
      items: ungrouped,
    });
  }

  const measureItemCard = (item: (typeof payload.lineItems)[number]) => {
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(10.5);
    const nameLines = wrapLogical(item.name, contentWidth - 130);
    const cardH = Math.max(43, 14 + nameLines.length * 13 + 12 + 8);
    return { nameLines, cardH };
  };

  for (const section of orderedSections) {
    const sectionSubtotal = section.items.reduce(
      (sum, item) =>
        sum + customerLineCents(item, payload),
      0,
    );

    // Prevent orphaned section headers using actual wrapped height of first item
    const headerH = section.label ? 15 : 0;
    const firstItemH = section.items.length > 0 ? measureItemCard(section.items[0]!).cardH : 0;
    ensureSpace(headerH + firstItemH + 8);

    if (section.label) {
      const secStartX = isRtl ? margin + contentWidth - 4 : margin + 4;
      const secEndX = isRtl ? margin + 4 : margin + contentWidth - 4;
      doc.setFont(fontFamily, "bold");
      doc.setFontSize(8.5);
      setRgbText(doc, palette.muted);
      drawText(section.label.toUpperCase(), secStartX, y, { align: startAlign });

      doc.setFont(fontFamily, "bold");
      doc.setFontSize(9.5);
      setRgbText(doc, palette.bodyText);
      drawText(formatMoneyCents(sectionSubtotal, payload.currencyCode), secEndX, y, {
        align: endAlign,
      });
      y += 9;
    }

    for (const item of section.items) {
      const isUnpriced = item.unitPriceCents == null;
      const { nameLines, cardH } = measureItemCard(item);
      ensureSpace(cardH + 6);

      setRgbFill(doc, palette.card);
      setRgbDraw(doc, isUnpriced ? palette.accentSoftBorder : palette.border);
      doc.setLineWidth(0.8);
      doc.roundedRect(margin, y, contentWidth, cardH, 9, 9, "FD");

      if (isUnpriced) {
        setRgbFill(doc, palette.accent);
        const stripX = isRtl ? margin + contentWidth - 4.5 : margin + 1;
        doc.roundedRect(stripX, y + 5, 3.5, cardH - 10, 1.5, 1.5, "F");
      }

      const itemStartX = isRtl ? margin + contentWidth - 15 : margin + 15;
      const itemEndX = isRtl ? margin + 15 : margin + contentWidth - 15;

      // Item title
      doc.setFont(fontFamily, "bold");
      doc.setFontSize(10.5);
      setRgbText(doc, palette.text);
      drawLines(nameLines, itemStartX, y + 18, 13, startAlign);

      // Qty × price subtitle
      const unitLbl = unitShortLabel(item.unit);
      const qtyStr = unitLbl
        ? `${formatQuantity(item.quantity)} ${unitLbl}`
        : formatQuantity(item.quantity);
      const priceText =
        item.unitPriceCents != null
          ? `${qtyStr} × ${formatMoneyCents(item.unitPriceCents, payload.currencyCode)}`
          : `${qtyStr} · price TBD`;
      const subY = y + 18 + (nameLines.length - 1) * 13 + 13;
      doc.setFont(fontFamily, "normal");
      doc.setFontSize(8.8);
      setRgbText(doc, palette.muted);
      drawText(priceText, itemStartX, subY, { align: startAlign });

      // End-aligned amount
      const amountText =
        item.unitPriceCents != null
          ? formatMoneyCents(customerLineCents(item, payload), payload.currencyCode)
          : "TBD";
      doc.setFont(fontFamily, "bold");
      doc.setFontSize(11.5);
      setRgbText(doc, isUnpriced ? palette.accentText : palette.text);
      drawText(amountText, itemEndX, y + cardH / 2 + 4, { align: endAlign });

      y += cardH + 6;
    }

    y += 8;
  }

  // ── Total Summary Card ────────────────────────────────────────────────────
  const hasTax = totals.taxPercent > 0;
  const showOsekStatus = isIsrael && !hasTax && taxStatusRaw.length > 0;
  const hasExtraSummaryNote = tbdCount > 0 || showOsekStatus;
  let summaryH = hasTax ? 94 : 58;
  if (hasExtraSummaryNote) summaryH += 14;
  if (tbdCount > 0 && showOsekStatus) summaryH += 12;

  ensureSpace(summaryH + 12);

  setRgbFill(doc, palette.surface);
  setRgbDraw(doc, palette.borderStrong);
  doc.setLineWidth(1);
  doc.roundedRect(margin, y, contentWidth, summaryH, 12, 12, "FD");

  // Accent bar on start side of summary card
  setRgbFill(doc, palette.accent);
  const sumStripX = isRtl ? margin + contentWidth - 5 : margin + 1;
  doc.roundedRect(sumStripX, y + 8, 4, summaryH - 16, 2, 2, "F");

  const sumStartX = isRtl ? margin + contentWidth - 18 : margin + 18;
  const sumEndX = isRtl ? margin + 18 : margin + contentWidth - 18;

  let sy = y + 20;
  if (hasTax) {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(9.5);
    setRgbText(doc, palette.muted);
    const subtotalLabel = isIsrael ? "Subtotal (before VAT)" : "Subtotal";
    drawText(subtotalLabel, sumStartX, sy, { align: startAlign });
    drawText(formatMoneyCents(totals.subtotalCents, payload.currencyCode), sumEndX, sy, {
      align: endAlign,
    });
    sy += 15;

    const taxLbl = isIsrael
      ? `VAT (${totals.taxPercent}%)`
      : `${taxLabelForCountry(payload.countryCode)} (${totals.taxPercent}%)`;
    drawText(taxLbl, sumStartX, sy, { align: startAlign });
    drawText(formatMoneyCents(totals.taxCents, payload.currencyCode), sumEndX, sy, {
      align: endAlign,
    });
    sy += 10;

    setRgbDraw(doc, palette.border);
    doc.setLineWidth(0.75);
    doc.line(margin + 18, sy, margin + contentWidth - 18, sy);
    sy += 21;
  } else {
    sy = y + 26;
  }

  const totalLabel = isIsrael && hasTax ? "TOTAL (incl. VAT)" : "TOTAL";
  doc.setFont(fontFamily, "bold");
  doc.setFontSize(9);
  setRgbText(doc, palette.muted);
  drawText(totalLabel, sumStartX, sy - 2, { align: startAlign });

  const countParts: string[] = [];
  if (namedRooms.size > 0) {
    countParts.push(`${namedRooms.size} ${namedRooms.size === 1 ? "room" : "rooms"}`);
  }
  countParts.push(
    `${payload.lineItems.length} ${payload.lineItems.length === 1 ? "line" : "lines"}`,
  );
  doc.setFont(fontFamily, "normal");
  doc.setFontSize(8.2);
  setRgbText(doc, palette.dim);
  drawText(countParts.join(" · "), sumStartX, sy + 11, { align: startAlign });

  let noteY = sy + 23;
  if (showOsekStatus) {
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8);
    setRgbText(doc, palette.muted);
    drawText(taxStatusRaw, sumStartX, noteY, { align: startAlign });
    noteY += 12;
  }
  if (tbdCount > 0) {
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(8);
    setRgbText(doc, palette.accentText);
    drawText(tbdDisclaimer(tbdCount), sumStartX, noteY, { align: startAlign });
  }

  doc.setFont(fontFamily, "bold");
  doc.setFontSize(19.5);
  setRgbText(doc, palette.text);
  drawText(formatMoneyCents(totals.totalCents, payload.currencyCode), sumEndX, sy + 8, {
    align: endAlign,
  });

  y += summaryH + 12;

  // ── Paginated Info Card Helper ────────────────────────────────────────────
  const drawInfoCardAt = (
    x: number,
    cardW: number,
    cardY: number,
    cardH: number,
    title: string,
    wrapped: string[],
  ) => {
    setRgbFill(doc, palette.surface);
    setRgbDraw(doc, palette.border);
    doc.setLineWidth(0.8);
    doc.roundedRect(x, cardY, cardW, cardH, 10, 10, "FD");

    const textX = isRtl ? x + cardW - 14 : x + 14;
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(7.8);
    setRgbText(doc, palette.muted);
    drawText(title, textX, cardY + 15, { align: startAlign });

    doc.setFont(fontFamily, "normal");
    doc.setFontSize(9.2);
    setRgbText(doc, palette.bodyText);
    drawLines(wrapped, textX, cardY + 29, 12.5, startAlign);
  };

  const drawPaginatedInfoCard = (title: string, content: string) => {
    const lineHeight = 12.5;
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(9.2);
    const allLines = wrapLogical(content, contentWidth - 28);
    let offset = 0;
    let part = 0;

    while (offset < allLines.length) {
      // Ensure enough room for header + at least 2 lines (or remaining lines)
      const minLines = Math.min(2, allLines.length - offset);
      const minCardH = 26 + minLines * lineHeight + 8;
      if (y + minCardH > bottomLimit) {
        doc.addPage();
        paintPage(false);
        y = 28;
      }

      const availForLines = Math.max(lineHeight, bottomLimit - y - 34);
      const maxFit = Math.max(1, Math.floor(availForLines / lineHeight));
      const chunk = allLines.slice(offset, offset + maxFit);
      const cardH = 26 + chunk.length * lineHeight + 8;
      const chunkTitle = part === 0 ? title : `${title} (CONT.)`;
      drawInfoCardAt(margin, contentWidth, y, cardH, chunkTitle, chunk);
      y += cardH + 10;
      offset += chunk.length;
      part += 1;
    }
  };

  // Side-by-side Scope & Exclusions when both fit on a single page; otherwise paginate each
  if (payload.clientSentence && payload.exclusions) {
    const colGap = 10;
    const colW = (contentWidth - colGap) / 2;
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(9.2);
    const leftLines = wrapLogical(payload.clientSentence, colW - 28);
    const rightLines = wrapLogical(payload.exclusions, colW - 28);
    const maxLines = Math.max(leftLines.length, rightLines.length);
    const rowH = 26 + maxLines * 12.5 + 8;
    const maxSinglePageH = bottomLimit - 28;

    if (rowH <= maxSinglePageH) {
      ensureSpace(rowH + 10);
      const firstX = isRtl ? margin + colW + colGap : margin;
      const secondX = isRtl ? margin : margin + colW + colGap;
      drawInfoCardAt(firstX, colW, y, rowH, "SCOPE & ASSUMPTIONS", leftLines);
      drawInfoCardAt(secondX, colW, y, rowH, "NOT INCLUDED", rightLines);
      y += rowH + 10;
    } else {
      drawPaginatedInfoCard("SCOPE & ASSUMPTIONS", payload.clientSentence);
      drawPaginatedInfoCard("NOT INCLUDED", payload.exclusions);
    }
  } else if (payload.clientSentence) {
    drawPaginatedInfoCard("SCOPE & ASSUMPTIONS", payload.clientSentence);
  } else if (payload.exclusions) {
    drawPaginatedInfoCard("NOT INCLUDED", payload.exclusions);
  }

  // ── Closing Block: Payment Methods & Terms ────────────────────────────────
  if (paymentMethodsRaw) {
    drawPaginatedInfoCard("PAYMENT METHODS", paymentMethodsRaw);
  }
  if (termsNoteRaw) {
    drawPaginatedInfoCard("TERMS & WARRANTY", termsNoteRaw);
  }

  // ── Online Approval Link Card (+ optional pure-JS vector QR code) ─────────
  if (settings.showApprovalLink && approvalUrl && approvalUrl.trim()) {
    const normalizedUrl = /^https?:\/\//i.test(approvalUrl.trim())
      ? approvalUrl.trim()
      : `https://${approvalUrl.trim()}`;
    const qrSize = settings.showQrCode ? 58 : 0;
    const urlAreaW = settings.showQrCode ? contentWidth - 44 - qrSize : contentWidth - 30;
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8.8);
    const urlLines = doc.splitTextToSize(normalizedUrl, urlAreaW) as string[];
    const textCardH = 30 + urlLines.length * 11.5 + 10;
    const linkCardH = Math.max(textCardH, settings.showQrCode ? qrSize + 18 : 0);

    ensureSpace(linkCardH + 10);

    setRgbFill(doc, palette.surface);
    setRgbDraw(doc, palette.border);
    doc.setLineWidth(0.8);
    doc.roundedRect(margin, y, contentWidth, linkCardH, 10, 10, "FD");

    const textX = isRtl ? margin + contentWidth - 15 : margin + 15;
    doc.setFont(fontFamily, "bold");
    doc.setFontSize(7.8);
    setRgbText(doc, palette.muted);
    drawText("APPROVE THIS ESTIMATE ONLINE", textX, y + 17, { align: startAlign });

    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8.8);
    setRgbText(doc, palette.accentText);
    for (let i = 0; i < urlLines.length; i++) {
      const line = urlLines[i] ?? "";
      renderedText.push(line);
      // URLs always render LTR
      doc.text(line, textX, y + 32 + i * 11.5, { align: startAlign });
    }

    if (settings.showQrCode) {
      const qrX = isRtl ? margin + 12 : margin + contentWidth - 12 - qrSize;
      const qrY = y + (linkCardH - qrSize) / 2;
      drawVectorQrCode(doc, normalizedUrl, qrX, qrY, qrSize, palette.qrDark, palette.qrLight);
    }

    doc.link(margin, y, contentWidth, linkCardH, { url: normalizedUrl });
    y += linkCardH + 10;
  }

  // ── Printed Acceptance / Signature Line ───────────────────────────────────
  if (settings.showSignatureBlock) {
    const sigCardH = 54;
    ensureSpace(sigCardH + 8);

    setRgbFill(doc, palette.surface);
    setRgbDraw(doc, palette.border);
    doc.setLineWidth(0.8);
    doc.roundedRect(margin, y, contentWidth, sigCardH, 10, 10, "FD");

    const pad = 15;
    const gap = 16;
    const innerW = contentWidth - pad * 2 - gap * 2;
    const sigW = innerW * 0.4;
    const nameW = innerW * 0.36;
    const dateW = innerW * 0.24;

    const cols = isRtl
      ? [
          { label: "Signature", w: sigW, x: margin + contentWidth - pad - sigW },
          { label: "Printed Name", w: nameW, x: margin + contentWidth - pad - sigW - gap - nameW },
          { label: "Date", w: dateW, x: margin + pad },
        ]
      : [
          { label: "Signature", w: sigW, x: margin + pad },
          { label: "Printed Name", w: nameW, x: margin + pad + sigW + gap },
          { label: "Date", w: dateW, x: margin + pad + sigW + gap + nameW + gap },
        ];

    const lineY = y + 32;
    setRgbDraw(doc, palette.borderStrong);
    doc.setLineWidth(0.75);
    doc.setFont(fontFamily, "normal");
    doc.setFontSize(7.5);
    setRgbText(doc, palette.dim);

    for (const col of cols) {
      doc.line(col.x, lineY, col.x + col.w, lineY);
      const lblX = isRtl ? col.x + col.w : col.x;
      drawText(col.label, lblX, lineY + 11, { align: startAlign });
    }

    y += sigCardH + 8;
  }

  // ── Footer on every page ──────────────────────────────────────────────────
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    setRgbDraw(doc, palette.footerLine);
    doc.setLineWidth(0.6);
    doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);

    doc.setFont(fontFamily, "normal");
    doc.setFontSize(8);
    setRgbText(doc, palette.dim);
    const footerText = buildPdfFooterText(settings, p, totalPages);
    drawText(footerText, pageWidth / 2, pageHeight - 21, { align: "center" });
  }

  return {
    doc,
    format,
    isRtl,
    unicodeFontActive,
    filename: buildPdfFilename(payload),
    shareTitle: payload.jobTitle || "Quote",
    renderedText,
  };
}

/**
 * Generates a customer-facing PDF strictly from toCustomerQuotePayload
 * (never private notes, photos, or price sources).
 */
export async function buildCustomerQuotePdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
  settings?: PdfSettings,
): Promise<Blob> {
  const { doc } = await buildCustomerQuotePdfDoc(quote, contractor, approvalUrl, settings);
  return doc.output("blob");
}

export async function shareOrDownloadPdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
  settings?: PdfSettings,
  beforeHandoff?: () => Promise<void>,
): Promise<"shared" | "downloaded"> {
  const { doc, filename, shareTitle } = await buildCustomerQuotePdfDoc(
    quote,
    contractor,
    approvalUrl,
    settings,
  );
  const blob = doc.output("blob");
  const file = new File([blob], filename, { type: "application/pdf" });

  if (beforeHandoff) await beforeHandoff();
  if (
    typeof navigator !== "undefined" &&
    "canShare" in navigator &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({ files: [file] })
  ) {
    await navigator.share({
      title: shareTitle,
      text: buildQuoteShareMessage(quote, contractor, approvalUrl),
      files: [file],
    });
    return "shared";
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "downloaded";
}
