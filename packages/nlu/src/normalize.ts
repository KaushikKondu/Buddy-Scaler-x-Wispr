import { devanagariToLatin } from "./devanagari.js";

// Common speech-to-text mishearings in a trading context. Keys are matched as whole phrases.
const MISHEARINGS: Array<[RegExp, string]> = [
  [/^\s*(by|bye)\b/, "buy"], // only at the start: "instead of 24 by 1 lot" must not become a buy
  [/\bcell\b/g, "sell"],
  [/\bsale\b/g, "sell"],
  [/\blard\b/g, "lot"],
  [/\blaut\b/g, "lot"],
  [/\blots?s\b/g, "lots"],
  [/\b(shlots?|slots?|lote|lotes)\b/g, "lots"], // "paan shlot" = five lots
  [/\bpatch (?=lots?\b)/g, "paanch "], // "patch lot" = paanch lot
  [/\bkharidlo\b/g, "kharid lo"],
  [/\bbechdo\b/g, "becho"],
  [/\b(put|call)(ke|ka)\b/g, "$1 $2"], // "84400 putke" = "84400 put ke"
  [/(\d)\s+(foot|food)\b/g, "$1 put"], // "84400 foot ke" = put; only right after a strike, so "foot" alone stays a word
  [/\bsee ee\b/g, "ce"],
  [/\bc e\b/g, "ce"],
  [/\bp e\b/g, "pe"],
  [/\bbank nifty\b/g, "banknifty"],
  [/\bfin nifty\b/g, "finnifty"],
  [/\bmid ?cap nifty\b/g, "midcpnifty"],
  [/\bnifty fifty\b/g, "nifty"],
  [/\bnifty 50\b/g, "nifty"],
  [/\bstop ?loss\b/g, "sl"],
  [/\bsquare of\b/g, "square off"], // "Square of all the positions"
  [/\b(?:2|two|do) no (?=positions?\b)/g, "dono "], // "nifty ka 2 no position" = dono (both)
  [/\bsquare ?off\b/g, "exit"],
  [/\bsell off\b/g, "exit"],
  [/\bsell (it|that|this|them|everything|all) off\b/g, "exit $1"],
  [/\bbook (?:the |my )?profits?\b/g, "exit"],
  [/\bprofit book\b/g, "exit"],
  [/\bcut (?:the |my )?(?:position|trade)\b/g, "exit"],
  [/\bp ?(?:&|and|n) ?l\b/g, "pnl"],
  [/\bprofit and loss\b/g, "pnl"],
  [/\bqty\b/g, "quantity"],
  [/\bquantities\b/g, "quantity"],
  [/\ble lo\b/g, "lelo"],
  [/\bbech do\b/g, "becho"],
  [/\bnikal do\b/g, "nikalo"],
  [/\bnikaal do\b/g, "nikalo"],
  [/\btheek hai\b/g, "haan"],
  [/\bthik hai\b/g, "haan"],
  [/\bbreak ?even\b/g, "cost"],
  [/\b(putta|puta|putt|poot|pute)\b/g, "put"],
  [/\b(caal|cal|kol|kaal)\b/g, "call"],
];

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  // Hindi
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, paan: 5, paach: 5, chhe: 6, che: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, pandrah: 15, bees: 20, pachees: 25, tees: 30, chalees: 40, pachaas: 50, pachas: 50,
};
const HALVES: Record<string, number> = { dedh: 1.5, dhai: 2.5, adhai: 2.5 };
const SCALES: Record<string, number> = { hundred: 100, sau: 100, thousand: 1000, hazaar: 1000, hazar: 1000, k: 1000, lakh: 100000, lac: 100000, crore: 10000000 };
// "do" is Hindi for 2 but also the verb "give/do"; only treat it as a number right before a unit or scale.
const DO_NUMBER_NEXT = new Set(["lot", "lots", "quantity", "shares", "share", "units", "sau", "hazaar", "hazar", "lakh", "hundred", "thousand"]);

export interface Normalized {
  text: string;
  tokens: string[];
  numbers: number[];
  repeatedNumber: boolean;
}

function isNumberWord(tok: string, next: string | undefined): boolean {
  if (tok === "do") return next !== undefined && DO_NUMBER_NEXT.has(next);
  return tok in UNITS || tok in SCALES || tok in HALVES || tok === "saadhe" || tok === "and";
}

/** Convert a run of number words (English or Hindi) to a value. Returns null if it is not a number. */
function wordsToNumber(words: string[]): number | null {
  let total = 0;
  let current = 0;
  let seen = false;
  let saadhe = false;
  for (const w of words) {
    if (w === "and") continue;
    if (w === "saadhe") { saadhe = true; continue; }
    if (w === "do") { current += 2; seen = true; continue; }
    if (w in HALVES) { current += HALVES[w]!; seen = true; continue; }
    if (w in UNITS) { current += UNITS[w]!; seen = true; continue; }
    if (w in SCALES) {
      const scale = SCALES[w]!;
      if (current === 0) current = 1;
      if (saadhe) { current += 0.5; saadhe = false; }
      if (scale >= 1000) { total += current * scale; current = 0; } else { current *= scale; }
      seen = true;
      continue;
    }
    return null;
  }
  if (!seen) return null;
  return total + current;
}


type Kind = "unit" | "teen" | "ten" | "scale" | "other";
function kindOf(w: string): Kind {
  if (w in SCALES) return "scale";
  const v = UNITS[w] ?? (w === "do" ? 2 : HALVES[w] !== undefined ? 1 : undefined);
  if (v === undefined) return "other";
  if (v < 10) return "unit";
  if (v < 20) return "teen";
  return "ten";
}

/** Split a run like "twenty four five hundred" or "fifty fifty" into separate numbers. */
function splitGroups(run: string[]): string[][] {
  const groups: string[][] = [];
  let cur: string[] = [];
  let last: Kind | null = null;
  for (const w of run) {
    const k = kindOf(w);
    const startNew = cur.length > 0 && (
      (k === "unit" && (last === "unit" || last === "teen")) ||
      ((k === "ten" || k === "teen") && (last === "unit" || last === "ten" || last === "teen"))
    );
    if (startNew) { groups.push(cur); cur = []; }
    cur.push(w);
    if (k !== "other") last = k;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

export function normalize(input: string): Normalized {
  let text = devanagariToLatin(input).toLowerCase();
  text = text.replace(/₹\s*/g, " rupees ");
  text = text.replace(/(\d),(?=\d)/g, "$1"); // 24,000 -> 24000
  text = text.replace(/(\d+(?:\.\d+)?)\s*k\b/g, (_, n: string) => String(Math.round(parseFloat(n) * 1000)));
  text = text.replace(/[^a-z0-9.&\s]/g, " ").replace(/(?<!\d)\.|\.(?!\d)/g, " ");
  for (const [re, rep] of MISHEARINGS) text = text.replace(re, rep);
  // Split glued tokens such as "24000ce" or "5lots".
  text = text.replace(/(\d)(ce|pe|lots?|lakh)\b/g, "$1 $2");

  const raw = text.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < raw.length; ) {
    const tok = raw[i]!;
    if (isNumberWord(tok, raw[i + 1]) && tok !== "and") {
      let j = i;
      const run: string[] = [];
      while (j < raw.length && isNumberWord(raw[j]!, raw[j + 1])) {
        if (raw[j] === "and" && (j === i || !isNumberWord(raw[j + 1] ?? "", raw[j + 2]))) break;
        run.push(raw[j]!);
        j++;
      }
      const groups = splitGroups(run);
      const values = groups.map(wordsToNumber);
      if (values.every((v) => v !== null)) {
        const prev = tokens[tokens.length - 1];
        // Digits followed by a scale word: "5 hazaar", "2 lakh".
        if (prev !== undefined && /^\d+(\.\d+)?$/.test(prev) && run.length === 1 && run[0]! in SCALES) {
          tokens[tokens.length - 1] = String(parseFloat(prev) * SCALES[run[0]!]!);
        } else {
          for (const v of values) tokens.push(String(v));
        }
        i = j;
        continue;
      }
    }
    tokens.push(tok);
    i++;
  }

  // "twenty four five hundred" -> 24 500 -> 24500 (how strikes are often spoken).
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = Number(tokens[i]);
    const b = Number(tokens[i + 1]);
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 10 && a < 100 && b >= 100 && b < 1000 && b % 50 === 0) {
      tokens.splice(i, 2, String(a * 1000 + b));
    }
  }

  // Digits followed by a scale word that the loop above did not merge, e.g. "24 thousand".
  // Immediate repetition of the same number ("50 50") is merged and flagged.
  let repeatedNumber = false;
  for (let i = tokens.length - 1; i > 0; i--) {
    if (/^\d+(\.\d+)?$/.test(tokens[i]!) && tokens[i] === tokens[i - 1]) {
      tokens.splice(i, 1);
      repeatedNumber = true;
    }
  }

  const numbers = tokens.filter((t) => /^\d+(\.\d+)?$/.test(t)).map(Number);
  return { text: tokens.join(" "), tokens, numbers, repeatedNumber };
}
