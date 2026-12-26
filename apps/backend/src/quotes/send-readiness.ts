import { isStorableNonNegativeCents } from "./integer-money.js";
import { lineContributesToTotal } from "./option-groups.js";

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
