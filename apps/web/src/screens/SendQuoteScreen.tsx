import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Check, ChevronLeft, FileDown, Link2, MessageCircle, MessageSquare } from "lucide-react";
import { computeTaxTotals, formatMoneyCents, taxLabelForCountry } from "../domain/money";
import { displayQuoteTitle, quoteTotalCents } from "../domain/quote-logic";
import {
  buildQuoteShareMessage,
  buildSmsHref,
  buildWhatsAppHref,
  isIOSDevice,
  shareOrDownloadPdf,
} from "../domain/share";
import { useVelaStore } from "../store/use-vela-store";

export function SendQuoteScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const quote = useVelaStore((s) => s.quotes.find((q) => q.localId === id));
  const contractor = useVelaStore((s) => s.contractor);
  const saveQuoteDraft = useVelaStore((s) => s.saveQuoteDraft);
  const mintApprovalLinkAndSend = useVelaStore((s) => s.mintApprovalLinkAndSend);
  const markQuoteSent = useVelaStore((s) => s.markQuoteSent);
  const setToast = useVelaStore((s) => s.setToast);

  const [phone, setPhone] = useState(quote?.customerPhone ?? "");
  const [phoneSaved, setPhoneSaved] = useState(Boolean(quote?.customerPhone));
  const [busy, setBusy] = useState<null | "text" | "whatsapp" | "copy" | "pdf">(null);
  const [askMarkSent, setAskMarkSent] = useState(false);
  const [readyWhatsAppHref, setReadyWhatsAppHref] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!quote) {
    return (
      <div className="vela-shell flex min-h-dvh flex-col items-center justify-center bg-vela-bg px-6">
        <p className="text-white">Quote not found</p>
      </div>
    );
  }

  const currentQuote = quote;
  const currency = contractor?.currencyCode ?? "USD";
  const subtotalCents = quoteTotalCents(currentQuote.lineItems);
  const totals = computeTaxTotals(subtotalCents, contractor?.vatPercent ?? 0);
  const customerLineCount = currentQuote.lineItems.filter((l) => l.optionRole !== "alt").length;
  const firstName = currentQuote.customerName?.trim().split(/\s+/)[0] || null;

  function persistPhone(val: string) {
    setPhone(val);
    setPhoneSaved(false);
    setReadyWhatsAppHref(null);
    const trimmed = val.trim() || null;
    if (trimmed !== currentQuote.customerPhone) {
      void saveQuoteDraft({ ...currentQuote, customerPhone: trimmed });
      if (trimmed) setPhoneSaved(true);
    }
  }

  async function ensureApprovalUrl(): Promise<string | null> {
    const res = await mintApprovalLinkAndSend(currentQuote.localId, {
      customerPhone: phone.trim() || null,
      markSent: false,
    });
    return res.approvalUrl;
  }

  async function handleTextQuote() {
    setError(null);
    setBusy("text");
    try {
      const url = await ensureApprovalUrl();
      const body = buildQuoteShareMessage(
        { ...currentQuote, customerPhone: phone.trim() || null },
        contractor,
        url,
      );
      window.location.href = buildSmsHref(phone, body);
      setAskMarkSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare quote link.");
    } finally {
      setBusy(null);
    }
  }

  const readySyncedWhatsAppHref =
    currentQuote.approvalUrl && !currentQuote.localDirty
      ? buildWhatsAppHref(
          phone,
          buildQuoteShareMessage(
            { ...currentQuote, customerPhone: phone.trim() || null },
            contractor,
            currentQuote.approvalUrl,
          ),
          contractor?.countryCode ?? null,
        )
      : null;

  async function handleWhatsAppQuote() {
    setError(null);
    setBusy("whatsapp");
    // Open synchronously only on non-iOS browsers so async network calls don't
    // trip popup blockers; on iOS standalone PWAs, fall back to a real <a> tap.
    const popup = !isIOSDevice() ? window.open("", "_blank") : null;
    try {
      const url = await ensureApprovalUrl();
      const body = buildQuoteShareMessage(
        { ...currentQuote, customerPhone: phone.trim() || null },
        contractor,
        url,
      );
      const href = buildWhatsAppHref(phone, body, contractor?.countryCode ?? null);
      if (popup && !popup.closed) {
        popup.opener = null;
        popup.location.href = href;
        setReadyWhatsAppHref(null);
        setAskMarkSent(true);
      } else {
        setReadyWhatsAppHref(href);
        setAskMarkSent(false);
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
      const url = await ensureApprovalUrl();
      if (!url) throw new Error("Approval link unavailable right now.");
      await navigator.clipboard.writeText(url);
      setToast("Approval link copied");
      setAskMarkSent(true);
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
      const url = await ensureApprovalUrl();
      const result = await shareOrDownloadPdf(currentQuote, contractor, url);
      setToast(result === "shared" ? "PDF shared" : "PDF downloaded");
      setAskMarkSent(true);
    } catch (err) {
      // User cancelling native share sheet is not an error
      if (err instanceof Error && err.name === "AbortError") {
        setAskMarkSent(true);
      } else {
        setError(err instanceof Error ? err.message : "Could not generate PDF.");
      }
    } finally {
      setBusy(null);
    }
  }

  async function confirmSent() {
    await markQuoteSent(currentQuote.localId);
    setToast("Marked as sent");
    navigate("/", { replace: true });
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

        {/* Direct tap-to-open link for iOS PWAs (avoids async popup blocking) */}
        {readyWhatsAppHref && (
          <div className="mt-5 rounded-card border border-vela-success/40 bg-vela-successSoft p-4">
            <p className="text-sm font-semibold text-white">WhatsApp message ready</p>
            <p className="mt-1 text-xs text-vela-muted">
              Tap below to open WhatsApp with your quote message and approval link pre-filled.
            </p>
            <a
              href={readyWhatsAppHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                setReadyWhatsAppHref(null);
                setAskMarkSent(true);
              }}
              className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-vela-success text-sm font-semibold text-black active:opacity-90"
            >
              <MessageCircle className="h-4 w-4" />
              Open WhatsApp
            </a>
          </div>
        )}

        {/* Mark quote sent confirmation card */}
        {askMarkSent && (
          <div className="mt-5 rounded-card border border-vela-accent/40 bg-vela-accentSoft p-4">
            <p className="text-sm font-semibold text-white">Mark quote sent?</p>
            <p className="mt-1 text-xs text-vela-muted">
              Locking this quote freezes prices so future catalog edits never alter what the
              customer received.
            </p>
            <div className="mt-3 flex gap-2.5">
              <button
                type="button"
                onClick={() => void confirmSent()}
                className="flex-1 rounded-xl bg-vela-accent py-2.5 text-sm font-semibold text-black"
              >
                Yes, mark sent
              </button>
              <button
                type="button"
                onClick={() => setAskMarkSent(false)}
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

        {readySyncedWhatsAppHref ? (
          <a
            href={readySyncedWhatsAppHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              setReadyWhatsAppHref(null);
              setAskMarkSent(true);
            }}
            className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl border border-vela-success/35 bg-vela-successSoft text-[15px] font-semibold text-vela-success active:opacity-90"
          >
            <MessageCircle className="h-5 w-5" />
            {firstName ? `Send via WhatsApp to ${firstName}` : "Send via WhatsApp"}
          </a>
        ) : (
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
        )}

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
