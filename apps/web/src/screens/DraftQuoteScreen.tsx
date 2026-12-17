import { useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle,
  Archive,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  MoreHorizontal,
  Plus,
  Send,
  X,
} from "lucide-react";
import { LineItemEditSheet } from "../components/LineItemEditSheet";
import { SavedAudioPlayer } from "../components/SavedAudioPlayer";
import { formatMoneyCents, formatQuantity, unitShortLabel } from "../domain/money";
import {
  confidenceTier,
  countLinesToCheck,
  countUnpricedLines,
  displayQuoteSubtitle,
  displayQuoteTitle,
  isLineUnpriced,
  lineTotalCents,
  quoteTotalCents,
  roomTotalCents,
} from "../domain/quote-logic";
import { useVelaStore } from "../store/use-vela-store";
import type { Quote, QuoteLineItem, QuoteRoom } from "../types/models";

export function DraftQuoteScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const quote = useVelaStore((s) => s.quotes.find((q) => q.localId === id));
  const contractor = useVelaStore((s) => s.contractor);
  const catalog = useVelaStore((s) => s.catalog);
  const demoMode = useVelaStore((s) => s.demoMode);
  const saveQuoteDraft = useVelaStore((s) => s.saveQuoteDraft);
  const duplicateQuote = useVelaStore((s) => s.duplicateQuote);
  const archiveQuote = useVelaStore((s) => s.archiveQuote);
  const attachLocalPhoto = useVelaStore((s) => s.attachLocalPhoto);
  const removeQuotePhoto = useVelaStore((s) => s.removeQuotePhoto);
  const setToast = useVelaStore((s) => s.setToast);

  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [showHeaderSheet, setShowHeaderSheet] = useState(false);
  const [showAddLineSheet, setShowAddLineSheet] = useState(false);
  const [showOverflow, setShowOverflow] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [newRoomInput, setNewRoomInput] = useState("");
  const [newLineName, setNewLineName] = useState("");
  const [newLineRoomId, setNewLineRoomId] = useState<string | null>(null);

  const lineRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const jobPhotoRef = useRef<HTMLInputElement | null>(null);
  const importPhotoRef = useRef<HTMLInputElement | null>(null);

  const currency = contractor?.currencyCode ?? "USD";

  // Header sheet state
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editJobTitle, setEditJobTitle] = useState("");
  const [editPhone, setEditPhone] = useState("");

  const activeCatalog = useMemo(() => catalog.filter((c) => !c.isArchived), [catalog]);

  if (!quote) {
    return (
      <div className="vela-shell flex min-h-dvh flex-col items-center justify-center bg-vela-bg px-6 text-center">
        <p className="text-base font-semibold text-white">Quote not found</p>
        <button
          type="button"
          onClick={() => navigate("/", { replace: true })}
          className="mt-4 rounded-2xl bg-vela-card px-5 py-3 text-sm font-semibold text-white border border-vela-border"
        >
          Back to quotes
        </button>
      </div>
    );
  }

  const currentQuote: Quote = quote;
  const totalCents = quoteTotalCents(currentQuote.lineItems);
  const unpricedCount = countUnpricedLines(currentQuote.lineItems);
  const toCheckCount = countLinesToCheck(currentQuote.lineItems);
  const editingLine = currentQuote.lineItems.find((l) => l.clientId === editingLineId) ?? null;

  // Group lines into room sections + optional ungrouped section
  const ungroupedLines = currentQuote.lineItems.filter(
    (l) => !l.roomId || !currentQuote.rooms.some((r) => r.id === l.roomId),
  );
  const sections: Array<{ room: QuoteRoom | null; lines: QuoteLineItem[]; subtotal: number }> = [];
  for (const room of currentQuote.rooms) {
    const lines = currentQuote.lineItems.filter((l) => l.roomId === room.id);
    sections.push({
      room,
      lines,
      subtotal: roomTotalCents(currentQuote.lineItems, room.id),
    });
  }
  if (ungroupedLines.length > 0 || sections.length === 0) {
    sections.push({
      room: null,
      lines: ungroupedLines,
      subtotal: roomTotalCents(currentQuote.lineItems, null),
    });
  }

  function persist(next: Quote, learned?: QuoteLineItem[]) {
    void saveQuoteDraft(next, learned);
  }

  function openHeaderEditor() {
    setEditCustomerName(currentQuote.customerName ?? "");
    setEditJobTitle(currentQuote.jobTitle ?? "");
    setEditPhone(currentQuote.customerPhone ?? "");
    setShowHeaderSheet(true);
  }

  function handleSaveHeader() {
    persist({
      ...currentQuote,
      customerName: editCustomerName.trim() || null,
      jobTitle: editJobTitle.trim() || null,
      customerPhone: editPhone.trim() || null,
    });
    setShowHeaderSheet(false);
  }

  function handleSaveLine(updated: QuoteLineItem, priceChanged: boolean) {
    const nextLines = currentQuote.lineItems.map((l) =>
      l.clientId === updated.clientId ? updated : l,
    );
    persist(
      { ...currentQuote, lineItems: nextLines },
      priceChanged ? [updated] : undefined,
    );
    setEditingLineId(null);
  }

  function handleRemoveLine(lineClientId: string) {
    const target = currentQuote.lineItems.find((l) => l.clientId === lineClientId);
    let nextLines = currentQuote.lineItems.filter((l) => l.clientId !== lineClientId);
    // Dissolve incomplete alternate pair cleanly
    if (target?.optionGroupId) {
      nextLines = nextLines.map((l) =>
        l.optionGroupId === target.optionGroupId
          ? { ...l, optionGroupId: null, optionRole: null }
          : l,
      );
    }
    persist({ ...currentQuote, lineItems: nextLines });
    setEditingLineId(null);
  }

  function handleAddAlternate(baseLine: QuoteLineItem) {
    const groupId = baseLine.optionGroupId ?? crypto.randomUUID();
    const altId = crypto.randomUUID();
    const altLine: QuoteLineItem = {
      id: altId,
      clientId: altId,
      name: `${baseLine.name} (Option B)`,
      quantity: baseLine.quantity,
      unitPriceCents: null,
      unit: baseLine.unit,
      confidence: 1,
      catalogItemId: null,
      privateNote: null,
      priceSource: "unknown",
      quantitySource: "typed",
      optionGroupId: groupId,
      optionRole: "alt",
      roomId: baseLine.roomId,
    };
    const nextLines: QuoteLineItem[] = [];
    for (const l of currentQuote.lineItems) {
      if (l.clientId === baseLine.clientId) {
        nextLines.push({ ...baseLine, optionGroupId: groupId, optionRole: "base" });
        nextLines.push(altLine);
      } else {
        nextLines.push(l);
      }
    }
    persist({ ...currentQuote, lineItems: nextLines });
    setEditingLineId(altId);
  }

  function handleSwapAlternate(altLine: QuoteLineItem) {
    if (!altLine.optionGroupId) return;
    const nextLines = currentQuote.lineItems.map((l) => {
      if (l.optionGroupId !== altLine.optionGroupId) return l;
      return {
        ...l,
        optionRole: (l.clientId === altLine.clientId ? "base" : "alt") as "base" | "alt",
      };
    });
    persist({ ...currentQuote, lineItems: nextLines });
  }

  function handleCreateRoom(name: string): QuoteRoom {
    const room: QuoteRoom = { id: crypto.randomUUID(), name, privateNote: null };
    persist({ ...currentQuote, rooms: [...currentQuote.rooms, room] });
    return room;
  }

  function handleRemoveRoom(roomId: string) {
    const nextRooms = currentQuote.rooms.filter((r) => r.id !== roomId);
    const nextLines = currentQuote.lineItems.map((l) =>
      l.roomId === roomId ? { ...l, roomId: null } : l,
    );
    persist({ ...currentQuote, rooms: nextRooms, lineItems: nextLines });
  }

  function addNewLine(item: {
    name: string;
    unit: string;
    unitPriceCents: number | null;
    catalogItemId?: string | null;
    priceSource?: QuoteLineItem["priceSource"];
  }) {
    const cid = crypto.randomUUID();
    const created: QuoteLineItem = {
      id: cid,
      clientId: cid,
      name: item.name.trim(),
      quantity: 1,
      unitPriceCents: item.unitPriceCents,
      unit: item.unit,
      confidence: 1,
      catalogItemId: item.catalogItemId ?? null,
      privateNote: null,
      priceSource: item.priceSource ?? (item.unitPriceCents ? "catalog" : "unknown"),
      quantitySource: "typed",
      optionGroupId: null,
      optionRole: null,
      roomId: newLineRoomId ?? currentQuote.rooms[0]?.id ?? null,
    };
    persist({ ...currentQuote, lineItems: [...currentQuote.lineItems, created] });
    setShowAddLineSheet(false);
    setNewLineName("");
    if (!item.unitPriceCents) {
      setEditingLineId(cid);
    }
  }

  function handleImportFromPhoto(file: File) {
    const stem = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    const cid = crypto.randomUUID();
    const created: QuoteLineItem = {
      id: cid,
      clientId: cid,
      name: stem || "Imported item",
      quantity: 1,
      unitPriceCents: null,
      unit: "each",
      confidence: 1,
      catalogItemId: null,
      privateNote: null,
      priceSource: "unknown",
      quantitySource: "typed",
      optionGroupId: null,
      optionRole: null,
      roomId: currentQuote.rooms[0]?.id ?? null,
    };
    persist({ ...currentQuote, lineItems: [...currentQuote.lineItems, created] });
    void attachLocalPhoto(currentQuote.localId, file, { lineClientId: cid });
    setEditingLineId(cid);
  }

  function scrollToFirstCheckLine() {
    const flagged = currentQuote.lineItems.find(
      (l) => l.optionRole !== "alt" && confidenceTier(l.confidence) !== "clean",
    );
    if (!flagged) return;
    const el = lineRefs.current[flagged.clientId];
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    setEditingLineId(flagged.clientId);
  }

  function openFirstMissingPrice() {
    const unpriced = currentQuote.lineItems.find(
      (l) => l.optionRole !== "alt" && isLineUnpriced(l),
    );
    if (!unpriced) return;
    const el = lineRefs.current[unpriced.clientId];
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    setEditingLineId(unpriced.clientId);
  }

  function goToSend() {
    if (currentQuote.lineItems.filter((l) => l.optionRole !== "alt").length === 0) {
      setToast("Add at least one item before sending");
      return;
    }
    navigate(`/send/${currentQuote.localId}`);
  }

  const jobPhotos = currentQuote.photos.filter((p) => !p.lineClientId);
  const customerLineCount = currentQuote.lineItems.filter((l) => l.optionRole !== "alt").length;
  const roomCount = currentQuote.rooms.length;

  return (
    <div className="vela-shell flex min-h-dvh flex-col bg-vela-bg pb-[210px] safe-top">
      {demoMode && (
        <div className="px-4 pt-1 pb-1">
          <div className="flex items-center justify-center rounded-full border border-vela-border bg-vela-surface px-3 py-1 text-[11px] text-vela-muted">
            DEMO · example data · {contractor?.displayName ?? "Vela Plumbing"}
          </div>
        </div>
      )}

      {/* Header matching Mockup Screens 4 & 5 */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 bg-vela-bg/95 px-4 py-3 backdrop-blur-md">
        <button
          type="button"
          onClick={() => navigate("/")}
          aria-label="Back to quotes"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-vela-card border border-vela-border text-white active:bg-vela-elevated"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={openHeaderEditor}
          className="min-w-0 flex-1 rounded-xl px-2 py-1 text-center hover:bg-vela-surface"
        >
          <div className="truncate text-[17px] font-bold text-white">
            {currentQuote.customerName?.trim() || displayQuoteTitle(currentQuote)}
          </div>
          <div className="truncate text-[12px] text-vela-muted">
            {currentQuote.jobTitle?.trim() ||
              (currentQuote.customerName ? "Tap to add job title" : displayQuoteSubtitle(currentQuote))}
          </div>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setShowOverflow(!showOverflow)}
            aria-label="More quote options"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-vela-card border border-vela-border text-white active:bg-vela-elevated"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>

          {showOverflow && (
            <div className="absolute right-0 mt-2 w-52 overflow-hidden rounded-2xl border border-vela-border bg-vela-surface shadow-xl z-40">
              <button
                type="button"
                onClick={() => {
                  setShowOverflow(false);
                  openHeaderEditor();
                }}
                className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm text-white hover:bg-vela-elevated"
              >
                <FileText className="h-4 w-4 text-vela-muted" />
                Edit customer & title
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOverflow(false);
                  importPhotoRef.current?.click();
                }}
                className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm text-white hover:bg-vela-elevated"
              >
                <Camera className="h-4 w-4 text-vela-muted" />
                Import line from photo
              </button>
              <button
                type="button"
                onClick={async () => {
                  setShowOverflow(false);
                  const copy = await duplicateQuote(currentQuote.localId);
                  if (copy) {
                    setToast("Duplicated as new draft");
                    navigate(`/draft/${copy.localId}`);
                  }
                }}
                className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-sm text-white hover:bg-vela-elevated"
              >
                <Copy className="h-4 w-4 text-vela-muted" />
                Duplicate quote
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOverflow(false);
                  void archiveQuote(currentQuote.localId, true);
                  setToast("Quote archived");
                  navigate("/", { replace: true });
                }}
                className="flex w-full items-center gap-2.5 border-t border-vela-border px-4 py-3 text-left text-sm text-vela-danger hover:bg-vela-elevated"
              >
                <Archive className="h-4 w-4" />
                Archive quote
              </button>
            </div>
          )}
        </div>
      </header>

      <input
        ref={importPhotoRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImportFromPhoto(f);
          e.target.value = "";
        }}
      />

      {/* Saved audio playback when editing an ai_failed quote manually */}
      {currentQuote.status === "ai_failed" && (
        <div className="mx-4 mb-3">
          <SavedAudioPlayer
            quoteLocalId={currentQuote.localId}
            label="Play recording while you enter lines"
          />
        </div>
      )}

      {/* SYNC-05 Review before sending banner */}
      {currentQuote.needsReviewConflict && (
        <div className="mx-4 mb-3 flex items-start gap-2.5 rounded-2xl border border-vela-warning/40 bg-vela-warningSoft px-4 py-3 text-xs text-vela-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <span className="font-semibold">Review before sending:</span> This quote was updated
            on another device. Double-check the lines below before sending.
          </div>
        </div>
      )}

      {/* Room sections & Line item cards */}
      <main className="flex-1 space-y-5 px-4 pt-2">
        {sections.map((section, sIdx) => (
          <section key={section.room?.id ?? `ungrouped-${sIdx}`}>
            {(section.room || (currentQuote.rooms.length > 0 && section.lines.length > 0)) && (
              <div className="mb-2.5 flex items-center justify-between px-1">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-vela-muted">
                  {section.room ? section.room.name : "Other items"}
                </span>
                <span className="text-[13px] font-medium text-vela-muted tabular-nums">
                  {formatMoneyCents(section.subtotal, currency)}
                </span>
              </div>
            )}

            <div className="space-y-2.5">
              {section.lines.map((line) => {
                const unpriced = isLineUnpriced(line);
                const tier = confidenceTier(line.confidence);
                const unitLbl = unitShortLabel(line.unit);
                const qtyDisplay = unitLbl
                  ? `${formatQuantity(line.quantity)} ${unitLbl}`
                  : formatQuantity(line.quantity);
                const isAlt = line.optionRole === "alt";
                const linePhotoCount = currentQuote.photos.filter(
                  (p) => p.lineClientId === line.clientId,
                ).length;

                return (
                  <div
                    key={line.clientId}
                    ref={(el) => {
                      lineRefs.current[line.clientId] = el;
                    }}
                    className={`relative overflow-hidden rounded-card border transition-colors ${
                      unpriced && !isAlt
                        ? "border-vela-accent/70 bg-vela-card"
                        : isAlt
                          ? "border-dashed border-vela-borderStrong bg-vela-surface/70 ml-4"
                          : "border-vela-border bg-vela-card"
                    }`}
                  >
                    {/* Orange left accent bar on unpriced items (Mockup Screen 5) */}
                    {unpriced && !isAlt && (
                      <div className="absolute top-0 bottom-0 left-0 w-1.5 bg-vela-accent" />
                    )}

                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setEditingLineId(line.clientId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") setEditingLineId(line.clientId);
                      }}
                      className={`flex min-h-[72px] w-full items-center justify-between gap-3 py-3.5 pr-4 text-left cursor-pointer active:bg-vela-elevated ${
                        unpriced && !isAlt ? "pl-5" : "pl-4"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[16px] font-semibold leading-snug text-white">
                            {line.name}
                          </span>
                          {isAlt && (
                            <span className="rounded bg-vela-elevated px-1.5 py-0.5 text-[10px] font-medium text-vela-muted">
                              Alt
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-vela-muted">
                          <span className="tabular-nums">
                            {unpriced
                              ? `${qtyDisplay} × no price yet`
                              : `${qtyDisplay} × ${formatMoneyCents(line.unitPriceCents, currency)}`}
                          </span>

                          {tier === "review" && !unpriced && (
                            <span className="rounded-md bg-vela-warningSoft px-2 py-0.5 text-[11px] font-semibold text-vela-warning">
                              Check qty
                            </span>
                          )}
                          {tier === "needs_input" && !unpriced && (
                            <span className="rounded-md bg-vela-dangerSoft px-2 py-0.5 text-[11px] font-semibold text-vela-danger">
                              Needs input
                            </span>
                          )}
                          {line.privateNote && (
                            <span className="text-[11px] text-vela-dim">· Note</span>
                          )}
                          {linePhotoCount > 0 && (
                            <span className="text-[11px] text-vela-dim">
                              · {linePhotoCount} photo{linePhotoCount > 1 ? "s" : ""}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {unpriced && !isAlt ? (
                          <span className="rounded-full border border-vela-accent bg-vela-accentSoft px-3.5 py-1.5 text-xs font-semibold text-vela-accent">
                            Add price
                          </span>
                        ) : (
                          <>
                            <span className="text-[16px] font-bold text-white tabular-nums">
                              {unpriced
                                ? "TBD"
                                : formatMoneyCents(lineTotalCents(line), currency)}
                            </span>
                            <ChevronRight className="h-4 w-4 text-vela-dim" />
                          </>
                        )}
                      </div>
                    </div>

                    {isAlt && (
                      <div className="flex items-center justify-between border-t border-vela-border px-4 py-2 text-xs">
                        <span className="text-vela-dim">Excluded from total</span>
                        <button
                          type="button"
                          onClick={() => handleSwapAlternate(line)}
                          className="font-semibold text-vela-accent"
                        >
                          Use for total
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}

        {/* Dashed + Add line button (Mockup Screen 4) */}
        <button
          type="button"
          onClick={() => setShowAddLineSheet(true)}
          className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-card border border-dashed border-vela-borderStrong bg-vela-surface/40 text-sm font-semibold text-vela-muted hover:text-white active:bg-vela-card"
        >
          <Plus className="h-4 w-4" />
          Add line
        </button>

        {/* Quiet collapsible Quote-level Rooms, Assumptions, Exclusions, Private Notes & Photos */}
        <div className="rounded-card border border-vela-border bg-vela-surface overflow-hidden">
          <button
            type="button"
            onClick={() => setShowDetails(!showDetails)}
            className="flex min-h-[50px] w-full items-center justify-between px-4 text-sm font-medium text-vela-muted"
          >
            <span>Rooms, assumptions & job notes</span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${showDetails ? "rotate-180" : ""}`}
            />
          </button>

          {showDetails && (
            <div className="space-y-4 border-t border-vela-border p-4">
              {/* Rooms management */}
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  Rooms / zones
                </label>
                <div className="flex flex-wrap gap-2 mb-2">
                  {currentQuote.rooms.map((r) => (
                    <span
                      key={r.id}
                      className="inline-flex items-center gap-1.5 rounded-full bg-vela-card border border-vela-border px-3 py-1 text-xs text-white"
                    >
                      {r.name}
                      <button
                        type="button"
                        onClick={() => handleRemoveRoom(r.id)}
                        aria-label={`Remove ${r.name}`}
                        className="text-vela-dim hover:text-vela-danger"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newRoomInput}
                    onChange={(e) => setNewRoomInput(e.target.value)}
                    placeholder="Add room (e.g. Basement)"
                    className="flex-1 rounded-xl border border-vela-border bg-vela-card px-3 py-2 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newRoomInput.trim()) return;
                      handleCreateRoom(newRoomInput.trim());
                      setNewRoomInput("");
                    }}
                    className="rounded-xl bg-vela-elevated px-3.5 py-2 text-xs font-semibold text-white"
                  >
                    + Room
                  </button>
                </div>
              </div>

              {/* Assumptions (client_sentence) */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  Assumptions (shown on customer quote)
                </label>
                <textarea
                  rows={2}
                  value={currentQuote.clientSentence ?? ""}
                  onChange={(e) =>
                    persist({
                      ...currentQuote,
                      clientSentence: e.target.value || null,
                    })
                  }
                  placeholder="Leave blank if none"
                  className="w-full rounded-xl border border-vela-border bg-vela-card p-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>

              {/* Exclusions */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  Not included (shown on customer quote)
                </label>
                <textarea
                  rows={2}
                  value={currentQuote.exclusions ?? ""}
                  onChange={(e) =>
                    persist({
                      ...currentQuote,
                      exclusions: e.target.value || null,
                    })
                  }
                  placeholder="e.g. Drywall patching or permits"
                  className="w-full rounded-xl border border-vela-border bg-vela-card p-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>

              {/* Job-level private note */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  Private job note (internal only — never sent)
                </label>
                <textarea
                  rows={2}
                  value={currentQuote.privateNote ?? ""}
                  onChange={(e) =>
                    persist({
                      ...currentQuote,
                      privateNote: e.target.value || null,
                    })
                  }
                  placeholder="Visible only to you"
                  className="w-full rounded-xl border border-vela-border bg-vela-card p-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>

              {/* Job-level photos */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-vela-muted">
                    Job photos (internal only)
                  </span>
                  <button
                    type="button"
                    onClick={() => jobPhotoRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-full bg-vela-card border border-vela-border px-3 py-1 text-xs font-semibold text-white"
                  >
                    <Camera className="h-3.5 w-3.5" /> Add photo
                  </button>
                </div>
                <input
                  ref={jobPhotoRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void attachLocalPhoto(currentQuote.localId, f, {});
                    e.target.value = "";
                  }}
                />
                {jobPhotos.length === 0 ? (
                  <p className="text-xs text-vela-dim">No photos attached</p>
                ) : (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {jobPhotos.map((p) => (
                      <div
                        key={p.clientId}
                        className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-vela-border bg-vela-card"
                      >
                        {p.localDataUrl ? (
                          <img
                            src={p.localDataUrl}
                            alt="Job photo"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center text-[10px] text-vela-muted">
                            On server
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void removeQuotePhoto(currentQuote.localId, p.clientId)}
                          className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Sticky Bottom Total + Primary Action Sheet (Mockup Screens 4 & 5) */}
      <div className="fixed bottom-0 left-0 right-0 z-30">
        <div className="vela-container rounded-t-sheet border-t border-vela-border bg-vela-surface/95 px-5 pt-4 pb-5 backdrop-blur-md shadow-[0_-12px_32px_rgba(0,0,0,0.65)] safe-bottom">
          <div className="mb-3.5 flex items-end justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
                Total
              </div>
              <div className="text-[28px] font-extrabold leading-tight tracking-tight text-white tabular-nums">
                {formatMoneyCents(totalCents, currency)}
              </div>
            </div>

            <div className="text-right text-xs">
              {unpricedCount > 0 ? (
                <div className="text-vela-muted">
                  So far · {unpricedCount} {unpricedCount === 1 ? "line has" : "lines have"} no
                  price yet
                </div>
              ) : (
                <div className="text-vela-muted">
                  {roomCount > 0 ? `${roomCount} room${roomCount > 1 ? "s" : ""} · ` : ""}
                  {customerLineCount} line{customerLineCount === 1 ? "" : "s"}
                </div>
              )}

              {toCheckCount > 0 && unpricedCount === 0 && (
                <button
                  type="button"
                  onClick={scrollToFirstCheckLine}
                  className="mt-0.5 font-semibold text-vela-warning hover:underline"
                >
                  {toCheckCount} {toCheckCount === 1 ? "line" : "lines"} to check
                </button>
              )}
            </div>
          </div>

          {unpricedCount > 0 ? (
            <>
              <button
                type="button"
                onClick={openFirstMissingPrice}
                className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-vela-accent text-[16px] font-semibold text-black active:scale-[0.99] transition-transform"
              >
                <Plus className="h-5 w-5" strokeWidth={2.4} />
                Add the missing price
              </button>
              <button
                type="button"
                onClick={goToSend}
                className="mt-2 w-full py-1.5 text-center text-xs font-medium text-vela-muted hover:text-white"
              >
                Send without it
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={goToSend}
              className="flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-vela-accent text-[16px] font-semibold text-black active:scale-[0.99] transition-transform"
            >
              <Send className="h-4 w-4" strokeWidth={2.3} />
              Send quote
            </button>
          )}
        </div>
      </div>

      {/* Slide-up Line Item Edit Sheet */}
      {editingLine && (
        <LineItemEditSheet
          line={editingLine}
          rooms={currentQuote.rooms}
          photos={currentQuote.photos}
          contractor={contractor}
          hasAlternate={Boolean(editingLine.optionGroupId)}
          onSave={handleSaveLine}
          onRemove={handleRemoveLine}
          onAddAlternate={handleAddAlternate}
          onCreateRoom={handleCreateRoom}
          onAttachPhoto={(file, lineClientId) =>
            void attachLocalPhoto(currentQuote.localId, file, { lineClientId })
          }
          onRemovePhoto={(cid) => void removeQuotePhoto(currentQuote.localId, cid)}
          onClose={() => setEditingLineId(null)}
        />
      )}

      {/* Customer & Job Header Edit Sheet */}
      {showHeaderSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75"
          onClick={() => setShowHeaderSheet(false)}
        >
          <div
            className="w-full max-w-[460px] rounded-t-sheet border-t border-vela-border bg-vela-surface p-5 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">Customer & job details</h2>
              <button
                type="button"
                onClick={() => setShowHeaderSheet(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-vela-card text-vela-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                  Customer name
                </label>
                <input
                  type="text"
                  value={editCustomerName}
                  onChange={(e) => setEditCustomerName(e.target.value)}
                  placeholder="e.g. Maria Alvarez"
                  className="w-full rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                  Job title
                </label>
                <input
                  type="text"
                  value={editJobTitle}
                  onChange={(e) => setEditJobTitle(e.target.value)}
                  placeholder="e.g. Kitchen + bath rough-in"
                  className="w-full rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                  Customer phone (optional)
                </label>
                <input
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="(555) 013-2044"
                  className="w-full rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-base text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleSaveHeader}
                className="mt-2 flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-vela-accent text-base font-semibold text-black"
              >
                Save details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Line Sheet (Custom or pick from Catalog) */}
      {showAddLineSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75"
          onClick={() => setShowAddLineSheet(false)}
        >
          <div
            className="w-full max-w-[460px] max-h-[85dvh] overflow-y-auto rounded-t-sheet border-t border-vela-border bg-vela-surface p-5 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">Add a line item</h2>
              <button
                type="button"
                onClick={() => setShowAddLineSheet(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-vela-card text-vela-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {currentQuote.rooms.length > 0 && (
              <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setNewLineRoomId(null)}
                  className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                    newLineRoomId === null ? "bg-white text-black" : "bg-vela-card text-vela-muted"
                  }`}
                >
                  Ungrouped
                </button>
                {currentQuote.rooms.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setNewLineRoomId(r.id)}
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ${
                      newLineRoomId === r.id
                        ? "bg-white text-black"
                        : "bg-vela-card text-vela-muted"
                    }`}
                  >
                    {r.name}
                  </button>
                ))}
              </div>
            )}

            <div className="flex gap-2">
              <input
                type="text"
                value={newLineName}
                onChange={(e) => setNewLineName(e.target.value)}
                placeholder="Type item name (e.g. Copper pipe)"
                className="flex-1 rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={!newLineName.trim()}
                onClick={() =>
                  addNewLine({
                    name: newLineName,
                    unit: "each",
                    unitPriceCents: null,
                    priceSource: "unknown",
                  })
                }
                className="rounded-xl bg-vela-accent px-4 py-3 text-sm font-semibold text-black disabled:opacity-40"
              >
                Add
              </button>
            </div>

            {activeCatalog.length > 0 && (
              <div className="mt-5">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                  From your catalog
                </p>
                <div className="space-y-2">
                  {activeCatalog.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        addNewLine({
                          name: item.name,
                          unit: item.unit,
                          unitPriceCents: item.unitPriceCents,
                          catalogItemId: item.serverId ?? item.id,
                          priceSource: "catalog",
                        })
                      }
                      className="flex w-full items-center justify-between rounded-2xl border border-vela-border bg-vela-card px-4 py-3 text-left active:bg-vela-elevated"
                    >
                      <div>
                        <div className="text-sm font-semibold text-white">{item.name}</div>
                        <div className="text-xs text-vela-muted">{item.unit}</div>
                      </div>
                      <span className="text-sm font-bold text-white tabular-nums">
                        {formatMoneyCents(item.unitPriceCents, currency)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
