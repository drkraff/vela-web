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
import { formatMoneyCents, formatQuantity, taxLabelForCountry, unitShortLabel } from "../domain/money";
import {
  displayQuoteTitle,
  frozenCustomerQuote,
  frozenQuoteError,
  frozenTotalLabel,
  isFrozenStatus,
  customerLineCents,
} from "../domain/quote-logic";
import type { CustomerQuotePayload } from "../types/models";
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
  const blocked = frozenQuoteError(quote);
  const snapshot = frozenCustomerQuote(quote);
  const customer = snapshot ?? currentQuote;
  const customerLines = snapshot?.lineItems ?? currentQuote.lineItems
    .filter((line) => line.optionRole !== "alt")
    .map((line) => ({
      ...line,
      roomName: currentQuote.rooms.find((room) => room.id === line.roomId)?.name ?? null,
    }));
  const sections = new Map<string | null, CustomerQuotePayload["lineItems"]>();
  for (const line of customerLines) {
    const group = sections.get(line.roomName) ?? [];
    group.push(line);
    sections.set(line.roomName, group);
  }
  function amount(cents: number) {
    return snapshot ? formatMoneyCents(cents, snapshot.currencyCode) : (cents / 100).toFixed(2);
  }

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
            {customer.jobTitle || customer.customerPhone || "Sent quote"}
          </div>
        </div>
        <div className="w-11" />
      </header>

      <main className="flex-1 space-y-4 px-4 pt-2">
        {/* Status lock banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-vela-border bg-vela-card px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Lock className="h-4 w-4 text-vela-muted" />
            <div>
              <div className="text-sm font-semibold capitalize text-white">
                {currentQuote.status}
              </div>
              <div className="text-xs text-vela-muted">
                {snapshot ? "Duplicate to revise" : "Original terms unavailable"}
              </div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-lg font-extrabold text-white tabular-nums">{frozenTotalLabel(currentQuote)}</div>
            {snapshot?.vatPercent != null && snapshot.vatPercent > 0 && (
              <div className="text-xs text-vela-muted">
                Includes {snapshot.vatPercent}% {taxLabelForCountry(snapshot.countryCode)}
              </div>
            )}
          </div>
        </div>

        {/* Lines */}
        <div className="space-y-2">
          {Array.from(sections, ([room, lines], index) => (
            <div key={index} className="space-y-2 pt-2">
              {room && (
                <div className="flex justify-between px-1 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  <span>{room}</span>
                  <span className="tabular-nums">
                    {amount(lines.reduce((sum, line) => sum + customerLineCents(line, snapshot), 0))}
                  </span>
                </div>
              )}
              {lines.map((line, position) => (
                <div
                  key={position}
                  className="flex items-center justify-between rounded-card border border-vela-border bg-vela-card px-4 py-3.5"
                >
                  <div>
                    <div className="text-[15px] font-semibold text-white">{line.name}</div>
                    <div className="text-xs text-vela-muted tabular-nums">
                      {formatQuantity(line.quantity)} {unitShortLabel(line.unit)} ×{" "}
                      {line.unitPriceCents ? amount(line.unitPriceCents) : "TBD"}
                    </div>
                  </div>
                  <span className="text-[15px] font-bold text-white tabular-nums">
                    {line.unitPriceCents ? amount(customerLineCents(line, snapshot)) : "TBD"}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Assumptions / Private note */}
        {customer.clientSentence && (
          <div className="rounded-card border border-vela-border bg-vela-surface p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
              Assumptions (shown on quote)
            </div>
            <p className="mt-1 text-sm text-white">{customer.clientSentence}</p>
          </div>
        )}

        {customer.exclusions && (
          <div className="rounded-card border border-vela-border bg-vela-surface p-4">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
              Not included
            </div>
            <p className="mt-1 text-sm text-white">{customer.exclusions}</p>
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
            {blocked}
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
                disabled={!currentQuote.approvalUrl}
                onClick={() => void handleCopyLink()}
                className="flex min-h-[50px] items-center justify-center gap-2 rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white disabled:opacity-50"
              >
                <Link2 className="h-4 w-4 text-vela-muted" />
                {currentQuote.approvalUrl ? "Copy link" : "Link unavailable"}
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
