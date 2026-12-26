import { Navigate, useNavigate, useParams } from "react-router-dom";
import {
  Archive,
  ChevronLeft,
  Copy,
  FileDown,
  Link2,
  Lock,
  RotateCcw,
} from "lucide-react";
import { computeTaxTotals, formatMoneyCents, formatQuantity, unitShortLabel } from "../domain/money";
import {
  displayQuoteTitle,
  isFrozenStatus,
  lineTotalCents,
  quoteShareError,
  quoteTotalCents,
  roomTotalCents,
} from "../domain/quote-logic";
import { shareOrDownloadPdf } from "../domain/share";
import { useVelaStore } from "../store/use-vela-store";

export function QuoteDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const quote = useVelaStore((s) => s.quotes.find((q) => q.localId === id));
  const contractor = useVelaStore((s) => s.contractor);
  const duplicateQuote = useVelaStore((s) => s.duplicateQuote);
  const archiveQuote = useVelaStore((s) => s.archiveQuote);
  const setToast = useVelaStore((s) => s.setToast);

  if (!quote) {
    return (
      <div className="vela-shell flex min-h-dvh flex-col items-center justify-center bg-vela-bg px-6">
        <p className="text-white">Quote not found</p>
      </div>
    );
  }

  if (!isFrozenStatus(quote.status)) return <Navigate to={`/draft/${quote.localId}`} replace />;
  const currentQuote = quote;
  const blocked = quoteShareError(quote.lineItems);
  const currency = contractor?.currencyCode ?? "USD";
  const subtotal = quoteTotalCents(currentQuote.lineItems);
  const totals = computeTaxTotals(subtotal, contractor?.vatPercent ?? 0);
  const customerLines = currentQuote.lineItems.filter((l) => l.optionRole !== "alt");

  async function handleCopyLink() {
    if (!currentQuote.approvalUrl) {
      setToast("No approval link saved on this device");
      return;
    }
    await navigator.clipboard.writeText(currentQuote.approvalUrl);
    setToast("Approval link copied");
  }

  async function handleSharePdf() {
    const res = await shareOrDownloadPdf(
      currentQuote,
      contractor,
      currentQuote.approvalUrl ?? null,
    );
    setToast(res === "shared" ? "PDF shared" : "PDF downloaded");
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
        <div className="min-w-0 flex-1 px-2 text-center">
          <div className="truncate text-[17px] font-bold text-white">
            {displayQuoteTitle(currentQuote)}
          </div>
          <div className="truncate text-xs text-vela-muted">
            {currentQuote.jobTitle || currentQuote.customerPhone || "Sent quote"}
          </div>
        </div>
        <div className="w-11" />
      </header>

      <main className="flex-1 space-y-4 px-4 pt-2">
        {/* Status lock banner */}
        <div className="flex items-center justify-between rounded-card border border-vela-border bg-vela-card px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Lock className="h-4 w-4 text-vela-muted" />
            <div>
              <div className="text-sm font-semibold capitalize text-white">
                {currentQuote.status}
              </div>
              <div className="text-xs text-vela-muted">
                Snapshot locked — duplicate to create a revised quote
              </div>
            </div>
          </div>
          <span className="text-lg font-extrabold text-white tabular-nums">
            {formatMoneyCents(totals.totalCents, currency)}
          </span>
        </div>

        {/* Lines */}
        <div className="space-y-2">
          {currentQuote.rooms.length > 0 ? (
            currentQuote.rooms.map((room) => {
              const lines = customerLines.filter((l) => l.roomId === room.id);
              if (lines.length === 0) return null;
              return (
                <div key={room.id} className="space-y-2 pt-2">
                  <div className="flex justify-between px-1 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                    <span>{room.name}</span>
                    <span className="tabular-nums">
                      {formatMoneyCents(roomTotalCents(customerLines, room.id), currency)}
                    </span>
                  </div>
                  {lines.map((line) => (
                    <div
                      key={line.clientId}
                      className="flex items-center justify-between rounded-card border border-vela-border bg-vela-card px-4 py-3.5"
                    >
                      <div>
                        <div className="text-[15px] font-semibold text-white">{line.name}</div>
                        <div className="text-xs text-vela-muted tabular-nums">
                          {formatQuantity(line.quantity)} {unitShortLabel(line.unit)} ×{" "}
                          {line.unitPriceCents
                            ? formatMoneyCents(line.unitPriceCents, currency)
                            : "TBD"}
                        </div>
                      </div>
                      <span className="text-[15px] font-bold text-white tabular-nums">
                        {line.unitPriceCents
                          ? formatMoneyCents(lineTotalCents(line), currency)
                          : "TBD"}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })
          ) : (
            customerLines.map((line) => (
              <div
                key={line.clientId}
                className="flex items-center justify-between rounded-card border border-vela-border bg-vela-card px-4 py-3.5"
              >
                <div>
                  <div className="text-[15px] font-semibold text-white">{line.name}</div>
                  <div className="text-xs text-vela-muted tabular-nums">
                    {formatQuantity(line.quantity)} {unitShortLabel(line.unit)} ×{" "}
                    {line.unitPriceCents
                      ? formatMoneyCents(line.unitPriceCents, currency)
                      : "TBD"}
                  </div>
                </div>
                <span className="text-[15px] font-bold text-white tabular-nums">
                  {line.unitPriceCents
                    ? formatMoneyCents(lineTotalCents(line), currency)
                    : "TBD"}
                </span>
              </div>
            ))
          )}
        </div>

        {/* Assumptions / Private note */}
        {currentQuote.clientSentence && (
          <div className="rounded-card border border-vela-border bg-vela-surface p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
              Assumptions (shown on quote)
            </div>
            <p className="mt-1 text-sm text-white">{currentQuote.clientSentence}</p>
          </div>
        )}

        {currentQuote.privateNote && (
          <div className="rounded-card border border-vela-border bg-vela-surface p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-vela-warning">
              Private note (internal only)
            </div>
            <p className="mt-1 text-sm text-vela-muted">{currentQuote.privateNote}</p>
          </div>
        )}

        {/* Actions */}
        {blocked && (
          <p className="text-sm text-vela-warning">
            This quote is incomplete. Duplicate it to finish pricing before sharing.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3 pt-2">
          {!blocked && (
            <>
              <button
                type="button"
                onClick={() => void handleSharePdf()}
                className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl bg-vela-accent text-sm font-semibold text-black"
              >
                <FileDown className="h-4 w-4" />
                Share PDF
              </button>
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white"
              >
                <Link2 className="h-4 w-4 text-vela-muted" />
                Copy link
              </button>
            </>
          )}
          <button
            type="button"
            onClick={async () => {
              const copy = await duplicateQuote(currentQuote.localId);
              if (copy) {
                setToast("Duplicated as new draft");
                navigate(`/draft/${copy.localId}`);
              }
            }}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white"
          >
            <Copy className="h-4 w-4 text-vela-muted" />
            Duplicate
          </button>
          <button
            type="button"
            onClick={() => {
              void archiveQuote(currentQuote.localId, !currentQuote.isArchived);
              setToast(currentQuote.isArchived ? "Restored to Active" : "Quote archived");
              navigate("/");
            }}
            className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white"
          >
            {currentQuote.isArchived ? (
              <>
                <RotateCcw className="h-4 w-4 text-vela-muted" /> Unarchive
              </>
            ) : (
              <>
                <Archive className="h-4 w-4 text-vela-muted" /> Archive
              </>
            )}
          </button>
        </div>
      </main>
    </div>
  );
}
