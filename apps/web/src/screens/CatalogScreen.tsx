import { useMemo, useState } from "react";
import { Archive, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { BottomNav } from "../components/BottomNav";
import {
  centsToInputString,
  currencySymbol,
  formatMoneyCents,
  parseMoneyInputToCents,
  unitsForSystem,
} from "../domain/money";
import { previewPastedRates } from "../domain/quote-logic";
import { useVelaStore } from "../store/use-vela-store";
import type { CatalogItem, RateCardEntry } from "../types/models";

type CatalogTab = "catalog" | "rates" | "import";

export function CatalogScreen() {
  const contractor = useVelaStore((s) => s.contractor);
  const catalog = useVelaStore((s) => s.catalog);
  const rateCard = useVelaStore((s) => s.rateCard);
  const upsertCatalogItem = useVelaStore((s) => s.upsertCatalogItem);
  const archiveCatalogItem = useVelaStore((s) => s.archiveCatalogItem);
  const upsertRateCardItem = useVelaStore((s) => s.upsertRateCardItem);
  const deleteRateCardItem = useVelaStore((s) => s.deleteRateCardItem);
  const importOldQuotesText = useVelaStore((s) => s.importOldQuotesText);
  const setToast = useVelaStore((s) => s.setToast);

  const [tab, setTab] = useState<CatalogTab>("catalog");
  const [editingCatalog, setEditingCatalog] = useState<CatalogItem | "new" | null>(null);
  const [editingRate, setEditingRate] = useState<RateCardEntry | null>(null);
  const [undoArchivedId, setUndoArchivedId] = useState<string | null>(null);

  // Catalog form fields
  const [catName, setCatName] = useState("");
  const [catUnit, setCatUnit] = useState("each");
  const [catPrice, setCatPrice] = useState("");
  const [catCategory, setCatCategory] = useState(contractor?.trade || "plumbing");

  // My Rates search & filter
  const [rateQuery, setRateQuery] = useState("");
  const [rateUnitFilter, setRateUnitFilter] = useState<string>("all");
  const [rateEditPrice, setRateEditPrice] = useState("");

  // Import state
  const [pasteText, setPasteText] = useState("");
  const [importing, setImporting] = useState(false);

  const currency = contractor?.currencyCode ?? "USD";
  const unitSystem = contractor?.unitSystem ?? "imperial";
  const sym = currencySymbol(currency);

  const activeCatalog = useMemo(() => catalog.filter((c) => !c.isArchived), [catalog]);
  const groupedCatalog = useMemo(() => {
    const map = new Map<string, CatalogItem[]>();
    for (const item of activeCatalog) {
      const key = item.category || "General";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [activeCatalog]);

  const filteredRates = useMemo(() => {
    const q = rateQuery.trim().toLowerCase();
    return rateCard.filter((r) => {
      if (rateUnitFilter !== "all" && r.unit !== rateUnitFilter) return false;
      if (q && !r.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rateCard, rateQuery, rateUnitFilter]);

  const pastePreview = useMemo(() => previewPastedRates(pasteText), [pasteText]);

  function openCatalogEditor(item: CatalogItem | "new") {
    if (item === "new") {
      setCatName("");
      setCatUnit("each");
      setCatPrice("");
      setCatCategory(contractor?.trade || "plumbing");
    } else {
      setCatName(item.name);
      setCatUnit(item.unit);
      setCatPrice(centsToInputString(item.unitPriceCents));
      setCatCategory(item.category);
    }
    setEditingCatalog(item);
  }

  async function saveCatalogForm(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseMoneyInputToCents(catPrice);
    if (!catName.trim() || !cents || cents <= 0) {
      setToast("Enter a name and a valid price");
      return;
    }
    await upsertCatalogItem({
      id: editingCatalog && editingCatalog !== "new" ? editingCatalog.id : undefined,
      name: catName.trim(),
      unit: catUnit,
      unitPriceCents: cents,
      category: catCategory,
    });
    setEditingCatalog(null);
    setToast("Catalog saved");
  }

  async function handleArchiveCatalog(item: CatalogItem) {
    await archiveCatalogItem(item.id, true);
    setUndoArchivedId(item.id);
    setTimeout(() => {
      setUndoArchivedId((cur) => (cur === item.id ? null : cur));
    }, 5000);
  }

  async function handleSaveRateEdit() {
    if (!editingRate) return;
    const cents = parseMoneyInputToCents(rateEditPrice);
    if (!cents || cents <= 0) {
      setToast("Enter a valid price");
      return;
    }
    await upsertRateCardItem(editingRate.name, editingRate.unit, cents);
    setEditingRate(null);
    setToast("Rate updated");
  }

  async function handleRunImport() {
    if (!pasteText.trim()) return;
    setImporting(true);
    try {
      const res = await importOldQuotesText(pasteText);
      setToast(`Imported ${res.imported} rate${res.imported === 1 ? "" : "s"}`);
      setPasteText("");
      setTab("rates");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="vela-shell flex min-h-dvh flex-col bg-vela-bg pb-[100px] safe-top">
      <header className="flex items-center justify-between px-5 pt-3 pb-4">
        <h1 className="text-[28px] font-bold tracking-tight text-white">My Catalog</h1>
        {tab === "catalog" && (
          <button
            type="button"
            onClick={() => openCatalogEditor("new")}
            className="flex h-11 items-center gap-1.5 rounded-full bg-vela-accent px-4 text-sm font-semibold text-black"
          >
            <Plus className="h-4 w-4" strokeWidth={2.4} />
            Add item
          </button>
        )}
      </header>

      {/* Segmented control */}
      <div className="flex gap-2 px-5 pb-4">
        {[
          { id: "catalog" as const, label: "Catalog" },
          { id: "rates" as const, label: "My Rates" },
          { id: "import" as const, label: "Import" },
        ].map((seg) => (
          <button
            key={seg.id}
            type="button"
            onClick={() => setTab(seg.id)}
            className={`min-h-[36px] rounded-full px-4 text-sm font-semibold transition-colors ${
              tab === seg.id
                ? "bg-white text-black"
                : "border border-vela-border bg-vela-card text-vela-muted"
            }`}
          >
            {seg.label}
          </button>
        ))}
      </div>

      <main className="flex-1 px-4">
        {/* CATALOG TAB */}
        {tab === "catalog" && (
          <div className="space-y-5">
            {groupedCatalog.length === 0 ? (
              <div className="mt-8 rounded-card border border-dashed border-vela-border bg-vela-surface/60 px-6 py-10 text-center">
                <p className="text-base font-semibold text-white">Your catalog is empty</p>
                <p className="mt-1 text-sm text-vela-muted">
                  Add your common parts and jobs so Vela matches your exact prices automatically.
                </p>
              </div>
            ) : (
              groupedCatalog.map(([category, items]) => (
                <section key={category}>
                  <div className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-vela-muted">
                    {category}
                  </div>
                  <div className="space-y-2">
                    {items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-card border border-vela-border bg-vela-card px-4 py-3.5"
                      >
                        <button
                          type="button"
                          onClick={() => openCatalogEditor(item)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-[15px] font-semibold text-white">
                            {item.name}
                          </div>
                          <div className="text-xs text-vela-muted">per {item.unit}</div>
                        </button>
                        <div className="flex items-center gap-3">
                          <span className="text-[15px] font-bold text-white tabular-nums">
                            {formatMoneyCents(item.unitPriceCents, currency)}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleArchiveCatalog(item)}
                            aria-label={`Archive ${item.name}`}
                            className="flex h-9 w-9 items-center justify-center rounded-xl text-vela-dim hover:bg-vela-elevated hover:text-vela-danger"
                          >
                            <Archive className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))
            )}

            {undoArchivedId && (
              <div className="fixed bottom-[80px] left-4 right-4 z-40 mx-auto flex max-w-[428px] items-center justify-between rounded-2xl border border-vela-borderStrong bg-vela-elevated px-4 py-3 shadow-xl">
                <span className="text-sm text-white">Item archived</span>
                <button
                  type="button"
                  onClick={() => {
                    void archiveCatalogItem(undoArchivedId, false);
                    setUndoArchivedId(null);
                  }}
                  className="text-sm font-semibold text-vela-accent"
                >
                  Undo
                </button>
              </div>
            )}
          </div>
        )}

        {/* MY RATES TAB */}
        {tab === "rates" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-2xl border border-vela-border bg-vela-card px-3.5 py-2.5">
              <Search className="h-4 w-4 text-vela-muted" />
              <input
                type="text"
                value={rateQuery}
                onChange={(e) => setRateQuery(e.target.value)}
                placeholder="Search learned rates…"
                className="w-full bg-transparent text-sm text-white placeholder-vela-dim focus:outline-none"
              />
            </div>

            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {["all", "each", "hour", unitSystem === "metric" ? "meter" : "foot", "job"].map(
                (u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => setRateUnitFilter(u)}
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium capitalize ${
                      rateUnitFilter === u
                        ? "bg-vela-elevated text-white border border-vela-borderStrong"
                        : "bg-vela-surface text-vela-muted"
                    }`}
                  >
                    {u}
                  </button>
                ),
              )}
            </div>

            {filteredRates.length === 0 ? (
              <div className="mt-6 rounded-card border border-dashed border-vela-border bg-vela-surface/60 px-6 py-10 text-center">
                <p className="text-sm font-semibold text-white">
                  {rateCard.length === 0 ? "No learned rates yet" : "No rates match"}
                </p>
                <p className="mt-1 text-xs text-vela-muted">
                  Prices you confirm on drafts or import from old quotes appear here automatically.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredRates.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 rounded-card border border-vela-border bg-vela-card px-4 py-3.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRate(entry);
                        setRateEditPrice(centsToInputString(entry.unitPriceCents));
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-[15px] font-semibold text-white">
                        {entry.name}
                      </div>
                      <div className="mt-0.5 text-xs text-vela-muted">
                        per {entry.unit} · used {entry.useCount}× · {entry.source}
                      </div>
                    </button>

                    <div className="flex items-center gap-3">
                      <span className="text-[15px] font-bold text-white tabular-nums">
                        {formatMoneyCents(entry.unitPriceCents, currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          void deleteRateCardItem(entry.id);
                          setToast("Rate removed");
                        }}
                        aria-label={`Delete ${entry.name}`}
                        className="flex h-9 w-9 items-center justify-center rounded-xl text-vela-dim hover:bg-vela-elevated hover:text-vela-danger"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* IMPORT OLD QUOTES TAB */}
        {tab === "import" && (
          <div className="space-y-4">
            <div className="rounded-card border border-vela-border bg-vela-card p-4">
              <h2 className="text-base font-bold text-white">Paste old quotes or price lists</h2>
              <p className="mt-1 text-xs leading-relaxed text-vela-muted">
                One item per line with its price. Imported items go straight into{" "}
                <strong className="text-white">My Rates</strong> — Vela only saves literal prices
                you paste and never guesses.
              </p>

              <textarea
                rows={7}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={
                  "Kitchen faucet - $185\nGarbage disposal swap - $240\nShutoff valves - $32\nLabor - $95/hr"
                }
                className="mt-3 w-full rounded-xl border border-vela-border bg-vela-surface p-3.5 text-sm text-white placeholder-vela-dim focus:border-vela-accent focus:outline-none"
              />

              {pasteText.trim() && (
                <div className="mt-3 flex items-center justify-between text-xs">
                  <span className="text-vela-success">
                    {pastePreview.parsed.length} priced line
                    {pastePreview.parsed.length === 1 ? "" : "s"} recognized
                  </span>
                  {pastePreview.skipped.length > 0 && (
                    <span className="text-vela-warning">
                      {pastePreview.skipped.length} skipped (no price)
                    </span>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={importing || pastePreview.parsed.length === 0}
                onClick={() => void handleRunImport()}
                className="mt-4 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl bg-vela-accent text-sm font-semibold text-black disabled:opacity-40"
              >
                <Upload className="h-4 w-4" />
                {importing ? "Importing…" : "Import to My Rates"}
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Catalog Add/Edit Sheet */}
      {editingCatalog && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75"
          onClick={() => setEditingCatalog(null)}
        >
          <form
            onSubmit={saveCatalogForm}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] space-y-4 rounded-t-sheet border-t border-vela-border bg-vela-surface p-5 safe-bottom"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">
                {editingCatalog === "new" ? "Add catalog item" : "Edit catalog item"}
              </h2>
              <button
                type="button"
                onClick={() => setEditingCatalog(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-vela-card text-vela-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                Item name
              </label>
              <input
                type="text"
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. Kitchen faucet"
                className="w-full rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-base text-white focus:border-vela-accent focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                  Price ({sym})
                </label>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  value={catPrice}
                  onChange={(e) => setCatPrice(e.target.value)}
                  placeholder="185.00"
                  className="w-full rounded-xl border border-vela-border bg-vela-card px-3.5 py-3 text-base font-bold text-white tabular-nums focus:border-vela-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                  Unit
                </label>
                <select
                  value={catUnit}
                  onChange={(e) => setCatUnit(e.target.value)}
                  className="w-full rounded-xl border border-vela-border bg-vela-card px-3 py-3 text-base text-white focus:border-vela-accent focus:outline-none"
                >
                  {unitsForSystem(unitSystem).map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="submit"
              className="flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-vela-accent text-base font-semibold text-black"
            >
              Save item
            </button>
          </form>
        </div>
      )}

      {/* Rate Card Edit Sheet */}
      {editingRate && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75"
          onClick={() => setEditingRate(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] space-y-4 rounded-t-sheet border-t border-vela-border bg-vela-surface p-5 safe-bottom"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-white">{editingRate.name}</h2>
              <button
                type="button"
                onClick={() => setEditingRate(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-vela-card text-vela-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase text-vela-muted">
                Unit price ({sym} / {editingRate.unit})
              </label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={rateEditPrice}
                onChange={(e) => setRateEditPrice(e.target.value)}
                className="w-full rounded-xl border-2 border-vela-accent bg-vela-card px-3.5 py-3 text-lg font-bold text-white tabular-nums focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleSaveRateEdit()}
              className="flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-vela-accent text-base font-semibold text-black"
            >
              Update rate
            </button>
          </div>
        </div>
      )}

      <BottomNav />
    </div>
  );
}
