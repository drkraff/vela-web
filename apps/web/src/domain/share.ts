import { jsPDF } from "jspdf";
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

/**
 * Generates a clean customer-facing PDF strictly from toCustomerQuotePayload
 * (never private notes, photos, or price sources).
 */
export function buildCustomerQuotePdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): Blob {
  const payload = toCustomerQuotePayload(quote, contractor);
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 48;
  const pageWidth = doc.internal.pageSize.getWidth();
  const maxWidth = pageWidth - margin * 2;
  let y = 56;

  // Header
  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(20, 20, 20);
  doc.text(contractor?.displayName?.trim() || "Vela Estimate", margin, y);

  if (contractor?.trade) {
    y += 18;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(100, 100, 100);
    doc.text(contractor.trade.charAt(0).toUpperCase() + contractor.trade.slice(1), margin, y);
  }

  y += 28;
  doc.setDrawColor(230, 230, 230);
  doc.line(margin, y, pageWidth - margin, y);
  y += 22;

  // Customer / Job info
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(20, 20, 20);
  if (payload.customerName) {
    doc.text(`Prepared for: ${payload.customerName}`, margin, y);
    y += 18;
  }
  if (payload.jobTitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(80, 80, 80);
    doc.text(payload.jobTitle, margin, y);
    y += 18;
  }

  const issueDate = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(120, 120, 120);
  doc.text(`Date: ${issueDate}`, margin, y);
  y += 26;

  // Group lines by roomName
  const grouped = new Map<string, typeof payload.lineItems>();
  for (const item of payload.lineItems) {
    const key = item.roomName || "";
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  for (const [roomName, items] of grouped.entries()) {
    if (y > 680) {
      doc.addPage();
      y = 56;
    }
    if (roomName) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(120, 120, 120);
      doc.text(roomName.toUpperCase(), margin, y);
      y += 16;
    }

    for (const item of items) {
      if (y > 700) {
        doc.addPage();
        y = 56;
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(25, 25, 25);
      doc.text(item.name, margin, y);

      const unitLbl = unitShortLabel(item.unit);
      const qtyStr = unitLbl
        ? `${formatQuantity(item.quantity)} ${unitLbl}`
        : formatQuantity(item.quantity);
      const priceText =
        item.unitPriceCents != null
          ? `${qtyStr} × ${formatMoneyCents(item.unitPriceCents, payload.currencyCode)}`
          : `${qtyStr} · TBD`;
      const amountText =
        item.unitPriceCents != null
          ? formatMoneyCents(Math.round(item.quantity * item.unitPriceCents), payload.currencyCode)
          : "TBD";

      doc.setFont("helvetica", "bold");
      doc.text(amountText, pageWidth - margin, y, { align: "right" });

      y += 14;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(110, 110, 110);
      doc.text(priceText, margin, y);
      y += 18;
    }
    y += 6;
  }

  // Totals block
  y += 6;
  doc.setDrawColor(210, 210, 210);
  doc.line(margin, y, pageWidth - margin, y);
  y += 20;

  const totals = computeTaxTotals(payload.totalCents, payload.vatPercent);
  if (totals.taxPercent > 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.setTextColor(90, 90, 90);
    doc.text("Subtotal", margin, y);
    doc.text(formatMoneyCents(totals.subtotalCents, payload.currencyCode), pageWidth - margin, y, {
      align: "right",
    });
    y += 18;
    doc.text(`${taxLabelForCountry(payload.countryCode)} (${totals.taxPercent}%)`, margin, y);
    doc.text(formatMoneyCents(totals.taxCents, payload.currencyCode), pageWidth - margin, y, {
      align: "right",
    });
    y += 22;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(20, 20, 20);
  doc.text("Total", margin, y);
  doc.text(formatMoneyCents(totals.totalCents, payload.currencyCode), pageWidth - margin, y, {
    align: "right",
  });
  y += 28;

  // Assumptions (clientSentence)
  if (payload.clientSentence) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("ASSUMPTIONS", margin, y);
    y += 14;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    const wrapped = doc.splitTextToSize(payload.clientSentence, maxWidth);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 14 + 14;
  }

  // Exclusions
  if (payload.exclusions) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(80, 80, 80);
    doc.text("NOT INCLUDED", margin, y);
    y += 14;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    const wrapped = doc.splitTextToSize(payload.exclusions, maxWidth);
    doc.text(wrapped, margin, y);
    y += wrapped.length * 14 + 14;
  }

  // Accept this quote link
  if (approvalUrl) {
    y += 8;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(255, 107, 44);
    doc.textWithLink("Accept this quote online", margin, y, { url: approvalUrl });
    y += 14;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(100, 100, 100);
    doc.text(approvalUrl, margin, y);
  }

  return doc.output("blob");
}

export async function shareOrDownloadPdf(
  quote: Quote,
  contractor: ContractorProfile | null,
  approvalUrl: string | null,
): Promise<"shared" | "downloaded"> {
  const blob = buildCustomerQuotePdf(quote, contractor, approvalUrl);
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
