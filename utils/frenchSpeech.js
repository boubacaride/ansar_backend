// French speech normalization for Khadija's TTS.
// ElevenLabs reads digit groups like "3 000 000" unreliably in French, so any
// large number is spelled out in words before synthesis. Phone numbers are
// left untouched (they must be read digit by digit).

const UNITS = [
  "zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
  "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize",
  "dix-sept", "dix-huit", "dix-neuf",
];
const TENS = {
  20: "vingt", 30: "trente", 40: "quarante", 50: "cinquante", 60: "soixante",
  80: "quatre-vingt",
};

// "quatre-vingts" and "deux cents" drop the s when another numeral follows
// ("quatre-vingt mille", "deux cent mille"), hence the beforeNumeral flag.
function below100(n, beforeNumeral) {
  if (n < 20) return UNITS[n];
  if (n < 70 || (n >= 80 && n < 100)) {
    const base = n >= 80 ? 80 : Math.floor(n / 10) * 10;
    const rest = n - base;
    if (rest === 0) {
      if (base === 80) return beforeNumeral ? "quatre-vingt" : "quatre-vingts";
      return TENS[base];
    }
    const sep = rest === 1 && base !== 80 ? " et " : "-";
    return TENS[base] + sep + UNITS[rest];
  }
  // 70-79 and 90-99 build on soixante / quatre-vingt plus 10-19
  const base = n < 80 ? 60 : 80;
  const rest = n - base;
  const sep = rest === 11 && base === 60 ? " et " : "-";
  return TENS[base] + sep + UNITS[rest];
}

function below1000(n, beforeNumeral) {
  if (n < 100) return below100(n, beforeNumeral);
  const h = Math.floor(n / 100), rest = n % 100;
  let head = h === 1 ? "cent" : UNITS[h] + " cent";
  if (h > 1 && rest === 0 && !beforeNumeral) head += "s";
  return rest === 0 ? head : head + " " + below100(rest, beforeNumeral);
}

// Integer 0 .. 999 999 999 999 to French words.
function numberToFrench(n) {
  if (n === 0) return "zéro";
  const scales = [
    [1_000_000_000, "milliard", "milliards", false], // nouns: s survives before them
    [1_000_000, "million", "millions", false],
    [1_000, "mille", "mille", true], // numeral: "deux cent mille", "quatre-vingt mille"
  ];
  let out = [], rest = n;
  for (const [value, one, many, isNumeral] of scales) {
    const count = Math.floor(rest / value);
    rest %= value;
    if (!count) continue;
    if (value === 1000 && count === 1) out.push("mille");
    else out.push(below1000(count, isNumeral) + " " + (count > 1 ? many : one));
  }
  if (rest) out.push(below1000(rest, false));
  return out.join(" ");
}

// True when the digits at this position look like part of a phone number:
// preceded by "+", or surrounded by the 2-digit groups of local numbers.
function looksLikePhone(text, start, end) {
  const before = text.slice(Math.max(0, start - 12), start);
  const after = text.slice(end, end + 12);
  if (/\+\s?\d*\s?$/.test(before)) return true;
  const pair = /(?:\d{2}[ .]){1,}$/;
  return pair.test(before) || /^[ .]\d{2}\b/.test(after);
}

// Replaces big written-in-digits numbers with French words.
// Matches "3 000 000", "1.400.000", "1,700,000" and bare runs of 4+ digits.
// Leaves phone numbers, small numbers, and day ranges ("20-30") as they are.
function numbersToFrenchWords(text) {
  const re = /\d{1,3}(?:[  .,]\d{3})+|\d{4,}/g;
  return text.replace(re, (match, offset) => {
    if (looksLikePhone(text, offset, offset + match.length)) return match;
    const n = parseInt(match.replace(/[  .,]/g, ""), 10);
    if (!Number.isFinite(n) || n > 999_999_999_999) return match;
    return numberToFrench(n);
  });
}

// Classic talbiya transliterations mumble through the French voice; the
// phonetic spellings below are the ones Claire pronounces cleanly
// (his approved listen, 2026-12-07). Safety net behind the prompt rule.
const TALBIYA_FIXES = [
  [/labbayka?/gi, (w) => {
    const base = w.toLowerCase().endsWith("a") ? "labbaïka" : "labbaïk";
    return w[0] === "L" ? "L" + base.slice(1) : base;
  }],
  [/\binna a?l hamda\b/gi, "innal hamda"],
  [/\bwa ?n[- ]?ni['’]?mata\b/gi, "ouan niémata"],
  [/\bwa ?l[- ]?moulk\b/gi, "oual moulk"],
];

// Full TTS cleanup: words for numbers, natural currency wording, talbiya.
function normalizeForFrenchTTS(text) {
  let t = numbersToFrenchWords(text);
  t = t.replace(/\b(?:francs?[  ]+)?F?CFA\b/g, "francs CFA");
  t = t.replace(/\b(millions?|milliards?) francs\b/g, "$1 de francs");
  for (const [re, sub] of TALBIYA_FIXES) t = t.replace(re, sub);
  return t;
}

module.exports = { numberToFrench, numbersToFrenchWords, normalizeForFrenchTTS };
