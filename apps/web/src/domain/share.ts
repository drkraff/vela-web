import type { ContractorProfile, Quote } from "../types/models";
import {
  computeTaxTotals,
  formatMoneyCents,
  formatQuantity,
  taxLabelForCountry,
  unitShortLabel,
} from "./money";
import { toCustomerQuotePayload } from "./quote-logic";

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

export function buildQuoteShareMessage(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): string {
  const payload = toCustomerQuotePayload(quote, contractor);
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
  const payload = toCustomerQuotePayload(quote, contractor);
  const firstName = payload.customerName?.trim().split(/\s+/)[0] || null;
  const greeting = firstName ? `Hi ${firstName}, ` : "Hi, ";
  const job = payload.jobTitle ? ` for ${payload.jobTitle}` : "";
  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  const totalStr = formatMoneyCents(totals.totalCents, payload.currencyCode);
  const linkPart = approvalUrl ? `\nYou can review & approve it here: ${approvalUrl}` : "";
  return `${greeting}just checking in on the quote${job} (${totalStr}). Let me know if you have any questions!${linkPart}`;
}

function pdfSafeText(text: string): string {
  // Built-in jsPDF Helvetica uses WinAnsi encoding; replace symbols outside WinAnsi safely.
  return text.replace(/₪/g, "ILS ").replace(/→/g, ">");
}

/**
 * Generates a Vela dark-mode customer-facing PDF strictly from
 * toCustomerQuotePayload (never private notes, photos, or price sources).
 */
export async function buildCustomerQuotePdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const payload = toCustomerQuotePayload(quote, contractor);
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 36;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 54;

  const paintPage = (isFirstPage: boolean) => {
    doc.setFillColor(15, 15, 15); // #0F0F0F vela-bg
    doc.rect(0, 0, pageWidth, pageHeight, "F");
    if (isFirstPage) {
      doc.setFillColor(255, 107, 44); // #FF6B2C vela-accent top strip
      doc.rect(0, 0, pageWidth, 4, "F");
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

  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  const businessName = pdfSafeText(contractor?.displayName?.trim() || "Vela Estimate");
  const tradeLabel = contractor?.trade ? contractor.trade.toUpperCase() : null;
  const issueDate = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const hasCustomerBlock = Boolean(payload.customerName || payload.jobTitle);

  // ── Hero Header Card ──────────────────────────────────────────────────────
  const topBandH = tradeLabel ? 58 : 44;
  const customerLines: string[] = [];
  if (payload.customerName) customerLines.push(pdfSafeText(payload.customerName));
  if (payload.jobTitle) customerLines.push(pdfSafeText(payload.jobTitle));
  const customerBandH = hasCustomerBlock ? 22 + customerLines.length * 14 : 0;
  const heroH = topBandH + customerBandH + 12;

  doc.setFillColor(24, 24, 24); // #181818 vela-surface
  doc.setDrawColor(46, 46, 46); // #2E2E2E vela-border
  doc.setLineWidth(0.9);
  doc.roundedRect(margin, y, contentWidth, heroH, 14, 14, "FD");

  // Left: Business name + trade pill
  doc.setFont("helvetica", "bold");
  doc.setFontSize(19);
  doc.setTextColor(255, 255, 255);
  doc.text(businessName, margin + 18, y + 28);

  if (tradeLabel) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    const pillW = doc.getTextWidth(tradeLabel) + 14;
    doc.setFillColor(46, 26, 17); // subtle warm orange pill fill
    doc.setDrawColor(110, 52, 26);
    doc.setLineWidth(0.6);
    doc.roundedRect(margin + 18, y + 36, pillW, 16, 8, 8, "FD");
    doc.setTextColor(255, 125, 69); // #FF7D45
    doc.text(tradeLabel, margin + 25, y + 47);
  }

  // Right: ESTIMATE label + date + total preview
  const rightX = margin + contentWidth - 18;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(255, 107, 44);
  doc.text("ESTIMATE", rightX, y + 20, { align: "right" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(168, 168, 168);
  doc.text(issueDate, rightX, y + 34, { align: "right" });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14.5);
  doc.setTextColor(255, 255, 255);
  doc.text(pdfSafeText(formatMoneyCents(totals.totalCents, payload.currencyCode)), rightX, y + 51, {
    align: "right",
  });

  if (hasCustomerBlock) {
    const divY = y + topBandH + 2;
    doc.setDrawColor(46, 46, 46);
    doc.setLineWidth(0.75);
    doc.line(margin + 18, divY, rightX, divY);

    let cy = divY + 15;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(122, 122, 122);
    doc.text("PREPARED FOR", margin + 18, cy);
    cy += 13;

    if (payload.customerName) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(255, 255, 255);
      doc.text(pdfSafeText(payload.customerName), margin + 18, cy);
      cy += 14;
    }
    if (payload.jobTitle) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(168, 168, 168);
      doc.text(pdfSafeText(payload.jobTitle), margin + 18, cy);
    }
  }

  y += heroH + 15;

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

  for (const section of orderedSections) {
    const sectionSubtotal = section.items.reduce(
      (sum, item) =>
        sum + (item.unitPriceCents != null ? Math.round(item.quantity * item.unitPriceCents) : 0),
      0,
    );

    // Prevent orphaned section header at page bottom
    ensureSpace(68);

    if (section.label) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(168, 168, 168); // #A8A8A8 vela-muted
      doc.text(pdfSafeText(section.label.toUpperCase()), margin + 4, y);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(210, 210, 210);
      doc.text(
        pdfSafeText(formatMoneyCents(sectionSubtotal, payload.currencyCode)),
        margin + contentWidth - 4,
        y,
        { align: "right" },
      );
      y += 9;
    }

    for (const item of section.items) {
      const isUnpriced = item.unitPriceCents == null;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      const nameLines = doc.splitTextToSize(pdfSafeText(item.name), contentWidth - 130) as string[];
      const cardH = Math.max(43, 14 + nameLines.length * 13 + 12 + 8);

      ensureSpace(cardH + 6);

      // Card container matching app's rounded-card (#1E1E1E + #2E2E2E border)
      doc.setFillColor(30, 30, 30); // #1E1E1E vela-card
      if (isUnpriced) {
        doc.setDrawColor(190, 86, 40);
      } else {
        doc.setDrawColor(46, 46, 46); // #2E2E2E vela-border
      }
      doc.setLineWidth(0.8);
      doc.roundedRect(margin, y, contentWidth, cardH, 10, 10, "FD");

      if (isUnpriced) {
        doc.setFillColor(255, 107, 44);
        doc.roundedRect(margin + 1, y + 5, 3.5, cardH - 10, 1.5, 1.5, "F");
      }

      // Item title
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(255, 255, 255);
      doc.text(nameLines, margin + 15, y + 18);

      // Qty × price subtitle
      const unitLbl = unitShortLabel(item.unit);
      const qtyStr = unitLbl
        ? `${formatQuantity(item.quantity)} ${unitLbl}`
        : formatQuantity(item.quantity);
      const priceText = pdfSafeText(
        item.unitPriceCents != null
          ? `${qtyStr} × ${formatMoneyCents(item.unitPriceCents, payload.currencyCode)}`
          : `${qtyStr} · price TBD`,
      );
      const subY = y + 18 + (nameLines.length - 1) * 13 + 13;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(168, 168, 168);
      doc.text(priceText, margin + 15, subY);

      // Right-aligned amount
      const amountText = pdfSafeText(
        item.unitPriceCents != null
          ? formatMoneyCents(Math.round(item.quantity * item.unitPriceCents), payload.currencyCode)
          : "TBD",
      );
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      if (isUnpriced) {
        doc.setTextColor(255, 125, 69);
      } else {
        doc.setTextColor(255, 255, 255);
      }
      doc.text(amountText, margin + contentWidth - 15, y + cardH / 2 + 4, { align: "right" });

      y += cardH + 6;
    }

    y += 8;
  }

  // ── Total Summary Card ────────────────────────────────────────────────────
  const hasTax = totals.taxPercent > 0;
  const summaryH = hasTax ? 94 : 56;
  ensureSpace(summaryH + 12);

  doc.setFillColor(24, 24, 24); // #181818
  doc.setDrawColor(63, 63, 63); // #3F3F3F vela-borderStrong
  doc.setLineWidth(1);
  doc.roundedRect(margin, y, contentWidth, summaryH, 13, 13, "FD");

  // Left orange accent bar on summary card
  doc.setFillColor(255, 107, 44);
  doc.roundedRect(margin + 1, y + 8, 4, summaryH - 16, 2, 2, "F");

  let sy = y + 20;
  if (hasTax) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(168, 168, 168);
    doc.text("Subtotal", margin + 18, sy);
    doc.text(
      pdfSafeText(formatMoneyCents(totals.subtotalCents, payload.currencyCode)),
      rightX,
      sy,
      { align: "right" },
    );
    sy += 15;

    doc.text(`${taxLabelForCountry(payload.countryCode)} (${totals.taxPercent}%)`, margin + 18, sy);
    doc.text(pdfSafeText(formatMoneyCents(totals.taxCents, payload.currencyCode)), rightX, sy, {
      align: "right",
    });
    sy += 10;

    doc.setDrawColor(46, 46, 46);
    doc.setLineWidth(0.75);
    doc.line(margin + 18, sy, rightX, sy);
    sy += 21;
  } else {
    sy = y + 26;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(168, 168, 168);
  doc.text("TOTAL", margin + 18, sy - 2);

  const countParts: string[] = [];
  if (namedRooms.size > 0) {
    countParts.push(`${namedRooms.size} ${namedRooms.size === 1 ? "room" : "rooms"}`);
  }
  countParts.push(
    `${payload.lineItems.length} ${payload.lineItems.length === 1 ? "line" : "lines"}`,
  );
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(122, 122, 122);
  doc.text(countParts.join(" · "), margin + 18, sy + 12);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(255, 255, 255);
  doc.text(pdfSafeText(formatMoneyCents(totals.totalCents, payload.currencyCode)), rightX, sy + 8, {
    align: "right",
  });

  y += summaryH + 12;

  // ── Scope & Exclusions cards (side-by-side when both exist for compact 1-page layout) ──
  const drawInfoCardAt = (
    x: number,
    cardW: number,
    cardY: number,
    cardH: number,
    title: string,
    wrapped: string[],
  ) => {
    doc.setFillColor(24, 24, 24);
    doc.setDrawColor(46, 46, 46);
    doc.setLineWidth(0.8);
    doc.roundedRect(x, cardY, cardW, cardH, 11, 11, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(168, 168, 168);
    doc.text(title, x + 15, cardY + 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(228, 228, 228);
    doc.text(wrapped, x + 15, cardY + 30);
  };

  if (payload.clientSentence && payload.exclusions) {
    const colGap = 10;
    const colW = (contentWidth - colGap) / 2;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    const leftLines = doc.splitTextToSize(pdfSafeText(payload.clientSentence), colW - 30) as string[];
    const rightLines = doc.splitTextToSize(pdfSafeText(payload.exclusions), colW - 30) as string[];
    const maxLines = Math.max(leftLines.length, rightLines.length);
    const rowH = 26 + maxLines * 13 + 8;
    ensureSpace(rowH + 10);
    drawInfoCardAt(margin, colW, y, rowH, "SCOPE & ASSUMPTIONS", leftLines);
    drawInfoCardAt(margin + colW + colGap, colW, y, rowH, "NOT INCLUDED", rightLines);
    y += rowH + 10;
  } else if (payload.clientSentence) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    const wrapped = doc.splitTextToSize(pdfSafeText(payload.clientSentence), contentWidth - 30) as string[];
    const cardH = 26 + wrapped.length * 13 + 8;
    ensureSpace(cardH + 10);
    drawInfoCardAt(margin, contentWidth, y, cardH, "SCOPE & ASSUMPTIONS", wrapped);
    y += cardH + 10;
  } else if (payload.exclusions) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    const wrapped = doc.splitTextToSize(pdfSafeText(payload.exclusions), contentWidth - 30) as string[];
    const cardH = 26 + wrapped.length * 13 + 8;
    ensureSpace(cardH + 10);
    drawInfoCardAt(margin, contentWidth, y, cardH, "NOT INCLUDED", wrapped);
    y += cardH + 10;
  }

  // ── Subtle Online Approval Link Card (Option A — clean document style) ────
  if (approvalUrl) {
    const normalizedUrl = /^https?:\/\//i.test(approvalUrl.trim())
      ? approvalUrl.trim()
      : `https://${approvalUrl.trim()}`;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const urlLines = doc.splitTextToSize(normalizedUrl, contentWidth - 32) as string[];
    const linkCardH = 34 + urlLines.length * 12 + 8;
    ensureSpace(linkCardH + 8);

    doc.setFillColor(24, 24, 24);
    doc.setDrawColor(46, 46, 46);
    doc.setLineWidth(0.8);
    doc.roundedRect(margin, y, contentWidth, linkCardH, 11, 11, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(168, 168, 168);
    doc.text("APPROVE THIS ESTIMATE ONLINE", margin + 15, y + 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(255, 125, 69); // #FF7D45 clickable link tint
    doc.text(urlLines, margin + 15, y + 31);
    doc.link(margin, y, contentWidth, linkCardH, { url: normalizedUrl });
  }

  // ── Subtle Footer on every page ───────────────────────────────────────────
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(38, 38, 38);
    doc.setLineWidth(0.6);
    doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(122, 122, 122);
    const footerText =
      totalPages > 1
        ? `Estimate valid 72 hours · Prepared with Vela · Page ${p} of ${totalPages}`
        : "Estimate valid 72 hours · Prepared with Vela";
    doc.text(footerText, pageWidth / 2, pageHeight - 21, { align: "center" });
  }

  return doc.output("blob");
}

export async function shareOrDownloadPdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): Promise<"shared" | "downloaded"> {
  const blob = await buildCustomerQuotePdf(quote, contractor, approvalUrl);
  const safeName = (quote.customerName || quote.jobTitle || "vela-quote")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const filename = `${safeName || "vela-quote"}.pdf`;
  const file = new File([blob], filename, { type: "application/pdf" });

  if (
    typeof navigator !== "undefined" &&
    "canShare" in navigator &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({ files: [file] })
  ) {
    await navigator.share({
      title: quote.jobTitle || "Quote",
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
