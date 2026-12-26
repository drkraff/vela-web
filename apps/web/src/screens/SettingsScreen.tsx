import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  FileText,
  ImagePlus,
  LogOut,
  MessageSquarePlus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { api } from "../api/client";
import {
  centsToInputString,
  currencySymbol,
  formatMoneyCents,
  parseMoneyInputToCents,
  parseTaxRate,
  taxLabelForCountry,
} from "../domain/money";
import {
  PDF_ACCENT_PRESETS,
  PDF_VALIDITY_OPTIONS,
  compressLogoFile,
  readPdfSettings,
  resetPdfSettings,
  savePdfSettings,
  type PdfSettings,
} from "../domain/pdf-settings";
import { computeLocalStats, type StatsRange } from "../domain/quote-logic";
import { useVelaStore } from "../store/use-vela-store";
import type { CountryCode } from "../types/models";

export function SettingsScreen() {
  const navigate = useNavigate();
  const contractor = useVelaStore((s) => s.contractor);
  const quotes = useVelaStore((s) => s.quotes);
  const syncQueue = useVelaStore((s) => s.syncQueue);
  const demoMode = useVelaStore((s) => s.demoMode);
  const saveContractorProfile = useVelaStore((s) => s.saveContractorProfile);
  const hydrateFromServer = useVelaStore((s) => s.hydrateFromServer);
  const retrySyncItem = useVelaStore((s) => s.retrySyncItem);
  const logout = useVelaStore((s) => s.logout);
  const setToast = useVelaStore((s) => s.setToast);

  const [country, setCountry] = useState<CountryCode>(contractor?.countryCode ?? "US");
  const [trade, setTrade] = useState(contractor?.trade ?? "plumbing");
  const [hourlyText, setHourlyText] = useState(
    centsToInputString(contractor?.hourlyRateCents ?? 9500),
  );
  const [markupText, setMarkupText] = useState(
    contractor?.markupPercent != null ? String(contractor.markupPercent) : "",
  );
  const [taxText, setTaxText] = useState(String(contractor?.vatPercent ?? 0));
  const tax = parseTaxRate(taxText);
  const [saving, setSaving] = useState(false);

  const [statsRange, setStatsRange] = useState<StatsRange>("30d");
  const [pdfSettings, setPdfSettings] = useState<PdfSettings>(() => readPdfSettings());
  const [feedback, setFeedback] = useState("");
  const [sendingFeedback, setSendingFeedback] = useState(false);

  function updatePdfField<K extends keyof PdfSettings>(key: K, value: PdfSettings[K]) {
    setPdfSettings((prev) => ({ ...prev, [key]: value }));
  }

  function handleSavePdfSettings() {
    const saved = savePdfSettings(pdfSettings);
    setPdfSettings(saved);
    setToast("PDF settings saved");
  }

  async function handleLogoUpload(file: File | null) {
    if (!file) return;
    try {
      const dataUrl = await compressLogoFile(file);
      updatePdfField("logoDataUrl", dataUrl);
      setToast("Logo ready — tap Save PDF settings");
    } catch (err) {
      setToast(err instanceof Error ? err.message : "Could not load logo");
    }
  }

  function handleResetPdfSettings() {
    setPdfSettings(resetPdfSettings());
    setToast("PDF settings reset to defaults");
  }

  const currency = country === "IL" ? "ILS" : "USD";
  const sym = currencySymbol(currency);
  const stats = useMemo(() => computeLocalStats(quotes, statsRange), [quotes, statsRange]);

  async function handleSaveSettings() {
    if (tax == null) return;
    setSaving(true);
    try {
      const hourlyCents = parseMoneyInputToCents(hourlyText) ?? 0;
      const markup =
        markupText.trim() === "" ? null : Math.max(0, Math.min(500, Math.round(Number(markupText))));
      await saveContractorProfile({
        trade,
        hourlyRateCents: hourlyCents,
        markupPercent: Number.isFinite(markup) ? markup : null,
        countryCode: country,
        currencyCode: country === "IL" ? "ILS" : "USD",
        unitSystem: country === "IL" ? "metric" : "imperial",
        vatPercent: tax,
      });
      setToast("Settings saved");
    } catch (err) {
      setToast(err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleSendFeedback() {
    if (!feedback.trim()) return;
    setSendingFeedback(true);
    try {
      if (!demoMode) {
        await api.sendFeedback(feedback.trim(), "web-settings");
      }
      setFeedback("");
      setToast("Feedback sent — thank you!");
    } catch {
      setToast("Could not send feedback right now");
    } finally {
      setSendingFeedback(false);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col bg-vela-bg pb-12 safe-top safe-bottom">
      <header className="flex items-center justify-between px-4 py-3">
        <button
          type="button"
          onClick={() => navigate("/")}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-vela-card border border-vela-border text-white"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <h1 className="text-[18px] font-bold text-white">Profile & Settings</h1>
        <div className="w-11" />
      </header>

      <main className="space-y-5 px-4 pt-2">
        {/* Account summary */}
        <div className="rounded-card border border-vela-border bg-vela-card p-4">
          <div className="text-base font-bold text-white">
            {contractor?.displayName || contractor?.email || contractor?.phone || "Contractor"}
          </div>
          <div className="mt-0.5 text-xs text-vela-muted">
            {demoMode
              ? "Interactive demo mode (data stored only in this browser)"
              : contractor?.email || contractor?.phone}
          </div>
        </div>

        {/* Local Quote Stats */}
        <section className="rounded-card border border-vela-border bg-vela-card p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <BarChart3 className="h-4 w-4 text-vela-accent" />
              On-device stats
            </div>
            <div className="flex gap-1">
              {[
                { id: "30d" as const, label: "30d" },
                { id: "month" as const, label: "Month" },
                { id: "all" as const, label: "All" },
              ].map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setStatsRange(r.id)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    statsRange === r.id ? "bg-white text-black" : "bg-vela-surface text-vela-muted"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-vela-surface p-3">
              <div className="text-[11px] text-vela-muted">Approved</div>
              <div className="mt-0.5 text-lg font-extrabold text-vela-success tabular-nums">
                {formatMoneyCents(stats.approvedTotalCents, currency)}
              </div>
              <div className="text-[11px] text-vela-dim">
                {stats.approved} {stats.approved === 1 ? "quote" : "quotes"}
              </div>
            </div>
            <div className="rounded-2xl bg-vela-surface p-3">
              <div className="text-[11px] text-vela-muted">Sent volume</div>
              <div className="mt-0.5 text-lg font-extrabold text-white tabular-nums">
                {formatMoneyCents(stats.sentTotalCents, currency)}
              </div>
              <div className="text-[11px] text-vela-dim">
                {stats.approvalRate != null
                  ? `${stats.approvalRate}% win rate`
                  : `${stats.sent} awaiting`}
              </div>
            </div>
          </div>
        </section>

        {/* Pricing & Locale Settings */}
        <section className="space-y-3.5 rounded-card border border-vela-border bg-vela-card p-4">
          <h2 className="text-sm font-bold text-white">Locale & pricing defaults</h2>

          <div className="grid grid-cols-2 gap-2.5">
            {(["US", "IL"] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  if (country === c) return;
                  setCountry(c);
                  setTaxText(c === "IL" ? "18" : "0");
                }}
                className={`rounded-xl border px-3 py-2.5 text-left text-xs font-semibold ${
                  country === c
                    ? "border-vela-accent bg-vela-accentSoft text-white"
                    : "border-vela-border bg-vela-surface text-vela-muted"
                }`}
              >
                {c === "US" ? "United States (USD, ft)" : "Israel (ILS ₪, m)"}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Hourly ({sym})</label>
              <input
                type="number"
                inputMode="decimal"
                value={hourlyText}
                onChange={(e) => setHourlyText(e.target.value)}
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2.5 text-sm font-bold text-white tabular-nums focus:border-vela-accent focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Markup (%)</label>
              <input
                type="number"
                inputMode="numeric"
                value={markupText}
                onChange={(e) => setMarkupText(e.target.value)}
                placeholder="—"
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2.5 text-sm font-bold text-white tabular-nums focus:border-vela-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="tax-rate" className="mb-1 block text-[11px] text-vela-muted">
                {taxLabelForCountry(country)} (%)
              </label>
              <input
                id="tax-rate"
                type="text"
                inputMode="decimal"
                aria-invalid={tax == null}
                aria-describedby={tax == null ? "tax-error" : undefined}
                value={taxText}
                onChange={(e) => setTaxText(e.target.value)}
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2.5 text-sm font-bold text-white tabular-nums focus:border-vela-accent focus:outline-none"
              />
            </div>
          </div>

          {tax == null && (
            <p id="tax-error" role="alert" className="text-xs text-vela-warning">
              Enter a rate from 0 to 100 with up to 3 decimal places. Enter 0 for no tax.
            </p>
          )}
          <div>
            <label className="mb-1 block text-[11px] text-vela-muted">Trade</label>
            <select
              value={trade}
              onChange={(e) => setTrade(e.target.value)}
              className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2.5 text-sm text-white focus:border-vela-accent focus:outline-none"
            >
              <option value="plumbing">Plumbing</option>
              <option value="electrical">Electrical</option>
              <option value="hvac">HVAC</option>
            </select>
          </div>

          <button
            type="button"
            disabled={saving || tax == null}
            onClick={() => void handleSaveSettings()}
            className="flex min-h-[48px] w-full items-center justify-center rounded-2xl bg-vela-accent text-sm font-semibold text-black disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save settings"}
          </button>
        </section>

        {/* Quote PDF Branding & Defaults */}
        <section className="space-y-3.5 rounded-card border border-vela-border bg-vela-card p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <FileText className="h-4 w-4 text-vela-accent" />
              Quote PDF settings
            </div>
            <button
              type="button"
              onClick={handleResetPdfSettings}
              className="text-xs font-semibold text-vela-muted hover:text-white"
            >
              Reset
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {(["light", "dark"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => updatePdfField("theme", t)}
                className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                  pdfSettings.theme === t
                    ? "border-vela-accent bg-vela-accentSoft text-white"
                    : "border-vela-border bg-vela-surface text-vela-muted"
                }`}
              >
                {t === "light" ? "Light (print-ready)" : "Dark (Vela)"}
              </button>
            ))}
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-vela-muted">Accent color</label>
            <div className="flex flex-wrap items-center gap-2">
              {PDF_ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.label}
                  aria-label={preset.label}
                  onClick={() => updatePdfField("accentColor", preset.hex)}
                  className={`h-7 w-7 rounded-full border-2 ${
                    pdfSettings.accentColor.toUpperCase() === preset.hex.toUpperCase()
                      ? "border-white scale-110"
                      : "border-transparent"
                  }`}
                  style={{ backgroundColor: preset.hex }}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-vela-muted">Quote validity</label>
            <div className="grid grid-cols-4 gap-2">
              {PDF_VALIDITY_OPTIONS.map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => updatePdfField("validityDays", days)}
                  className={`rounded-xl border py-2 text-xs font-semibold ${
                    pdfSettings.validityDays === days
                      ? "border-vela-accent bg-vela-accentSoft text-white"
                      : "border-vela-border bg-vela-surface text-vela-muted"
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Business name</label>
              <input
                type="text"
                maxLength={80}
                value={pdfSettings.businessName}
                onChange={(e) => updatePdfField("businessName", e.target.value)}
                placeholder={contractor?.displayName || "Your business name"}
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Contact line</label>
              <input
                type="text"
                maxLength={120}
                value={pdfSettings.contactLine}
                onChange={(e) => updatePdfField("contactLine", e.target.value)}
                placeholder={
                  [contractor?.phone, contractor?.email].filter(Boolean).join(" · ") ||
                  "Phone · Email · Website"
                }
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">
                {country === "IL" ? "Tax / Business ID (ע.מ. / ע.פ. / ח.פ.)" : "License / Tax ID"}
              </label>
              <input
                type="text"
                maxLength={80}
                value={pdfSettings.licenseOrTaxId}
                onChange={(e) => updatePdfField("licenseOrTaxId", e.target.value)}
                placeholder={country === "IL" ? "e.g. ע.מ. 515253545" : "e.g. CA Lic #123456"}
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>

            {country === "IL" && (
              <div>
                <label className="mb-1 block text-[11px] text-vela-muted">
                  VAT status label (shown when VAT is 0%)
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={pdfSettings.taxStatusLabel}
                  onChange={(e) => updatePdfField("taxStatusLabel", e.target.value)}
                  placeholder="Osek Patur — VAT exempt"
                  className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Payment methods</label>
              <input
                type="text"
                maxLength={160}
                value={pdfSettings.paymentMethods}
                onChange={(e) => updatePdfField("paymentMethods", e.target.value)}
                placeholder={
                  country === "IL"
                    ? "Bit, PayBox, Bank Transfer"
                    : "Zelle, Venmo, Check, Credit Card"
                }
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Terms & warranty note</label>
              <textarea
                rows={2}
                maxLength={320}
                value={pdfSettings.termsNote}
                onChange={(e) => updatePdfField("termsNote", e.target.value)}
                placeholder="1-year workmanship warranty. Change orders priced before work."
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-vela-muted">Custom footer</label>
              <input
                type="text"
                maxLength={160}
                value={pdfSettings.footerText}
                onChange={(e) => updatePdfField("footerText", e.target.value)}
                placeholder="Leave blank for default validity footer"
                className="w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-vela-border bg-vela-surface p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-semibold text-white">Logo (stored on device)</div>
              <div className="flex items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-vela-elevated px-2.5 py-1.5 text-xs font-semibold text-white">
                  <ImagePlus className="h-3.5 w-3.5" />
                  {pdfSettings.logoDataUrl ? "Replace" : "Upload"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleLogoUpload(e.target.files?.[0] ?? null);
                      e.target.value = "";
                    }}
                  />
                </label>
                {pdfSettings.logoDataUrl && (
                  <button
                    type="button"
                    aria-label="Remove logo"
                    onClick={() => updatePdfField("logoDataUrl", null)}
                    className="rounded-lg bg-vela-elevated p-1.5 text-vela-muted hover:text-vela-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            {pdfSettings.logoDataUrl && (
              <div className="inline-flex rounded-lg bg-white p-1.5">
                <img
                  src={pdfSettings.logoDataUrl}
                  alt="PDF logo preview"
                  className="max-h-10 max-w-[140px] object-contain"
                />
              </div>
            )}
          </div>

          <div className="space-y-2 pt-1">
            {(
              [
                ["showApprovalLink", "Include online approval link"],
                ["showQrCode", "Include scannable QR code"],
                ["showSignatureBlock", "Include printed signature line"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-3 text-xs text-white">
                <span>{label}</span>
                <input
                  type="checkbox"
                  checked={pdfSettings[key]}
                  onChange={(e) => updatePdfField(key, e.target.checked)}
                  className="h-4 w-4 accent-[#FF6B2C]"
                />
              </label>
            ))}
          </div>

          <button
            type="button"
            onClick={handleSavePdfSettings}
            className="flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-vela-elevated text-sm font-semibold text-white hover:bg-vela-accent hover:text-black"
          >
            Save PDF settings
          </button>
        </section>

        {/* Sync queue / issues */}
        {!demoMode && (
          <section className="space-y-3 rounded-card border border-vela-border bg-vela-card p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white">Sync status</h2>
              <button
                type="button"
                onClick={() => {
                  void hydrateFromServer();
                  setToast("Refreshing from server…");
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-vela-accent"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>

            {syncQueue.length === 0 ? (
              <p className="text-xs text-vela-muted">All changes synced cleanly.</p>
            ) : (
              <div className="space-y-2">
                {syncQueue.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-vela-border bg-vela-surface px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                        {item.status === "dead_letter" && (
                          <AlertTriangle className="h-3.5 w-3.5 text-vela-danger" />
                        )}
                        {item.entityType.replace("_", " ")}
                      </div>
                      {item.lastError && (
                        <div className="truncate text-[11px] text-vela-danger">
                          {item.lastError}
                        </div>
                      )}
                    </div>
                    {item.id != null && (
                      <button
                        type="button"
                        onClick={() => void retrySyncItem(item.id!)}
                        className="rounded-lg bg-vela-elevated px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Beta feedback */}
        <section className="space-y-2.5 rounded-card border border-vela-border bg-vela-card p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <MessageSquarePlus className="h-4 w-4 text-vela-muted" />
            Send feedback
          </div>
          <textarea
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="Spot a bug or something awkward on site?"
            className="w-full rounded-xl border border-vela-border bg-vela-surface p-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
          />
          <button
            type="button"
            disabled={sendingFeedback || !feedback.trim()}
            onClick={() => void handleSendFeedback()}
            className="flex min-h-[44px] w-full items-center justify-center rounded-xl bg-vela-elevated text-xs font-semibold text-white disabled:opacity-40"
          >
            {sendingFeedback ? "Sending…" : "Send note"}
          </button>
        </section>

        {/* Logout */}
        <button
          type="button"
          onClick={async () => {
            await logout();
            navigate("/login", { replace: true });
          }}
          className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl border border-vela-danger/40 bg-vela-dangerSoft text-sm font-semibold text-vela-danger"
        >
          <LogOut className="h-4 w-4" />
          {demoMode ? "Exit demo & sign in" : "Log out"}
        </button>
      </main>
    </div>
  );
}
