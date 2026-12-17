import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronRight } from "lucide-react";
import { useVelaStore } from "../store/use-vela-store";
import type { CountryCode, TradeType } from "../types/models";
import { parseMoneyInputToCents } from "../domain/money";

const TRADES: Array<{ id: TradeType; label: string }> = [
  { id: "plumbing", label: "Plumbing" },
  { id: "electrical", label: "Electrical" },
  { id: "hvac", label: "HVAC" },
];

export function OnboardingScreen() {
  const contractor = useVelaStore((s) => s.contractor);
  const saveContractorProfile = useVelaStore((s) => s.saveContractorProfile);
  const seedCatalog = useVelaStore((s) => s.seedCatalog);
  const importOldQuotesText = useVelaStore((s) => s.importOldQuotesText);
  const navigate = useNavigate();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [country, setCountry] = useState<CountryCode>(contractor?.countryCode ?? "US");
  const [trade, setTrade] = useState<TradeType>((contractor?.trade as TradeType) || "plumbing");
  const [hourlyInput, setHourlyInput] = useState(
    contractor?.hourlyRateCents ? String(contractor.hourlyRateCents / 100) : "95",
  );
  const [markupInput, setMarkupInput] = useState(
    contractor?.markupPercent != null ? String(contractor.markupPercent) : "",
  );
  const [wantSeed, setWantSeed] = useState(true);
  const [pasteText, setPasteText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isIL = country === "IL";
  const currencySymbol = isIL ? "₪" : "$";

  async function finishSetup(skipImport = false) {
    setError(null);
    const hourlyCents = parseMoneyInputToCents(hourlyInput) ?? 0;
    const markup =
      markupInput.trim() === "" ? null : Math.max(0, Math.min(500, Math.round(Number(markupInput))));
    setSaving(true);
    try {
      await saveContractorProfile({
        trade,
        hourlyRateCents: hourlyCents,
        markupPercent: Number.isFinite(markup) ? markup : null,
        countryCode: country,
        currencyCode: isIL ? "ILS" : "USD",
        unitSystem: isIL ? "metric" : "imperial",
        vatPercent: isIL ? 18 : 0,
      });
      if (wantSeed) {
        await seedCatalog(trade).catch(() => {});
      }
      if (!skipImport && pasteText.trim()) {
        await importOldQuotesText(pasteText).catch(() => {});
      }
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save setup.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col justify-between bg-vela-bg px-5 pb-8 safe-top safe-bottom">
      <div className="pt-6">
        <div className="mb-6 flex items-center gap-2">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                n <= step ? "bg-vela-accent" : "bg-vela-elevated"
              }`}
            />
          ))}
        </div>

        {step === 1 && (
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-white">Quick setup</h1>
              <p className="mt-1 text-sm text-vela-muted">
                Sets your currency, units, and starter pricing rules. You can change these anytime.
              </p>
            </div>

            <div>
              <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                Country & currency
              </p>
              <div className="grid grid-cols-2 gap-3">
                {[
                  { code: "US" as const, title: "United States", sub: "USD ($) · ft · Sales tax" },
                  { code: "IL" as const, title: "Israel", sub: "ILS (₪) · m · VAT 18%" },
                ].map((opt) => (
                  <button
                    key={opt.code}
                    type="button"
                    onClick={() => setCountry(opt.code)}
                    className={`rounded-card border p-4 text-left transition-colors ${
                      country === opt.code
                        ? "border-vela-accent bg-vela-accentSoft"
                        : "border-vela-border bg-vela-card"
                    }`}
                  >
                    <div className="font-semibold text-white">{opt.title}</div>
                    <div className="mt-1 text-xs text-vela-muted">{opt.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                Your trade
              </p>
              <div className="space-y-2.5">
                {TRADES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTrade(t.id)}
                    className={`flex min-h-[54px] w-full items-center justify-between rounded-card border px-4 transition-colors ${
                      trade === t.id
                        ? "border-vela-accent bg-vela-accentSoft text-white"
                        : "border-vela-border bg-vela-card text-vela-muted"
                    }`}
                  >
                    <span className="text-base font-medium text-white">{t.label}</span>
                    {trade === t.id && <Check className="h-5 w-5 text-vela-accent" />}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <div>
              <h1 className="text-2xl font-bold text-white">Your labor & markup</h1>
              <p className="mt-1 text-sm text-vela-muted">
                Vela never invents prices — it uses your hourly rate and markup when you mention hours or material costs.
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                Hourly labor rate ({currencySymbol}/hr)
              </label>
              <input
                type="number"
                inputMode="decimal"
                value={hourlyInput}
                onChange={(e) => setHourlyInput(e.target.value)}
                placeholder="95"
                className="w-full rounded-2xl border border-vela-border bg-vela-card px-4 py-3.5 text-lg font-semibold text-white tabular-nums focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                Material markup % (optional)
              </label>
              <input
                type="number"
                inputMode="numeric"
                value={markupInput}
                onChange={(e) => setMarkupInput(e.target.value)}
                placeholder="e.g. 25"
                className="w-full rounded-2xl border border-vela-border bg-vela-card px-4 py-3.5 text-lg font-semibold text-white tabular-nums focus:border-vela-accent focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => setWantSeed(!wantSeed)}
              className="flex w-full items-center justify-between rounded-card border border-vela-border bg-vela-card p-4 text-left"
            >
              <div>
                <div className="text-sm font-semibold text-white">
                  Pre-load starter {trade} catalog
                </div>
                <div className="mt-0.5 text-xs text-vela-muted">
                  Optional common items you can edit or archive anytime
                </div>
              </div>
              <div
                className={`flex h-6 w-6 items-center justify-center rounded-full border ${
                  wantSeed ? "border-vela-accent bg-vela-accent text-black" : "border-vela-borderStrong"
                }`}
              >
                {wantSeed && <Check className="h-4 w-4" />}
              </div>
            </button>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div>
              <h1 className="text-2xl font-bold text-white">Import old prices (optional)</h1>
              <p className="mt-1 text-sm text-vela-muted">
                Paste lines from old quotes or price lists to teach your rate card. Skip anytime to start quoting right away.
              </p>
            </div>

            <textarea
              rows={6}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={"Kitchen faucet - $185\nGarbage disposal swap - $240\nShutoff valve - $32"}
              className="w-full rounded-2xl border border-vela-border bg-vela-card p-4 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-2xl border border-vela-danger/40 bg-vela-dangerSoft px-4 py-3 text-sm text-vela-danger">
            {error}
          </div>
        )}
      </div>

      <div className="mt-8 space-y-2.5">
        {step < 3 ? (
          <button
            type="button"
            onClick={() => setStep((s) => (s + 1) as 2 | 3)}
            className="flex min-h-[54px] w-full items-center justify-center gap-1.5 rounded-2xl bg-vela-accent text-base font-semibold text-black"
          >
            Continue
            <ChevronRight className="h-5 w-5" />
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => finishSetup(false)}
              className="flex min-h-[54px] w-full items-center justify-center rounded-2xl bg-vela-accent text-base font-semibold text-black disabled:opacity-50"
            >
              {saving ? "Saving…" : pasteText.trim() ? "Import & start quoting" : "Start quoting"}
            </button>
            {pasteText.trim() && (
              <button
                type="button"
                disabled={saving}
                onClick={() => finishSetup(true)}
                className="w-full py-2.5 text-center text-sm text-vela-muted"
              >
                Skip import for now
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
