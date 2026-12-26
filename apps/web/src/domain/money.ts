import type { CountryCode, CurrencyCode, UnitSystem } from "../types/models";

export const POSTGRES_INTEGER_MAX = 2147483647;

export function currencySymbol(currency: CurrencyCode): string {
  return currency === "ILS" ? "₪" : "$";
}

export function formatMoneyCents(
  cents: number | null | undefined,
  currency: CurrencyCode = "USD",
): string {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const formattedWhole = whole.toLocaleString("en-US");
  return `${sign}${currencySymbol(currency)}${formattedWhole}.${String(frac).padStart(2, "0")}`;
}

export function formatMoneyShort(
  cents: number | null | undefined,
  currency: CurrencyCode = "USD",
): string {
  return formatMoneyCents(cents, currency);
}

/** Parse a contractor-typed price string (e.g. "185", "185.50", "$240.00") into integer cents. */
export function parseMoneyInputToCents(raw: string): number | null {
  const cleaned = raw.replace(/[^0-9.]/g, "").trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const cents = Math.round(parsed * 100);
  if (cents > POSTGRES_INTEGER_MAX) return null;
  return cents;
}

export function centsToInputString(cents: number | null | undefined): string {
  if (cents == null || cents <= 0) return "";
  return (cents / 100).toFixed(2);
}

/** Half-up integer cents: Math.floor((cost * (100 + markup) + 50) / 100). */
export function computeMaterialSellCents(
  costCents: number | null,
  markupPercent: number | null,
): number | null {
  if (costCents == null || costCents <= 0 || markupPercent == null || markupPercent < 0) {
    return null;
  }
  const sell = Math.floor((costCents * (100 + markupPercent) + 50) / 100);
  if (!Number.isSafeInteger(sell) || sell < 0 || sell > POSTGRES_INTEGER_MAX) {
    return null;
  }
  return sell;
}

export function formatQuantity(qty: number): string {
  const rounded = Math.round(qty * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function unitShortLabel(unit: string | null | undefined): string {
  if (!unit) return "";
  const map: Record<string, string> = {
    each: "",
    unit: "",
    item: "",
    hour: "hr",
    hours: "hr",
    hr: "hr",
    foot: "ft",
    feet: "ft",
    ft: "ft",
    meter: "m",
    meters: "m",
    m: "m",
    sqft: "sq ft",
    "sq ft": "sq ft",
    sqm: "m²",
    "m²": "m²",
    job: "job",
    flat: "flat",
  };
  const key = unit.trim().toLowerCase();
  return key in map ? map[key]! : unit;
}

export function unitsForSystem(system: UnitSystem): Array<{ value: string; label: string }> {
  if (system === "metric") {
    return [
      { value: "each", label: "Each" },
      { value: "hour", label: "Hour (hr)" },
      { value: "meter", label: "Meter (m)" },
      { value: "sqm", label: "Sq meter (m²)" },
      { value: "job", label: "Flat / Job" },
    ];
  }
  return [
    { value: "each", label: "Each" },
    { value: "hour", label: "Hour (hr)" },
    { value: "foot", label: "Foot (ft)" },
    { value: "sqft", label: "Sq ft" },
    { value: "job", label: "Flat / Job" },
  ];
}

export function taxLabelForCountry(country: CountryCode | null): string {
  return country === "IL" ? "VAT" : "Sales tax";
}

export function parseTaxRate(text: string): number | null {
  const raw = text.trim();
  if (!/^(?:\d{1,3}(?:\.\d{1,3})?|\.\d{1,3})$/.test(raw)) return null;
  const rate = Number(raw);
  return rate <= 100 ? rate : null;
}

export function computeTaxTotals(subtotalCents: number, taxPercent: number | null) {
  const pct = taxPercent != null && taxPercent > 0 ? taxPercent : 0;
  const milli = Math.round(pct * 1000);
  const taxCents = Math.floor((subtotalCents * milli + 50000) / 100000);
  return {
    subtotalCents,
    taxPercent: pct,
    taxCents,
    totalCents: subtotalCents + taxCents,
  };
}
