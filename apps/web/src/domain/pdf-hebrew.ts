import type { jsPDF } from "jspdf";
import bidiFactory from "bidi-js";

const bidi = bidiFactory();

export const HEBREW_RE = /[\u0590-\u05FF]/;
export const SHEKEL_RE = /₪/;
export const HEEBO_FONT_NAME = "Heebo";

export function containsHebrew(text: string | null | undefined): boolean {
  return typeof text === "string" && HEBREW_RE.test(text);
}

export function containsShekel(text: string | null | undefined): boolean {
  return typeof text === "string" && SHEKEL_RE.test(text);
}

/**
 * Returns true if any customer-facing text contains Hebrew script characters.
 */
export function hasHebrewContent(parts: Array<string | null | undefined>): boolean {
  return parts.some((p) => containsHebrew(p));
}

/**
 * Determines whether the PDF needs the lazy-loaded Heebo Unicode font
 * (for Hebrew script and/or the real ₪ shekel glyph).
 */
export function needsUnicodePdfFont(
  parts: Array<string | null | undefined>,
  currencyCode?: string | null,
): boolean {
  if (currencyCode === "ILS") return true;
  return parts.some((p) => containsHebrew(p) || containsShekel(p));
}

/**
 * Lazily imports the embedded Heebo Regular + Bold TTF base64 strings
 * (separate code-split chunk, zero runtime network requests, PWA-precached)
 * and registers them with jsPDF's VFS.
 */
export async function registerHebrewFonts(doc: jsPDF): Promise<string> {
  const { HEEBO_REGULAR_BASE64, HEEBO_BOLD_BASE64 } = await import(
    "../assets/fonts/heebo-fonts"
  );
  doc.addFileToVFS("Heebo-Regular.ttf", HEEBO_REGULAR_BASE64);
  doc.addFont("Heebo-Regular.ttf", HEEBO_FONT_NAME, "normal");
  doc.addFileToVFS("Heebo-Bold.ttf", HEEBO_BOLD_BASE64);
  doc.addFont("Heebo-Bold.ttf", HEEBO_FONT_NAME, "bold");
  return HEEBO_FONT_NAME;
}

/**
 * Reorders a single already-wrapped line from logical Unicode order into visual
 * left-to-right order for jsPDF rendering using the Unicode Bidirectional Algorithm.
 *
 * Lines without Hebrew characters are returned unchanged to preserve exact LTR
 * rendering of numbers, URLs, and English labels.
 */
export function reorderBidiLine(
  line: string,
  baseDirection: "ltr" | "rtl" | "auto" = "rtl",
): string {
  if (!line || !HEBREW_RE.test(line)) return line;
  const levels = bidi.getEmbeddingLevels(line, baseDirection);
  return bidi.getReorderedString(line, levels);
}

/**
 * Reorders an array of already-wrapped lines for jsPDF rendering.
 */
export function reorderBidiLines(
  lines: string[],
  baseDirection: "ltr" | "rtl" | "auto" = "rtl",
): string[] {
  return lines.map((line) => reorderBidiLine(line, baseDirection));
}
