// Whisper sometimes writes Hinglish in Devanagari. We convert it to Latin script before parsing.
// Common trading words get an exact dictionary match; anything else falls back to a simple
// character-level transliteration that is good enough for the lexicon and fuzzy matching.

const WORDS: Record<string, string> = {
  "निफ्टी": "nifty", "निफ़्टी": "nifty", "बैंक": "bank", "बैंकनिफ्टी": "banknifty", "सेंसेक्स": "sensex",
  "रिलायंस": "reliance", "खरीदो": "kharido", "ख़रीदो": "kharido", "खरीद": "kharid", "बेचो": "becho", "बेच": "bech",
  "ले": "le", "लो": "lo", "लेलो": "lelo", "दो": "do", "दे": "de", "कर": "kar", "करो": "karo", "का": "ka", "की": "ki", "के": "ke",
  "लॉट": "lot", "लाट": "lot", "लॉट्स": "lots", "कॉल": "call", "पुट": "put", "क्वांटिटी": "quantity", "शेयर": "shares",
  "स्टॉप": "stop", "लॉस": "loss", "कॉस्ट": "cost", "पे": "pe", "पर": "par", "आधा": "aadha", "निकाल": "nikal",
  "एक": "ek", "तीन": "teen", "चार": "char", "पांच": "paanch", "पाँच": "paanch", "छह": "chhe", "सात": "saat", "आठ": "aath",
  "नौ": "nau", "दस": "das", "बीस": "bees", "पचास": "pachaas", "सौ": "sau", "हज़ार": "hazaar", "हजार": "hazaar", "लाख": "lakh",
  "डेढ़": "dedh", "ढाई": "dhai", "साढ़े": "saadhe", "हाँ": "haan", "हां": "haan", "नहीं": "nahi", "मुनाफा": "profit",
  "मार्जिन": "margin", "कितना": "kitna", "आज": "aaj", "मेरा": "mera", "एग्जिट": "exit", "कैंसल": "cancel",
};

const VOWELS: Record<string, string> = { "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o" };
const MATRAS: Record<string, string> = { "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ं": "n", "ँ": "n", "ः": "h", "ृ": "ri" };
const CONSONANTS: Record<string, string> = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "f", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
  "ष": "sh", "स": "s", "ह": "h", "क़": "k", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f",
};
const DIGITS: Record<string, string> = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };
const VIRAMA = "्";

const DEVANAGARI = /[ऀ-ॿ]/;

function transliterateWord(word: string): string {
  const exact = WORDS[word];
  if (exact) return exact;
  const chars = Array.from(word.normalize("NFC"));
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const next = chars[i + 1];
    if (DIGITS[c]) out += DIGITS[c];
    else if (VOWELS[c]) out += VOWELS[c];
    else if (CONSONANTS[c]) {
      out += CONSONANTS[c];
      // Inherent "a" unless followed by a matra or virama, or at the end of the word.
      if (next !== undefined && next !== VIRAMA && !MATRAS[next]) out += "a";
    } else if (MATRAS[c]) out += MATRAS[c];
    else if (c === VIRAMA || c === "़") continue;
    else out += c;
  }
  return out;
}

export function devanagariToLatin(text: string): string {
  if (!DEVANAGARI.test(text)) return text;
  return text
    .split(/(\s+)/)
    .map((part) => (DEVANAGARI.test(part) ? part.replace(/[ऀ-ॿ]+/g, (w) => transliterateWord(w)) : part))
    .join("");
}
