/**
 * Amounts as bank and card statements print them: thousands separators
 * ("1,234.56", or "1 234,56" in French), a dollar sign before or after, and a
 * negative shown by a leading or trailing minus, parentheses, or DR / CR
 * (and OD for an overdrawn balance). Only amounts with two decimals count, so
 * a count ("Deposits (12)"), a date or a reference number is never an amount.
 */

export type AmountMarker = "minus" | "parens" | "dr" | "cr" | "od" | null;

export type AmountToken = {
  /** The amount without its sign, in cents. */
  cents: number;
  marker: AmountMarker;
  /** Offsets of the whole token (sign and markers included) in the text searched. */
  start: number;
  end: number;
  raw: string;
};

const NUMBER = String.raw`(?:\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2}|\d{1,3}(?:[ \u00a0\u202f]\d{3})+,\d{2}|\d+,\d{2})`;
// Optional leading "(" or minus, optional "$", the number, optional "$", then an optional trailing minus, ")" or DR / CR / OD.
const AMOUNT = new RegExp(
  String.raw`(?<![\w.,$])(\()?\s?([-−–])?(?:CA?\$|\$)?\s?([-−–])?(${NUMBER})(?![\d%]|[.,]\d)(?:\s?\$)?(?:(\))|([-−–])(?![\d])|\s?(DR|CR|OD|DT|CT)\b\.?)?`,
  "gi",
);

function numberCents(text: string): number | null {
  let value = text.replace(/[\s\u00a0\u202f]/g, "");
  if (/,\d{2}$/.test(value) && !/\./.test(value)) value = value.replace(",", ".");
  else value = value.replace(/,/g, "");
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const cents = Math.round(parsed * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Every amount in a piece of text, left to right. */
export function findAmounts(text: string): AmountToken[] {
  const out: AmountToken[] = [];
  AMOUNT.lastIndex = 0;
  for (let match = AMOUNT.exec(text); match; match = AMOUNT.exec(text)) {
    const [raw, openParen, leadingMinus, innerMinus, number, closeParen, trailingMinus, word] = match;
    const cents = numberCents(number);
    if (cents === null) continue;
    let marker: AmountMarker = null;
    if (openParen && closeParen) marker = "parens";
    else if (leadingMinus || innerMinus || trailingMinus) marker = "minus";
    else if (word) {
      const upper = word.toUpperCase();
      marker = upper === "CR" || upper === "CT" ? "cr" : upper === "OD" ? "od" : "dr";
    }
    // A lone "(" or ")" belongs to the surrounding text, not to the amount.
    let start = match.index;
    let end = match.index + raw.length;
    if (openParen && !closeParen) start += raw.indexOf(openParen) + 1;
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    out.push({ cents, marker, start, end, raw: text.slice(start, end) });
  }
  return out;
}

/** Whether a marker shows the printed amount as negative (a minus, parentheses, DR or overdrawn). */
export function isNegativeMarker(marker: AmountMarker): boolean {
  return marker === "minus" || marker === "parens" || marker === "dr" || marker === "od";
}

/**
 * A printed balance in the app's convention. A bank balance is negative when
 * shown with a minus, parentheses, DR or OD. A card balance is what is owed,
 * stored negative; a card balance shown as a credit (CR, minus or
 * parentheses) is money the card holds, positive.
 */
export function balanceFromToken(token: Pick<AmountToken, "cents" | "marker">, kind: "bank" | "card"): number {
  if (kind === "card") return token.marker === "cr" || token.marker === "minus" || token.marker === "parens" ? token.cents : -token.cents;
  return isNegativeMarker(token.marker) ? -token.cents : token.cents;
}

/** "$1,234.56" for notes; the screens format money themselves. */
export function formatStatementCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-CA")}.${String(abs % 100).padStart(2, "0")}`;
}
