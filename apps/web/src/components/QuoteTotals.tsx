import { computeTaxTotals, formatMoneyCents, taxLabelForCountry } from "../domain/money";
import type { ContractorProfile } from "../types/models";

export function QuoteTotals({ subtotal, contractor }: {
  subtotal: number;
  contractor: ContractorProfile | null;
}) {
  const totals = computeTaxTotals(subtotal, contractor?.vatPercent ?? 0);
  const money = (cents: number) => formatMoneyCents(cents, contractor?.currencyCode);
  return (
    <dl className="space-y-1 text-sm text-vela-muted tabular-nums">
      <div className="flex justify-between gap-2">
        <dt>Subtotal</dt><dd>{money(subtotal)}</dd>
      </div>
      <div className="flex justify-between gap-2">
        <dt>{taxLabelForCountry(contractor?.countryCode ?? null)} ({totals.taxPercent}%)</dt>
        <dd>{money(totals.taxCents)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-2 border-t border-vela-border pt-1 font-bold text-white">
        <dt className="text-base">Total</dt>
        <dd className="text-[22px] leading-tight">{money(totals.totalCents)}</dd>
      </div>
    </dl>
  );
}
