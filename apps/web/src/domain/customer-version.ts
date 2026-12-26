import type { CustomerQuotePayload } from "../types/models";

export function customerVersion(payload: CustomerQuotePayload) {
  return JSON.stringify([
    payload.customerName, payload.customerPhone, payload.jobTitle, payload.clientSentence,
    payload.exclusions, payload.currencyCode, payload.countryCode, payload.vatPercent, payload.totalCents, payload.rounding,
    payload.lineItems.map(line => [line.name, line.quantity, line.unit, line.unitPriceCents, line.roomName]),
  ]);
}

export function sameCustomerQuote(a?: CustomerQuotePayload | null, b?: CustomerQuotePayload | null) {
  return Boolean(a && b && Array.isArray(a.lineItems) && Array.isArray(b.lineItems) &&
    customerVersion(a) === customerVersion(b));
}
