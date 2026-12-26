import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Archive,
  Copy,
  MessageCircle,
  MessageSquare,
  Mic,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  User,
  WifiOff,
} from "lucide-react";
import { BottomNav } from "../components/BottomNav";
import { InstallBanner } from "../components/InstallBanner";
import { SwipeableArchivedQuote } from "../components/SwipeableArchivedQuote";
import { computeTaxTotals, formatMoneyCents } from "../domain/money";
import {
  daysSinceSent,
  displayQuoteSubtitle,
  displayQuoteTitle,
  frozenCustomerQuote,
  frozenQuoteError,
  frozenTotalLabel,
  isFrozenStatus,
  needsFollowUp,
  quoteShareError,
  quoteTotalCents,
} from "../domain/quote-logic";
import { buildFollowUpMessage, buildSmsHref, buildWhatsAppHref } from "../domain/share";
import { useVelaStore } from "../store/use-vela-store";
import type { Quote } from "../types/models";

type FilterTab = "active" | "archived" | "followup";

function StatusBadge({ status }: { status: Quote["status"] }) {
  switch (status) {
    case "draft_local":
    case "draft_queued":
      return (
        <span className="rounded-md bg-vela-accentSoft px-2 py-0.5 text-[11px] font-medium text-vela-accent">
          Draft
        </span>
      );
    case "sent":
      return (
        <span className="rounded-md bg-vela-elevated px-2 py-0.5 text-[11px] font-medium text-vela-muted">
          Sent
        </span>
      );
    case "approved":
      return (
        <span className="rounded-md bg-vela-successSoft px-2 py-0.5 text-[11px] font-medium text-vela-success">
          Approved
        </span>
      );
    case "declined":
      return (
        <span className="rounded-md bg-vela-dangerSoft px-2 py-0.5 text-[11px] font-medium text-vela-danger">
          Declined
        </span>
      );
    case "expired":
      return (
        <span className="rounded-md bg-vela-elevated px-2 py-0.5 text-[11px] font-medium text-vela-dim">
          Expired
        </span>
      );
    case "ai_processing":
      return (
        <span className="animate-pulse rounded-md bg-vela-accentSoft px-2 py-0.5 text-[11px] font-medium text-vela-accent">
          Building…
        </span>
      );
    case "ai_failed":
    case "failed_send":
      return (
        <span className="rounded-md bg-vela-dangerSoft px-2 py-0.5 text-[11px] font-medium text-vela-danger">
          Needs attention
        </span>
      );
    default:
      return null;
  }
}

export function QuotesScreen() {
  const navigate = useNavigate();
  const quotes = useVelaStore((s) => s.quotes);
  const contractor = useVelaStore((s) => s.contractor);
  const demoMode = useVelaStore((s) => s.demoMode);
  const isOnline = useVelaStore((s) => s.isOnline);
  const syncQueue = useVelaStore((s) => s.syncQueue);
  const createManualQuote = useVelaStore((s) => s.createManualQuote);
  const duplicateQuote = useVelaStore((s) => s.duplicateQuote);
  const archiveQuote = useVelaStore((s) => s.archiveQuote);
  const deleteArchivedQuote = useVelaStore((s) => s.deleteArchivedQuote);
  const hardDeleteEmptyDraft = useVelaStore((s) => s.hardDeleteEmptyDraft);
  const snoozeFollowUp = useVelaStore((s) => s.snoozeFollowUp);
  const dismissFollowUp = useVelaStore((s) => s.dismissFollowUp);
  const setToast = useVelaStore((s) => s.setToast);

  const [tab, setTab] = useState<FilterTab>("active");
  const [menuQuoteId, setMenuQuoteId] = useState<string | null>(null);
  const [openSwipeId, setOpenSwipeId] = useState<string | null>(null);
  const [confirmDeleteQuote, setConfirmDeleteQuote] = useState<Quote | null>(null);

  const currency = contractor?.currencyCode ?? "USD";
  const deadLetterCount = syncQueue.filter((i) => i.status === "dead_letter").length;

  const followUpQuotes = useMemo(
    () => quotes.filter((q) => needsFollowUp(q) && !frozenQuoteError(q)),
    [quotes],
  );
  const visibleQuotes = useMemo(() => {
    if (tab === "archived") return quotes.filter((q) => q.isArchived);
    if (tab === "followup") return followUpQuotes;
    return quotes.filter((q) => !q.isArchived);
  }, [quotes, followUpQuotes, tab]);

  function amountLabel(q: Quote) {
    if (isFrozenStatus(q.status)) return frozenTotalLabel(q);
    const subtotal = quoteTotalCents(q.lineItems);
    if (quoteShareError(q.lineItems)) return `Subtotal ${formatMoneyCents(subtotal, currency)}`;
    return formatMoneyCents(computeTaxTotals(subtotal, contractor?.vatPercent ?? 0).totalCents, currency);
  }

  function openQuote(q: Quote) {
    if (q.status === "ai_processing" || q.status === "ai_failed") {
      navigate(`/building/${q.localId}`);
      return;
    }
    if (isFrozenStatus(q.status)) {
      navigate(`/view/${q.localId}`);
      return;
    }
    navigate(`/draft/${q.localId}`);
  }

  async function handleTypeQuote() {
    const draft = await createManualQuote();
    navigate(`/draft/${draft.localId}`);
  }

  async function handleDuplicate(localId: string) {
    setMenuQuoteId(null);
    const copy = await duplicateQuote(localId);
    if (copy) {
      setToast("Duplicated as new draft");
      navigate(`/draft/${copy.localId}`);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col bg-vela-bg pb-[180px] safe-top">
      {/* Demo / Offline top pill */}
      {(demoMode || !isOnline) && (
        <div className="px-4 pt-1 pb-2">
          <div className="flex items-center justify-center gap-2 rounded-full border border-vela-border bg-vela-surface px-3 py-1 text-[11px] text-vela-muted">
            {!isOnline && <WifiOff className="h-3.5 w-3.5 text-vela-warning" />}
            <span>
              {demoMode
                ? `DEMO · example data · ${contractor?.displayName ?? "Vela Plumbing"}`
                : "Offline · changes save on this phone"}
            </span>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="flex items-center justify-between px-5 pt-2 pb-4">
        <h1 className="text-[28px] font-bold tracking-tight text-white">Quotes</h1>
        <button
          type="button"
          onClick={() => navigate("/settings")}
          aria-label="Profile and settings"
          className="relative flex h-11 w-11 items-center justify-center rounded-full bg-vela-card border border-vela-border text-vela-muted hover:text-white active:bg-vela-elevated"
        >
          <User className="h-5 w-5" />
          {deadLetterCount > 0 && (
            <span className="absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full bg-vela-danger" />
          )}
        </button>
      </header>

      {/* Filter pills */}
      <div className="no-scrollbar flex items-center gap-2 px-5 pb-4 overflow-x-auto">
        <button
          type="button"
          onClick={() => {
            setTab("active");
            setOpenSwipeId(null);
            setMenuQuoteId(null);
          }}
          className={`min-h-[36px] shrink-0 rounded-full px-4 text-sm font-semibold transition-colors ${
            tab === "active"
              ? "bg-white text-black"
              : "bg-vela-card text-vela-muted border border-vela-border"
          }`}
        >
          Active
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("archived");
            setOpenSwipeId(null);
            setMenuQuoteId(null);
          }}
          className={`min-h-[36px] shrink-0 rounded-full px-4 text-sm font-semibold transition-colors ${
            tab === "archived"
              ? "bg-white text-black"
              : "bg-vela-card text-vela-muted border border-vela-border"
          }`}
        >
          Archived
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("followup");
            setOpenSwipeId(null);
            setMenuQuoteId(null);
          }}
          className={`min-h-[36px] shrink-0 rounded-full px-4 text-sm font-semibold transition-colors ${
            tab === "followup"
              ? "bg-vela-warning text-black"
              : followUpQuotes.length > 0
                ? "bg-vela-warningSoft text-vela-warning border border-vela-warning/30"
                : "bg-vela-card text-vela-muted border border-vela-border"
          }`}
        >
          {followUpQuotes.length > 0
            ? `${followUpQuotes.length} need follow-up`
            : "Follow-ups"}
        </button>
      </div>

      {/* Add to Home Screen helper (auto-hides in standalone PWA mode) */}
      {tab === "active" && <InstallBanner />}

      {/* Quotes list */}
      <main className="flex-1 space-y-2.5 px-4">
        {tab === "archived" && visibleQuotes.length > 0 && (
          <p className="px-1 pb-0.5 text-xs text-vela-dim">
            Swipe left on a quote to delete permanently.
          </p>
        )}
        {visibleQuotes.length === 0 ? (
          <div className="mt-10 rounded-card border border-dashed border-vela-border bg-vela-surface/60 px-6 py-10 text-center">
            <p className="text-base font-semibold text-white">
              {tab === "archived"
                ? "No archived quotes"
                : tab === "followup"
                  ? "No follow-ups needed"
                  : "No quotes yet"}
            </p>
            <p className="mt-1.5 text-sm text-vela-muted">
              {tab === "active"
                ? "Tap Record a quote below and describe the job out loud."
                : tab === "followup"
                  ? "Sent quotes waiting 3+ days without an answer appear here."
                  : "Archived quotes stay here and can be restored anytime."}
            </p>
          </div>
        ) : (
          visibleQuotes.map((q) => {
            const sentDays = daysSinceSent(q);
            const snapshot = frozenCustomerQuote(q);
            const canHardDelete =
              !q.serverId && q.status === "draft_local" && q.lineItems.length === 0;
            const isMenuOpen = menuQuoteId === q.localId;

            const card = (
              <div
                className="rounded-card border border-vela-border bg-vela-card transition-colors active:bg-vela-elevated"
              >
                <div className="flex items-start justify-between gap-3 p-4">
                  <button
                    type="button"
                    onClick={() => openQuote(q)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-[16px] font-semibold text-white">
                      {displayQuoteTitle(q)}
                    </div>
                    <div className="mt-0.5 truncate text-[13px] text-vela-muted">
                      {tab === "followup" && sentDays != null
                        ? `Sent ${sentDays} ${sentDays === 1 ? "day" : "days"} ago`
                        : displayQuoteSubtitle(q)}
                    </div>
                  </button>

                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() => openQuote(q)}
                      className="flex flex-col items-end gap-1 text-right"
                    >
                      <span className="text-[16px] font-bold text-white tabular-nums">
                        {amountLabel(q)}
                      </span>
                      <StatusBadge status={q.status} />
                    </button>

                    {tab !== "followup" && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpenSwipeId(null);
                          setMenuQuoteId(isMenuOpen ? null : q.localId);
                        }}
                        aria-label="Quote actions"
                        className="flex h-8 w-8 items-center justify-center rounded-full text-vela-muted hover:bg-vela-elevated hover:text-white"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Follow-up actions */}
                {tab === "followup" && snapshot && (
                  <div className="space-y-2 border-t border-vela-border px-4 py-3">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const msg = buildFollowUpMessage(q, contractor, q.approvalUrl ?? null);
                          window.location.href = buildSmsHref(snapshot.customerPhone, msg);
                          void snoozeFollowUp(q.localId);
                          setToast("Follow-up opened · snoozed 3 days");
                        }}
                        className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl bg-vela-accent px-3 text-xs font-semibold text-black active:opacity-90"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        Text follow-up
                      </button>
                      <a
                        href={buildWhatsAppHref(
                          snapshot.customerPhone,
                          buildFollowUpMessage(q, contractor, q.approvalUrl ?? null),
                          snapshot.countryCode,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          void snoozeFollowUp(q.localId);
                          setToast("WhatsApp opened · snoozed 3 days");
                        }}
                        className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl border border-vela-success/35 bg-vela-successSoft px-3 text-xs font-semibold text-vela-success active:opacity-90"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          void snoozeFollowUp(q.localId);
                          setToast("Snoozed for 3 days");
                        }}
                        className="rounded-lg px-2 py-1 text-xs font-medium text-vela-muted hover:text-white"
                      >
                        Snooze 3 days
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void dismissFollowUp(q.localId);
                          setToast("Follow-up dismissed");
                        }}
                        className="rounded-lg px-2 py-1 text-xs font-medium text-vela-dim hover:text-white"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}

                {/* Quick action bar */}
                {isMenuOpen && (
                  <div className="flex items-center gap-2 border-t border-vela-border px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => void handleDuplicate(q.localId)}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-vela-elevated py-2 text-xs font-medium text-white"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuQuoteId(null);
                        void archiveQuote(q.localId, !q.isArchived);
                        setToast(q.isArchived ? "Restored to Active" : "Quote archived");
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-vela-elevated py-2 text-xs font-medium text-white"
                    >
                      {q.isArchived ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" /> Unarchive
                        </>
                      ) : (
                        <>
                          <Archive className="h-3.5 w-3.5" /> Archive
                        </>
                      )}
                    </button>
                    {q.isArchived ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuQuoteId(null);
                          setConfirmDeleteQuote(q);
                        }}
                        aria-label="Delete quote permanently"
                        className="flex items-center justify-center gap-1 rounded-xl bg-vela-dangerSoft px-3 py-2 text-xs font-medium text-vela-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      canHardDelete && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuQuoteId(null);
                            void hardDeleteEmptyDraft(q.localId);
                            setToast("Empty draft deleted");
                          }}
                          className="flex items-center justify-center gap-1 rounded-xl bg-vela-dangerSoft px-3 py-2 text-xs font-medium text-vela-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            );

            if (tab === "archived") {
              return (
                <SwipeableArchivedQuote
                  key={q.localId}
                  isOpen={openSwipeId === q.localId}
                  onOpenChange={(open) => {
                    setMenuQuoteId(null);
                    setOpenSwipeId(open ? q.localId : null);
                  }}
                  onRequestDelete={() => setConfirmDeleteQuote(q)}
                >
                  {card}
                </SwipeableArchivedQuote>
              );
            }

            return <div key={q.localId}>{card}</div>;
          })
        )}
      </main>

      {/* Bottom Record CTA dock (Active tab only, matching mockup) */}
      {tab === "active" && (
        <div className="fixed bottom-[64px] left-0 right-0 z-20 bg-gradient-to-t from-vela-bg via-vela-bg/95 to-transparent pt-5 pb-3">
          <div className="vela-container px-4">
            <button
              type="button"
              onClick={() => navigate("/record")}
              className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-vela-accent text-[16px] font-semibold text-black shadow-lg shadow-vela-accent/20 active:scale-[0.99] transition-transform"
            >
              <Mic className="h-5 w-5" strokeWidth={2.2} />
              Record a quote
            </button>
            <button
              type="button"
              onClick={() => void handleTypeQuote()}
              className="mt-2 w-full py-1.5 text-center text-xs font-medium text-vela-muted hover:text-white"
            >
              or type a quote
            </button>
          </div>
        </div>
      )}

      {/* Permanent delete confirmation bottom sheet */}
      {confirmDeleteQuote && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-[2px]"
          onClick={() => setConfirmDeleteQuote(null)}
        >
          <div
            className="w-full max-w-[460px] rounded-t-sheet border-t border-vela-border bg-vela-surface px-5 pt-4 pb-6 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-vela-borderStrong" />
            <h2 className="text-[18px] font-bold text-white">Delete archived quote?</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-vela-muted">
              <span className="font-semibold text-white">
                {displayQuoteTitle(confirmDeleteQuote)}
              </span>{" "}
              ({amountLabel(confirmDeleteQuote)}) will be permanently
              removed along with its line items. This can’t be undone.
            </p>
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmDeleteQuote(null)}
                className="flex-1 min-h-[50px] rounded-2xl border border-vela-border bg-vela-card text-sm font-semibold text-white active:bg-vela-elevated"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmDeleteQuote;
                  setConfirmDeleteQuote(null);
                  setOpenSwipeId(null);
                  void deleteArchivedQuote(target.localId);
                  setToast("Quote deleted permanently");
                }}
                className="flex-1 min-h-[50px] rounded-2xl bg-vela-danger text-sm font-semibold text-white active:opacity-90"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <BottomNav />
    </div>
  );
}
