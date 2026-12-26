import { isStorableHours, isStorableNonNegativeCents, isStorableQuantity } from "../quotes/integer-money.js";
import type { AILineItem } from "../types/voice.js";
import type { VoiceCatalogHint } from "./hebrew-spoken.js";
import { parseLeadingAmount } from "./spoken-amount.js";

const CUE = /\b(?:no[,\s]+wait|actually|correction)\b[,\s:]*(?:make\s+that\b[,\s:]*)?|\bmake\s+that\b[,\s:]*/i;
const HOURS = /^(?:hours?|hrs?)(?: of labou?r)?$/;
const AREA = /^(?:square (?:feet|foot)|sq ?ft)$/;
const HOURLY = /^(?:(?:hours?|hrs?) )?at \$?(\d+(?:\.\d{1,2})?)\s*(?:(?:an?|per) |\/)(?:hours?|hrs?)$/;

function readValue(text: string) {
  const value = text.replace(/^\$\s*/, "");
  const parsed = parseLeadingAmount(value);
  if (!parsed) return null;
  const suffix = value.slice(parsed.end).trim();
  return {
    amount: parsed.amount,
    end: text.length - value.length + parsed.end,
    money: text.startsWith("$") || /^dollars?\b/.test(suffix),
    rest: suffix.replace(/^dollars?\b/, "").trim(),
  };
}

function cents(amount: number) {
  const value = Math.round(amount * 100);
  return value > 0 && isStorableNonNegativeCents(value) && value / 100 === amount ? value : null;
}

function noun(text: string) {
  return typeof text === "string" ? text.trim().toLowerCase().replace(/\blabour\b/g, "labor").replace(/s$/, "") : "";
}

type Draft = { items: AILineItem[]; spokenHours: number | null };
type Catalog = readonly VoiceCatalogHint[];
type Value = NonNullable<ReturnType<typeof readValue>>;

function compatible(item: AILineItem, catalog: Catalog) {
  if (typeof item.name !== "string" || !item.name.trim()) return false;
  const byId = catalog.find(row => row.id === item.catalogItemId);
  const matches = byId ? [byId] : catalog.filter(row => row.name.toLowerCase() === item.name?.trim().toLowerCase());
  return matches.every(row => noun(row.name) === noun(item.name ?? "") && (!row.unit || row.unit === item.unit));
}

function uniqueLine(items: AILineItem[], name: string, catalog: Catalog) {
  const matches = name ? items.filter(item => noun(item.name ?? "") === noun(name)) : items;
  const line = matches[0];
  return matches.length === 1 && line && compatible(line, catalog) ? line : undefined;
}

function correctPrice(items: AILineItem[], before: string, replacements: string[], catalog: Catalog) {
  const parts = before.split(" at ");
  if (parts.length > 2) return;
  const subject = parts.length === 2 ? parts[0]! : "";
  const original = readValue(parts.at(-1)!.replace(/^charge /, ""));
  if (!original) return;
  const each = original.rest === "each";
  const named = /^for (?:the )?(.+)$/.exec(original.rest);
  if (original.rest && !each && !named) return;
  const count = readValue(subject);
  const target = count?.rest ?? (subject || named?.[1] || "");
  const item = uniqueLine(items, target, catalog);
  if (!item || item.spokenMaterialCostCents != null || (each ? item.unit !== "each" : !["each", "job"].includes(item.unit ?? ""))) return;
  if ((count && count.amount !== item.quantity) || (!each && item.quantity !== 1)) return;
  const old = cents(original.amount);
  if (old == null) return;
  const prices = [old];
  for (const text of replacements) {
    // Only expand "two fifty" when correcting a price already in the hundreds.
    const shorthand = /^(one|two|three|four|five|six|seven|eight|nine) (twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: dollars)?$/.exec(text);
    const next = shorthand && original.amount >= 100 && original.amount < 1000
      ? readValue(shorthand[1] + " hundred " + shorthand[2]) : readValue(text);
    if (!next || (next.rest && !(each && next.rest === "each"))) return;
    if (!next.money && !next.rest && (original.amount < 100 || next.amount < 100)) return;
    const price = cents(next.amount);
    if (price == null) return;
    prices.push(price);
  }
  if (!prices.includes(item.spokenUnitPriceCents ?? 0)) return;
  item.spokenUnitPriceCents = prices.at(-1)!;
}

function correctHours(draft: Draft, values: Value[], catalog: Catalog) {
  const labor = draft.items.filter(item => item.unit === "hour" || noun(item.name ?? "") === "labor");
  const line = labor[0];
  if (labor.length > 1) return;
  if (line && (line.unit !== "hour" || !compatible(line, catalog))) {
    // An hourly fallback here would add a second charge beside a fixed job.
    draft.spokenHours = null;
    return;
  }
  if (line && !["labor", "hourly labor"].includes(noun(line.name ?? ""))) return;
  const next = values.at(-1)!;
  const rate = HOURLY.exec(next.rest);
  if (values.some(v => v.money || !isStorableHours(v.amount) ||
      (v.rest && !HOURS.test(v.rest) && !(v === next && rate)))) return;
  if (line && !values.some(v => v.amount === line.quantity)) return;
  if (!line && draft.spokenHours != null && !values.some(v => v.amount === draft.spokenHours)) return;
  const price = rate ? cents(Number(rate[1])) : null;
  if (rate && (!price || (line?.spokenUnitPriceCents && line.spokenUnitPriceCents !== price))) return;
  draft.spokenHours = next.amount;
  if (line) {
    line.quantity = next.amount;
    line.quantitySpoken = true;
    if (price) line.spokenUnitPriceCents = price;
  } else if (price) {
    const name = compatible({ name: "Labor", unit: "hour" }, catalog) ? "Labor" : "Hourly labor";
    if (!compatible({ name, unit: "hour" }, catalog)) return;
    draft.items.push({ name, unit: "hour", quantity: next.amount, quantitySpoken: true,
      spokenUnitPriceCents: price, confidence: 0.8 });
  }
}

function correctClause(draft: Draft, before: string, replacements: string[], catalog: Catalog) {
  const prior = before.replace(/^(?:install|replace|add|fit) /, "");
  const original = readValue(prior);
  const values = replacements.map(readValue).filter(v => v !== null);
  if (!values.length || values.length !== replacements.length) return;
  if (original && HOURS.test(original.rest)) {
    correctHours(draft, [original, ...values], catalog);
    return;
  }
  if (values[0]!.money || original?.money || prior.startsWith("charge ") ||
      values[0]!.rest === "each" || (original?.rest === "" && original.amount >= 100 && values.every(v => !v.rest || readValue(v.rest)))) {
    correctPrice(draft.items, prior, replacements, catalog);
    return;
  }
  if (values.some(v => v.money || !isStorableQuantity(v.amount))) return;
  const area = /^(.+?) (\d+) (square feet|sq ?ft)(?: at \$?\d+(?:\.\d+)? (?:per|a) (?:square foot|sq ?ft))?$/.exec(prior);
  const countName = (rest: string) => rest.replace(/ at \$?\d+(?:\.\d{1,2})? each$/, "");
  const name = area?.[1] || (original && countName(original.rest)) || countName(values.at(-1)!.rest);
  if (!name || (!area && !original)) return;
  if (values.some(v => v.rest && (area ? !AREA.test(v.rest) : noun(countName(v.rest)) !== noun(name)))) return;
  if (original?.rest.includes(" at ") && !values.at(-1)!.rest) return;
  const item = uniqueLine(draft.items, name, catalog);
  if (!item || item.unit !== (area ? "sqft" : "each")) return;
  const old = area ? Number(area[2]) : original!.amount;
  if (item.quantity !== old && !values.some(v => v.amount === item.quantity)) return;
  item.quantity = values.at(-1)!.amount;
  item.quantitySpoken = true;
}

// Prevent the generic price matcher from applying a replacement to a different line.
// Preserve separate work, including a rate or lump sum following a corrected count.
export function splitCorrections(text: string) {
  const changes: Array<{ before: string; replacements: string[] }> = [];
  if (!CUE.test(text)) return { text, changes };
  const sentences: string[] = [];
  for (const part of text.toLowerCase().trim().replace(/\s+/g, " ").split(/(?<=[.!?;]) /)) {
    if (sentences.length && part.search(CUE) === 0) {
      sentences[sentences.length - 1] += " " + part;
    } else sentences.push(part);
  }
  const base = sentences.map((sentence, index) => {
    const [head, ...parts] = sentence.split(CUE);
    if (!parts.length || !head || !readValue(parts[0]!)) return sentence;
    const before = head.trim().replace(/[.,;:]+$/, "").trim();
    const last = parts.at(-1)!;
    const value = readValue(last);
    if (!value) return sentence;
    // Split after the full number so "three hundred and five" stays together.
    const tail = last.slice(value.end);
    const extra = tail.match(/(?:,\s*|\s+)(?:plus |and (?=add\b|.*\$|.*\beach\b)|add ).+$/)?.[0]
      ?? tail.match(/,\s+(?!or\b|maybe\b)[\w ]+ \$\d[^,]* each\b.*$/)?.[0] ?? "";
    if (extra) parts[parts.length - 1] = last.slice(0, -extra.length);
    const replacements = parts.map(part => part.trim().replace(/[.,;]+$/, "").trim());
    const following = sentences[index + 1] ?? "";
    if (!/^(?:no\b|or\b|for\b|maybe\b|keep\b|that(?:'s| is)\b|total\b)/.test(following) &&
        !/\b(?:cost|deposit|supplier|arrive|address)\b/.test(before)) {
      changes.push({ before, replacements });
    }
    if (/\b(?:cost|supplier)\b/.test(before)) return before.replace(/\b(?:cost|supplier)\b.*$/, "") + extra;
    const replacement = readValue(replacements.at(-1)!);
    if (replacement?.rest.startsWith("for ") || (!replacement?.money && !HOURLY.test(replacement?.rest ?? ""))) {
      return sentence;
    }
    return before + extra + ".";
  });
  const normalized = sentences.join(" ");
  const masked = base.join(" ");
  return { text: masked === normalized ? text : masked, changes };
}

export function applySpokenCorrections(draft: Draft, changes: ReturnType<typeof splitCorrections>["changes"], catalog: Catalog) {
  for (const { before, replacements } of changes) correctClause(draft, before, replacements, catalog);
}
