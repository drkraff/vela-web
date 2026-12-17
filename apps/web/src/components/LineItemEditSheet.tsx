import { useRef, useState } from "react";
import {
  Calculator,
  Camera,
  ChevronRight,
  FileText,
  Home,
  ListPlus,
  Minus,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  centsToInputString,
  computeMaterialSellCents,
  currencySymbol,
  formatMoneyCents,
  formatQuantity,
  parseMoneyInputToCents,
  unitsForSystem,
} from "../domain/money";
import { lineTotalCents, provenanceCaption } from "../domain/quote-logic";
import type {
  ContractorProfile,
  QuoteLineItem,
  QuotePhoto,
  QuoteRoom,
} from "../types/models";

interface LineItemEditSheetProps {
  line: QuoteLineItem;
  rooms: QuoteRoom[];
  photos: QuotePhoto[];
  contractor: ContractorProfile | null;
  hasAlternate: boolean;
  onSave: (updated: QuoteLineItem, priceChanged: boolean) => void;
  onRemove: (lineClientId: string) => void;
  onAddAlternate: (line: QuoteLineItem) => void;
  onCreateRoom: (name: string) => QuoteRoom;
  onAttachPhoto: (file: File, lineClientId: string) => void;
  onRemovePhoto: (photoClientId: string) => void;
  onClose: () => void;
}

export function LineItemEditSheet({
  line,
  rooms,
  photos,
  contractor,
  hasAlternate,
  onSave,
  onRemove,
  onAddAlternate,
  onCreateRoom,
  onAttachPhoto,
  onRemovePhoto,
  onClose,
}: LineItemEditSheetProps) {
  const currency = contractor?.currencyCode ?? "USD";
  const unitSystem = contractor?.unitSystem ?? "imperial";
  const sym = currencySymbol(currency);

  const [name, setName] = useState(line.name);
  const [unit, setUnit] = useState(line.unit ?? "each");
  const [qty, setQty] = useState(line.quantity);
  const [qtyText, setQtyText] = useState(formatQuantity(line.quantity));
  const [priceText, setPriceText] = useState(centsToInputString(line.unitPriceCents));
  const [priceSource, setPriceSource] = useState(line.priceSource);
  const [qtySource, setQtySource] = useState(line.quantitySource);
  const [roomId, setRoomId] = useState<string | null>(line.roomId);
  const [privateNote, setPrivateNote] = useState(line.privateNote ?? "");

  const [showRoomPicker, setShowRoomPicker] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");
  const [showNote, setShowNote] = useState(Boolean(line.privateNote));
  const [showMarkupCalc, setShowMarkupCalc] = useState(false);
  const [costText, setCostText] = useState("");
  const [markupText, setMarkupText] = useState(
    contractor?.markupPercent != null ? String(contractor.markupPercent) : "25",
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const linePhotos = photos.filter((p) => p.lineClientId === line.clientId);

  const parsedPriceCents = parseMoneyInputToCents(priceText);
  const previewLine: QuoteLineItem = {
    ...line,
    name: name.trim() || line.name,
    unit,
    quantity: qty,
    unitPriceCents: parsedPriceCents,
    priceSource,
    quantitySource: qtySource,
    roomId,
    privateNote: privateNote.trim() || null,
  };
  const caption = provenanceCaption(previewLine);
  const currentRoomName = rooms.find((r) => r.id === roomId)?.name ?? "Ungrouped";

  function stepQty(delta: number) {
    const next = Math.max(0.5, Math.round((qty + delta) * 100) / 100);
    setQty(next);
    setQtyText(formatQuantity(next));
    setQtySource("typed");
  }

  function handleQtyChange(raw: string) {
    setQtyText(raw);
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      setQty(Math.round(num * 100) / 100);
      setQtySource("typed");
    }
  }

  function handlePriceChange(raw: string) {
    setPriceText(raw);
    setPriceSource(parseMoneyInputToCents(raw) ? "known" : "unknown");
  }

  function applyMarkupCalc(nextCost: string, nextMarkup: string) {
    setCostText(nextCost);
    setMarkupText(nextMarkup);
    const costCents = parseMoneyInputToCents(nextCost);
    const pct = nextMarkup.trim() === "" ? null : Number(nextMarkup);
    const sell = computeMaterialSellCents(costCents, Number.isFinite(pct) ? pct : null);
    if (sell != null) {
      setPriceText(centsToInputString(sell));
      setPriceSource("computed");
    }
  }

  function handleDone() {
    const priceChanged =
      parsedPriceCents != null &&
      parsedPriceCents > 0 &&
      parsedPriceCents !== line.unitPriceCents;
    onSave(
      {
        ...previewLine,
        confidence: 1, // Contractor reviewed this line
      },
      priceChanged,
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] max-h-[92dvh] overflow-y-auto rounded-t-sheet border-t border-vela-border bg-vela-surface px-5 pt-3 pb-6 safe-bottom"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag handle */}
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-vela-borderStrong" />

        {/* Editable title + unit row */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Item name"
              className="w-full bg-transparent text-[20px] font-bold text-white placeholder-vela-dim focus:outline-none"
            />
            <div className="no-scrollbar mt-1.5 flex items-center gap-1.5 overflow-x-auto pb-1">
              {unitsForSystem(unitSystem).map((u) => (
                <button
                  key={u.value}
                  type="button"
                  onClick={() => setUnit(u.value)}
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                    unit === u.value
                      ? "bg-vela-elevated text-white border border-vela-borderStrong"
                      : "text-vela-dim hover:text-vela-muted"
                  }`}
                >
                  {u.label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-vela-card text-vela-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Quantity & Price Each row (matching Mockup Screen 6) */}
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
              Quantity
            </label>
            <div className="flex h-[52px] items-center justify-between rounded-2xl border border-vela-border bg-vela-card px-1.5">
              <button
                type="button"
                onClick={() => stepQty(unit === "hour" ? -0.5 : -1)}
                aria-label="Decrease quantity"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-vela-muted hover:bg-vela-elevated hover:text-white active:bg-vela-elevated"
              >
                <Minus className="h-4 w-4" />
              </button>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                value={qtyText}
                onChange={(e) => handleQtyChange(e.target.value)}
                className="w-12 bg-transparent text-center text-lg font-bold text-white tabular-nums focus:outline-none"
              />
              <button
                type="button"
                onClick={() => stepQty(unit === "hour" ? 0.5 : 1)}
                aria-label="Increase quantity"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-vela-muted hover:bg-vela-elevated hover:text-white active:bg-vela-elevated"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-vela-muted">
              Price each
            </label>
            <div className="flex h-[52px] items-center rounded-2xl border-2 border-vela-accent bg-vela-card px-3.5">
              <span className="mr-1 text-lg font-bold text-vela-muted">{sym}</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={priceText}
                onChange={(e) => handlePriceChange(e.target.value)}
                placeholder="0.00"
                className="w-full bg-transparent text-lg font-bold text-white tabular-nums placeholder-vela-dim focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Provenance & live line total */}
        <div className="mt-3 flex items-center justify-between gap-2 text-xs">
          <span className="text-vela-muted">
            {caption ?? (parsedPriceCents ? "Price set" : "No price entered yet")}
          </span>
          <span className="text-[16px] font-bold text-white tabular-nums">
            {parsedPriceCents ? formatMoneyCents(lineTotalCents(previewLine), currency) : "TBD"}
          </span>
        </div>

        {/* Optional Cost x Markup helper (non-labor) */}
        {unit !== "hour" && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={() => setShowMarkupCalc(!showMarkupCalc)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-vela-accent"
            >
              <Calculator className="h-3.5 w-3.5" />
              {showMarkupCalc ? "Hide cost × markup" : "Calculate from cost × markup"}
            </button>
            {showMarkupCalc && (
              <div className="mt-2 grid grid-cols-2 gap-2.5 rounded-2xl border border-vela-border bg-vela-card p-3">
                <div>
                  <label className="block text-[10px] font-semibold uppercase text-vela-muted">
                    Material cost ({sym})
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={costText}
                    onChange={(e) => applyMarkupCalc(e.target.value, markupText)}
                    placeholder="e.g. 120"
                    className="mt-1 w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm font-semibold text-white tabular-nums focus:border-vela-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold uppercase text-vela-muted">
                    Markup (%)
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={markupText}
                    onChange={(e) => applyMarkupCalc(costText, e.target.value)}
                    placeholder="25"
                    className="mt-1 w-full rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-sm font-semibold text-white tabular-nums focus:border-vela-accent focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Action rows matching Mockup Screen 6 */}
        <div className="mt-5 divide-y divide-vela-border border-t border-vela-border">
          {/* Move to room */}
          <div className="py-3">
            <button
              type="button"
              onClick={() => setShowRoomPicker(!showRoomPicker)}
              className="flex min-h-[40px] w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-3 text-[15px] font-medium text-white">
                <Home className="h-4 w-4 text-vela-muted" />
                Move to room
              </span>
              <span className="flex items-center gap-1 text-sm text-vela-muted">
                {currentRoomName}
                <ChevronRight className="h-4 w-4" />
              </span>
            </button>

            {showRoomPicker && (
              <div className="mt-2.5 space-y-2 rounded-2xl bg-vela-card p-3 border border-vela-border">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setRoomId(null);
                      setShowRoomPicker(false);
                    }}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium ${
                      roomId === null ? "bg-vela-accent text-black" : "bg-vela-elevated text-white"
                    }`}
                  >
                    Ungrouped
                  </button>
                  {rooms.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setRoomId(r.id);
                        setShowRoomPicker(false);
                      }}
                      className={`rounded-full px-3 py-1.5 text-xs font-medium ${
                        roomId === r.id
                          ? "bg-vela-accent text-black"
                          : "bg-vela-elevated text-white"
                      }`}
                    >
                      {r.name}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2 pt-1">
                  <input
                    type="text"
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                    placeholder="New room name (e.g. Garage)"
                    className="flex-1 rounded-xl border border-vela-border bg-vela-surface px-3 py-2 text-xs text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newRoomName.trim()) return;
                      const created = onCreateRoom(newRoomName.trim());
                      setRoomId(created.id);
                      setNewRoomName("");
                      setShowRoomPicker(false);
                    }}
                    className="rounded-xl bg-vela-elevated px-3 py-2 text-xs font-semibold text-white"
                  >
                    Add
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Add photo */}
          <div className="py-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onAttachPhoto(file, line.clientId);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex min-h-[40px] w-full items-center gap-3 text-left"
            >
              <Camera className="h-4 w-4 shrink-0 text-vela-muted" />
              <div>
                <div className="text-[15px] font-medium text-white">Add photo</div>
                <div className="text-xs text-vela-dim">
                  Job evidence · not on the customer&apos;s quote
                </div>
              </div>
            </button>

            {linePhotos.length > 0 && (
              <div className="mt-2.5 flex gap-2 overflow-x-auto pb-1">
                {linePhotos.map((p) => (
                  <div
                    key={p.clientId}
                    className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-vela-border bg-vela-card"
                  >
                    {p.localDataUrl ? (
                      <img
                        src={p.localDataUrl}
                        alt="Job evidence"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-[10px] text-vela-muted">
                        On server
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemovePhoto(p.clientId)}
                      className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Private note */}
          <div className="py-3">
            <button
              type="button"
              onClick={() => setShowNote(!showNote)}
              className="flex min-h-[40px] w-full items-center gap-3 text-left"
            >
              <FileText className="h-4 w-4 shrink-0 text-vela-muted" />
              <div>
                <div className="text-[15px] font-medium text-white">Private note</div>
                <div className="text-xs text-vela-dim">
                  Only you see this · not sent to the customer
                </div>
              </div>
            </button>
            {showNote && (
              <textarea
                rows={2}
                value={privateNote}
                onChange={(e) => setPrivateNote(e.target.value)}
                placeholder="Internal note for this item…"
                className="mt-2 w-full rounded-xl border border-vela-border bg-vela-card p-3 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />
            )}
          </div>

          {/* Add alternate option */}
          {!hasAlternate && (
            <div className="py-3">
              <button
                type="button"
                onClick={() => {
                  handleDone();
                  onAddAlternate(previewLine);
                }}
                className="flex min-h-[40px] w-full items-center gap-3 text-left"
              >
                <ListPlus className="h-4 w-4 text-vela-muted" />
                <span className="text-[15px] font-medium text-white">Add an alternate option</span>
              </button>
            </div>
          )}

          {/* Remove line */}
          <div className="py-3">
            <button
              type="button"
              onClick={() => onRemove(line.clientId)}
              className="flex min-h-[40px] w-full items-center gap-3 text-left text-vela-danger"
            >
              <Trash2 className="h-4 w-4" />
              <span className="text-[15px] font-medium">Remove line</span>
            </button>
          </div>
        </div>

        {/* Done button */}
        <button
          type="button"
          onClick={handleDone}
          className="mt-4 flex min-h-[54px] w-full items-center justify-center rounded-2xl bg-vela-accent text-[16px] font-semibold text-black active:opacity-90"
        >
          Done
        </button>
      </div>
    </div>
  );
}
