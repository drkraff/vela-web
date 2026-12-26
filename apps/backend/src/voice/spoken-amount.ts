const AMOUNT_ONES: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const AMOUNT_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SMALL_AMOUNT =
  "twenty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|thirty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|forty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|fifty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|sixty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|seventy(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|eighty(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ninety(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine";

function wordNumber(raw: string): number | null {
  const cleaned = raw.toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ").trim();
  if (AMOUNT_ONES[cleaned] != null) {
    return AMOUNT_ONES[cleaned];
  }
  if (AMOUNT_TENS[cleaned] != null) {
    return AMOUNT_TENS[cleaned];
  }
  const parts = cleaned.split(" ");
  const tens = parts[0] != null ? AMOUNT_TENS[parts[0]] : undefined;
  const ones = parts[1] != null ? AMOUNT_ONES[parts[1]] : undefined;
  if (parts.length === 2 && tens != null && ones != null && ones < 10) {
    return tens + ones;
  }
  return null;
}

function hundredMultiplier(word: string | undefined): number | null {
  if (word == null || word === "a" || word === "an") {
    return 1;
  }
  const value = AMOUNT_ONES[word];
  if (value == null || value > 9) {
    return null;
  }
  return value;
}

/** Major units (shekels/dollars), not cents. Digits or "one hundred". */
export function parseLeadingAmount(source: string): { amount: number; start: number; end: number } | null {
  const start = source.length - source.trimStart().length;
  const text = source.slice(start);
  const digit = /^(\d+(?:\.\d+)?)\b/.exec(text);
  if (digit?.[1]) {
    const amount = Number(digit[1]);
    if (!Number.isFinite(amount) || amount <= 0) {
      return null;
    }
    return { amount, start, end: start + digit[0].length };
  }
  const hundred = new RegExp(
    String.raw`^(?:(a|an|one|two|three|four|five|six|seven|eight|nine)\s+)?hundred\b(?:(?:\s+and)?\s+(${SMALL_AMOUNT}))?`,
    "i",
  ).exec(text);
  if (hundred && (hundred[1] != null || /^hundred\b/i.test(text))) {
    const mult = hundredMultiplier(hundred[1]?.toLowerCase());
    if (mult == null) {
      return null;
    }
    let amount = mult * 100;
    if (hundred[2]) {
      const extra = wordNumber(hundred[2]);
      if (extra == null) {
        return null;
      }
      amount += extra;
    }
    return { amount, start, end: start + hundred[0].length };
  }
  const small = new RegExp(String.raw`^(${SMALL_AMOUNT})\b`, "i").exec(text);
  if (small?.[1]) {
    const amount = wordNumber(small[1]);
    if (amount == null || amount <= 0) {
      return null;
    }
    return { amount, start, end: start + small[0].length };
  }
  return null;
}
