import { isStorableNonNegativeCents } from "./integer-money.js";
import { lineAmountCents, lineContributesToTotal } from "./option-groups.js";
import type { CustomerQuotePayload } from "./customer-payload.js";
import { quoteVatTotals } from "../money/vat.js";

export function validSnapshotTotals(payload: CustomerQuotePayload): boolean {
  return payload.totalCents === payload.lineItems.reduce((sum, line) => sum + lineAmountCents(line), 0)
    && quoteVatTotals(payload.totalCents, payload.vatPercent ?? 0) !== null;
}

export const SEND_EMPTY_QUOTE_ERROR = "Add at least one item before sending";

export function quoteSendError(
  lines: readonly { unitPriceCents: number | null; optionRole?: string | null }[],
): string | null {
  let hasVisibleLine = false;
  for (const line of lines) {
    if (!lineContributesToTotal(line)) continue;
    hasVisibleLine = true;
    if (!isStorableNonNegativeCents(line.unitPriceCents) || line.unitPriceCents === 0) {
      return "Enter a positive price for every item shown to the customer before sending";
    }
  }
  return hasVisibleLine ? null : SEND_EMPTY_QUOTE_ERROR;
}
