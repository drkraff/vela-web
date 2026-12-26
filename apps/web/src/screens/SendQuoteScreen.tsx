import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { Check, ChevronLeft, FileDown, Link2, MessageCircle, MessageSquare } from "lucide-react";
import { computeTaxTotals, formatMoneyCents, taxLabelForCountry } from "../domain/money";
import { displayQuoteTitle, isFrozenStatus, quoteShareError, quoteTotalCents } from "../domain/quote-logic";
import {
  buildQuoteShareMessage,
  buildSmsHref,
  buildWhatsAppHref,
  isIOSDevice,
  shareOrDownloadPdf,
} from "../domain/share";
import { checkPreparedShare, preparedFor, useVelaStore } from "../store/use-vela-store";
import type { Quote } from "../types/models";

export function SendQuoteScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const quote = useVelaStore((s) => s.quotes.find((q) => q.localId === id));
  const contractor = useVelaStore((s) => s.contractor);
  const saveQuotePhone = useVelaStore((s) => s.saveQuotePhone);
  const mintApprovalLinkAndSend = useVelaStore((s) => s.mintApprovalLinkAndSend);
  const markQuoteSent = useVelaStore((s) => s.markQuoteSent);
  const setToast = useVelaStore((s) => s.setToast);

  const [phone, setPhone] = useState(quote?.customerPhone ?? "");
  const [phoneSaved, setPhoneSaved] = useState(Boolean(quote?.customerPhone));
  const [busy, setBusy] = useState<null | "text" | "whatsapp" | "copy" | "pdf" | "sent">(null);
  const [prepared, setPrepared] = useState<{ quote: Quote; whatsapp?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!quote) {
    return (
      <div className="vela-shell flex min-h-dvh flex-col items-center justify-center bg-vela-bg px-6">
        <p className="text-white">Quote not found</p>
      </div>
    );
  }

  if (isFrozenStatus(quote.status)) return <Navigate to={`/view/${quote.localId}`} replace />;
  if (quote.status === "ai_processing") return <Navigate to={`/building/${quote.localId}`} replace />;
  if (quoteShareError(quote.lineItems)) return <Navigate to={`/draft/${quote.localId}`} replace />;
  const currentQuote = quote;
  const ready = prepared && preparedFor(quote, prepared.quote, contractor) ? prepared : null;
  const currency = contractor?.currencyCode ?? "USD";
  const subtotalCents = quoteTotalCents(currentQuote.lineItems);
  const totals = computeTaxTotals(subtotalCents, contractor?.vatPercent ?? 0);
  const customerLineCount = currentQuote.lineItems.filter((l) => l.optionRole !== "alt").length;
  const firstName = currentQuote.customerName?.trim().split(/\s+/)[0] || null;

  function persistPhone(val: string) {
    setPhone(val);
    setPhoneSaved(false);
    setPrepared(null);
    const trimmed = val.trim() || null;
    void saveQuotePhone(currentQuote.localId, trimmed)
      .then(() => setPhoneSaved(Boolean(trimmed)))
      .catch(() => setError("Could not save the phone number. Review the draft."));
  }

  async function prepareShare() {
    setPrepared(null);
    return mintApprovalLinkAndSend(currentQuote.localId, {
      reviewed: { ...currentQuote, customerPhone: phone.trim() || null },
    });
  }

  async function handleTextQuote() {
    setError(null);
    setBusy("text");
    try {
      const { quote, approvalUrl } = await prepareShare();
      const body = buildQuoteShareMessage({ ...quote, status: "sent" }, contractor, approvalUrl);
      window.location.href = buildSmsHref(quote.customerQuote!.customerPhone, body);
      setPrepared({ quote });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare quote link.");
    } finally {
      setBusy(null);
    }
  }

  async function handleWhatsAppQuote() {
    setError(null);
    setBusy("whatsapp");
    const popup = !isIOSDevice() ? window.open("", "_blank") : null;
    try {
      const { quote, approvalUrl } = await prepareShare();
      const body = buildQuoteShareMessage({ ...quote, status: "sent" }, contractor, approvalUrl);
      const href = buildWhatsAppHref(quote.customerQuote!.customerPhone, body, quote.customerQuote!.countryCode);
      if (popup && !popup.closed) {
        popup.opener = null;
        popup.location.href = href;
        setPrepared({ quote });
      } else {
        setPrepared({ quote, whatsapp: href });
      }
    } catch (err) {
      if (popup && !popup.closed) {
        popup.close();
      }
      setError(err instanceof Error ? err.message : "Could not prepare WhatsApp message.");
    } finally {
      setBusy(null);
    }
  }

  async function handleCopyLink() {
    setError(null);
    setBusy("copy");
    try {
      const { quote, approvalUrl } = await prepareShare();
      await navigator.clipboard.writeText(approvalUrl);
      setToast("Approval link copied");
      setPrepared({ quote });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not copy link.");
    } finally {
      setBusy(null);
    }
  }

  async function handleSharePdf() {
    setError(null);
    setBusy("pdf");
    try {
      const { quote, approvalUrl } = await prepareShare();
      const result = await shareOrDownloadPdf({ ...quote, status: "sent" }, contractor, approvalUrl, undefined, async () => {
        await checkPreparedShare(quote);
      });
      setToast(result === "shared" ? "PDF shared" : "PDF downloaded");
      setPrepared({ quote });
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        setError(err instanceof Error ? err.message : "Could not generate PDF.");
      }
    } finally {
      setBusy(null);
    }
  }

  async function confirmSent() {
    if (!ready) return;
    setBusy("sent");
    try {
      await markQuoteSent(currentQuote.localId, ready.quote);
      setToast("Marked as sent");
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark quote sent.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col justify-between bg-vela-bg px-4 pb-8 safe-top safe-bottom">
      <div>
        {/* Header */}
        <header className="flex items-center justify-between py-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Back to draft"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-vela-card border border-vela-border text-white"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <h1 className="text-[18px] font-bold text-white">Send quote</h1>
          <div className="w-11" />
        </header>

        {/* Customer summary card matching Mockup Screen 7 */}
        <div className="mt-3 rounded-card border border-vela-border bg-vela-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-[17px] font-bold text-white">
                {displayQuoteTitle(currentQuote)}
              </div>
              {currentQuote.jobTitle && (
                <div className="mt-0.5 truncate text-xs text-vela-muted">
                  {currentQuote.jobTitle}
                </div>
              )}
            </div>
            <div className="text-right">
              <div className="text-[20px] font-extrabold text-white tabular-nums">
                {formatMoneyCents(totals.totalCents, currency)}
              </div>
              {totals.taxPercent > 0 && (
                <div className="text-[11px] text-vela-muted">
                  incl. {totals.taxPercent}% {taxLabelForCountry(contractor?.countryCode ?? null)}
                </div>
              )}
            </div>
          </div>

          <p className="mt-3.5 border-t border-vela-border pt-3 text-xs leading-relaxed text-vela-muted">
            {customerLineCount} {customerLineCount === 1 ? "line" : "lines"} · what{" "}
            {firstName ?? "the customer"} sees: item names, quantities and prices. Never your
            notes, photos or sources.
          </p>
        </div>

        {/* Customer phone input matching Mockup Screen 7 */}
        <div className="mt-5">
          <label className="mb-2 block px-1 text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
            Customer phone
          </label>
          <div className="flex items-center justify-between rounded-card border border-vela-border bg-vela-card px-4 py-3.5">
            <input
              type="tel"
              disabled={busy !== null}
              value={phone}
              onChange={(e) => persistPhone(e.target.value)}
              placeholder="(555) 013-2044"
              className="min-w-0 flex-1 bg-transparent text-[17px] font-medium text-white placeholder-vela-dim focus:outline-none"
            />
            {phoneSaved && phone.trim() && (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-vela-successSoft px-2.5 py-1 text-[11px] font-semibold text-vela-success">
                <Check className="h-3 w-3" /> Saved
              </span>
            )}
          </div>
          <p className="mt-1.5 px-1 text-xs text-vela-dim">
            Optional — leave blank if you prefer Copy link or Share PDF.
          </p>
        </div>

        {error && (
          <div className="mt-4 rounded-2xl border border-vela-danger/40 bg-vela-dangerSoft px-4 py-3 text-sm text-vela-danger">
            {error}
          </div>
        )}

        {ready?.whatsapp && (
          <div className="mt-5 rounded-card border border-vela-success/40 bg-vela-successSoft p-4">
            <p className="text-sm font-semibold text-white">WhatsApp message ready</p>
            <p className="mt-1 text-xs text-vela-muted">
              Tap below to open WhatsApp with your quote message and approval link pre-filled.
            </p>
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                if (!ready.whatsapp) return;
                try {
                  await checkPreparedShare(ready.quote);
                  window.location.href = ready.whatsapp;
                  setPrepared({ quote: ready.quote });
                } catch (err) {
                  setPrepared(null);
                  setError(err instanceof Error ? err.message : "Please prepare the quote again.");
                }
              }}
              className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-vela-success text-sm font-semibold text-black active:opacity-90"
            >
              <MessageCircle className="h-4 w-4" />
              Open WhatsApp
            </button>
          </div>
        )}

        {/* Mark quote sent confirmation card */}
        {ready && !ready.whatsapp && (
          <div className="mt-5 rounded-card border border-vela-accent/40 bg-vela-accentSoft p-4">
            <p className="text-sm font-semibold text-white">Mark quote sent?</p>
            <p className="mt-1 text-xs text-vela-muted">
              Locking this quote freezes prices so future catalog edits never alter what the
              customer received.
            </p>
            <div className="mt-3 flex gap-2.5">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void confirmSent()}
                className="flex-1 rounded-xl bg-vela-accent py-2.5 text-sm font-semibold text-black"
              >
                Yes, mark sent
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setPrepared(null)}
                className="flex-1 rounded-xl bg-vela-card py-2.5 text-sm font-semibold text-white border border-vela-border"
              >
                Not yet
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Send actions matching Mockup Screen 7 + WhatsApp */}
      <div className="mt-8 space-y-3">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleTextQuote()}
          className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-vela-accent text-[16px] font-semibold text-black active:scale-[0.99] transition-transform disabled:opacity-50"
        >
          <MessageSquare className="h-5 w-5" />
          {busy === "text"
            ? "Preparing link…"
            : firstName
              ? `Text quote to ${firstName}`
              : "Text quote"}
        </button>

        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleWhatsAppQuote()}
          className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl border border-vela-success/35 bg-vela-successSoft text-[15px] font-semibold text-vela-success active:opacity-90 disabled:opacity-50"
        >
          <MessageCircle className="h-5 w-5" />
          {busy === "whatsapp"
            ? "Preparing WhatsApp…"
            : firstName
              ? `Send via WhatsApp to ${firstName}`
              : "Send via WhatsApp"}
        </button>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleCopyLink()}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white active:bg-vela-elevated disabled:opacity-50"
          >
            <Link2 className="h-4 w-4 text-vela-muted" />
            {busy === "copy" ? "Copying…" : "Copy link"}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleSharePdf()}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white active:bg-vela-elevated disabled:opacity-50"
          >
            <FileDown className="h-4 w-4 text-vela-muted" />
            {busy === "pdf" ? "Building…" : "Share PDF"}
          </button>
        </div>
      </div>
    </div>
  );
}
