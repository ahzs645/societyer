/**
 * Small recognizers for what a statement prints outside its transaction
 * table: who issued it, the account's last digits, whether it is a card
 * statement, the statement period, and the labelled balances and totals.
 * Each returns the value with the line it was read from, or nothing: a value
 * is never inferred from an unlabelled number.
 */
import { balanceFromToken, findAmounts, type AmountToken } from "./amounts";
import { findDates, foldText, isoDate, resolveDate, type DateToken } from "./dates";
import { displayLine, foldedLine, type PositionedLine } from "./text";
import type { ReadValue, StatementKind } from "./types";

/* ------------------------------------------------------------------ institution */

const INSTITUTIONS: Array<[RegExp, string]> = [
  [/\brbc\b|\broyal bank\b|\bbanque royale\b/, "RBC Royal Bank"],
  [/\btd canada trust\b|\btd bank\b|\bbanque td\b/, "TD Canada Trust"],
  [/\bbmo\b|\bbank of montreal\b|\bbanque de montreal\b/, "BMO Bank of Montreal"],
  [/\bscotiabank\b|\bbank of nova scotia\b|\bbanque scotia\b/, "Scotiabank"],
  [/\bcibc\b|\bcanadian imperial bank\b/, "CIBC"],
  [/\bnational bank\b|\bbanque nationale\b/, "National Bank"],
  [/\bdesjardins\b/, "Desjardins"],
  [/\bhsbc\b/, "HSBC"],
  [/\btangerine\b/, "Tangerine"],
  [/\bsimplii\b/, "Simplii Financial"],
  [/\beq bank\b/, "EQ Bank"],
  [/\batb financial\b/, "ATB Financial"],
  [/\blaurentian bank\b|\bbanque laurentienne\b/, "Laurentian Bank"],
  [/\bvancity\b|\bvancouver city savings\b/, "Vancity"],
  [/\bcoast capital\b/, "Coast Capital Savings"],
  [/\bservus\b/, "Servus Credit Union"],
  [/\bmeridian\b/, "Meridian Credit Union"],
  [/\balterna\b/, "Alterna Savings"],
  [/\bamerican express\b|\bamex\b/, "American Express"],
  [/\bcapital one\b/, "Capital One"],
  [/\bmbna\b/, "MBNA"],
  [/\brogers bank\b/, "Rogers Bank"],
  [/\bpc financial\b|\bpresident'?s choice financial\b/, "PC Financial"],
  [/\bcanadian tire bank\b|\bbanque canadian tire\b/, "Canadian Tire Bank"],
];

const GENERIC_INSTITUTION = /\b((?:[A-Z][A-Za-z&'.-]+\s){1,4})(Credit Union|Savings(?: Credit Union)?|Caisse populaire|Financial)\b|\b(Caisse (?:populaire |Desjardins )?(?:de |du |des |d')?[A-Z][\w'-]+(?: [A-Z][\w'-]+){0,2})/;

export function readInstitution(lines: readonly PositionedLine[]): ReadValue<string> | null {
  const early = lines.filter((line) => line.page === lines[0]?.page);
  for (const [scope, confidence] of [[early.slice(0, 15), 0.9], [lines, 0.75]] as const) {
    for (const line of scope) {
      const folded = foldedLine(line);
      for (const [pattern, name] of INSTITUTIONS) {
        if (pattern.test(folded)) return { value: name, text: displayLine(line), page: line.page, confidence };
      }
    }
  }
  for (const line of early.slice(0, 15)) {
    const match = GENERIC_INSTITUTION.exec(line.text.replace(/\t/g, " "));
    if (match) {
      const value = (match[3] ?? `${match[1]}${match[2]}`).replace(/\s+/g, " ").trim();
      return { value, text: displayLine(line), page: line.page, confidence: 0.7 };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ account digits */

const ACCOUNT_LABEL = /\b(?:account|acct|compte|card|carte|folio)\b\.?\s*(?:number|no|num|nbr|#|numero|n°|no\.)?\s*\.?\s*[:#]?\s*/i;
const NUMBER_RUN = /[\dXx*•·]{1,6}(?:[\s-]?[\dXx*•·]{1,6}){0,5}/;

/**
 * The last digits of the account or card number printed next to an account
 * label. Only the last four are kept, and the source text keeps only those.
 */
export function readAccountDigits(lines: readonly PositionedLine[]): ReadValue<string> | null {
  for (const line of lines) {
    const text = line.text.replace(/\t/g, " ");
    const labels = new RegExp(ACCOUNT_LABEL.source, "gi");
    for (let label = labels.exec(text); label; label = labels.exec(text)) {
      if (!label[0].length) break;
      const rest = text.slice(label.index + label[0].length);
      const run = NUMBER_RUN.exec(rest);
      if (!run || run.index > 2) continue;
      const digits = run[0].replace(/\D/g, "");
      if (digits.length < 3) continue;
      const last = digits.slice(-4);
      const masked = text.slice(0, label.index + label[0].length + run.index) + `•••• ${last}` + rest.slice(run.index + run[0].length);
      const confidence = /[Xx*•·]/.test(run[0]) || digits.length >= 6 ? 0.9 : 0.75;
      return { value: last, text: masked.replace(/\s+/g, " ").trim(), page: line.page, confidence };
    }
  }
  return null;
}

/** Account and card numbers in a line of text, reduced to their last four digits (for anything shown or kept). */
export function maskAccountNumbers(text: string): string {
  return text.replace(/\b\d(?:[\d -]{6,22})\d{4}\b/g, (match) => {
    const digits = match.replace(/\D/g, "");
    return digits.length >= 8 ? `•••• ${digits.slice(-4)}` : match;
  });
}

/* ------------------------------------------------------------------ kind */

const CARD_CUES = /\b(?:credit card|carte de credit|visa|mastercard|american express|amex|minimum payment|paiement minimum|payment due|date d'echeance|credit limit|limite de credit|available credit|credit disponible|purchases|achats|annual interest rate|cash advances?)\b/g;
const BANK_CUES = /\b(?:chequing|checking|savings|cheques?|cheque|epargne|deposits?|depots?|withdrawals?|retraits?|opening balance|closing balance|ending balance|balance forward|service charges?|pre-?authorized debit|e-?transfer|solde d'ouverture|solde de cloture|overdraft|decouvert|transit)\b/g;

/** "card" or "bank" from words only a card or a bank account statement prints; null when the text doesn't say. */
export function detectKind(lines: readonly PositionedLine[]): StatementKind | null {
  const text = lines.map(foldedLine).join("\n");
  const card = new Set(text.match(CARD_CUES) ?? []).size;
  const bank = new Set(text.match(BANK_CUES) ?? []).size;
  if (card >= 2 && card > bank) return "card";
  if (bank >= 2 && bank >= card) return "bank";
  return null;
}

/* ------------------------------------------------------------------ period */

export type PeriodRead = { start?: ReadValue<string>; end?: ReadValue<string> };

const PERIOD_KEYWORDS = /\b(?:statement period|period|periode|from|du|releve|statement from|covering|billing cycle|cycle|for the period)\b/;
const RANGE_SEPARATOR = /^\s*(?:to|through|thru|until|-|–|—|au|a|jusqu'au|jusqu'a)\s*$/i;
const ENDING_LABELS: Array<[RegExp, number]> = [
  [/\b(?:for the period ending|period ending|statement period ending|periode se terminant le|pour la periode se terminant le|period ended|se terminant le|terminee le)\b/, 0.88],
  [/\b(?:statement date|date du releve|closing date|date de fin|date de cloture)\b/, 0.7],
];

/** A date written without a year takes the year printed elsewhere on the same line (the period's end, usually). */
function rangeDates(text: string, first: DateToken, second: DateToken): { start: string; end: string } | null {
  const lineYear = /\b(19|20)\d{2}\b/.exec(text);
  const endYear = second.year ?? first.year ?? (lineYear ? Number(lineYear[0]) : undefined);
  if (!endYear) return null;
  const readPair = (dayFirst: boolean) => {
    const pick = (token: DateToken) => (dayFirst && token.alternate ? token.alternate : { month: token.month, day: token.day });
    const a = pick(first);
    const b = pick(second);
    const end = isoDate(endYear, b.month, b.day);
    // A period that crosses a year end ("Dec 15 to Jan 14, 2027") starts the year before.
    const startYear = first.year ?? (a.month > b.month ? endYear - 1 : endYear);
    const start = isoDate(startYear, a.month, a.day);
    if (!start || !end || start > end) return null;
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    return days <= 120 ? { start, end } : null;
  };
  const monthFirst = readPair(false);
  const dayFirst = first.alternate || second.alternate ? readPair(true) : null;
  if (monthFirst && dayFirst && (monthFirst.start !== dayFirst.start || monthFirst.end !== dayFirst.end)) return null;
  return monthFirst ?? dayFirst;
}

/**
 * The statement period: a range of two dates on a period line ("Statement
 * period: Nov 1 to Nov 30, 2026", "From 2026-11-01 To 2026-11-30", "Du 1er
 * novembre au 30 novembre 2026"), or the end alone ("For the period ending
 * November 30, 2026").
 */
export function readPeriod(lines: readonly PositionedLine[]): PeriodRead {
  const firstPage = lines[0]?.page;
  let best: (PeriodRead & { score: number }) | null = null;
  for (const line of lines) {
    const flat = line.text.replace(/\t/g, " ");
    const folded = foldText(flat);
    const dates = findDates(flat);
    const keyword = PERIOD_KEYWORDS.test(folded);
    for (let index = 0; index + 1 < dates.length; index++) {
      const [a, b] = [dates[index], dates[index + 1]];
      if (!RANGE_SEPARATOR.test(flat.slice(a.end, b.start))) continue;
      const range = rangeDates(flat, a, b);
      if (!range) continue;
      const confidence = keyword ? 0.92 : line.page === firstPage && line.index < 15 ? 0.7 : 0;
      if (!confidence || (best && best.score >= confidence)) continue;
      const source = displayLine(line);
      best = {
        score: confidence,
        start: { value: range.start, text: source, page: line.page, confidence },
        end: { value: range.end, text: source, page: line.page, confidence },
      };
    }
  }
  if (best) return { start: best.start, end: best.end };
  for (const [label, confidence] of ENDING_LABELS) {
    for (const line of lines) {
      const flat = line.text.replace(/\t/g, " ");
      const match = label.exec(foldText(flat));
      if (!match) continue;
      const date = findDates(flat).find((token) => token.start >= match.index && token.year);
      const value = date ? isoDate(date.year!, date.month, date.day) : null;
      if (!value || date?.alternate) continue;
      return { end: { value, text: displayLine(line), page: line.page, confidence } };
    }
  }
  return {};
}

/* ------------------------------------------------------------------ labelled balances and totals */

export type LabelKind = "opening" | "closing" | "deposits" | "withdrawals" | "carry";

const LABELS: Array<[LabelKind, RegExp]> = [
  // A page's carried balance is not the statement's opening or closing balance.
  ["carry", /\b(?:balance carried forward|carried forward|balance forward from previous page|solde a reporter|a reporter|report de la page precedente|solde reporte de la page)\b/],
  ["opening", /\b(?:opening balance|beginning balance|starting balance|balance brought forward|brought forward|balance forward|previous statement balance|previous balance|balance from (?:your )?(?:last|previous) statement|last statement balance|solde d'ouverture|solde initial|solde precedent|solde anterieur|solde reporte|ancien solde|solde au debut(?: de la periode)?|solde de debut)\b/],
  ["closing", /\b(?:closing balance|ending balance|end balance|new balance|new statement balance|statement balance|balance at end of period|solde de cloture|solde final|nouveau solde|solde a la fin(?: de la periode)?|solde de fin(?: de periode)?)\b/],
  ["deposits", /\b(?:total deposits(?: and credits)?|total deposits & credits|deposits (?:and|&) (?:other )?credits|total credits|(?:plus|add) deposits|payments (?:and|&) (?:other )?credits|total payments (?:and|&) credits|total des depots|depots (?:et|&) credits|total des credits|paiements (?:et|&) credits|plus depots)\b/],
  ["withdrawals", /\b(?:total withdrawals(?: and debits)?|total withdrawals & debits|withdrawals (?:and|&) (?:other )?debits|total debits|(?:less|minus) withdrawals|total (?:cheques|checks) (?:and|&) debits|cheques (?:and|&) debits|purchases (?:and|&) (?:other )?(?:debits|charges)|total (?:new )?(?:charges|purchases)|total des retraits|retraits (?:et|&) debits|total des debits|achats (?:et|&) (?:debits|autres frais)|cheques et debits|moins retraits)\b/],
];

/** Plain one-word labels, read only on a summary line (one amount, outside the transaction table). */
const PLAIN_LABELS: Array<[LabelKind, RegExp]> = [
  ["deposits", /^(?:deposits?|credits?|depots?|credits)\b/],
  ["withdrawals", /^(?:withdrawals?|debits?|retraits?|debits)\b/],
];

export type LabelHit = { kind: LabelKind; start: number; end: number };

/** Labels on a line, left to right (folded text offsets equal the line's offsets: folding keeps lengths for Latin text). */
export function labelsOn(line: Pick<PositionedLine, "text">): LabelHit[] {
  const folded = foldText(line.text.replace(/\t/g, " "));
  const hits: LabelHit[] = [];
  for (const [kind, pattern] of LABELS) {
    const re = new RegExp(pattern.source, "g");
    for (let match = re.exec(folded); match; match = re.exec(folded)) {
      const start = match.index;
      const end = start + match[0].length;
      if (hits.some((hit) => start < hit.end && end > hit.start)) continue;
      hits.push({ kind, start, end });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

export function plainLabelOn(line: Pick<PositionedLine, "text">): LabelHit | null {
  const folded = foldText(line.text.replace(/\t/g, " ")).trimStart();
  const offset = line.text.length - line.text.trimStart().length;
  for (const [kind, pattern] of PLAIN_LABELS) {
    const match = pattern.exec(folded);
    if (match) return { kind, start: offset, end: offset + match[0].length };
  }
  return null;
}

export type LabelledAmount = { kind: LabelKind; token: AmountToken; amountsOnLine: number; line: PositionedLine; labelEnd: number };

/** For each label on a line, the first amount after it and before the next label. */
export function labelledAmounts(line: PositionedLine, hits: readonly LabelHit[]): LabelledAmount[] {
  const amounts = findAmounts(line.text);
  return hits.flatMap((hit, index) => {
    const limit = hits[index + 1]?.start ?? line.text.length;
    const token = amounts.find((amount) => amount.start >= hit.end && amount.end <= limit);
    return token ? [{ kind: hit.kind, token, amountsOnLine: amounts.length, line, labelEnd: hit.end }] : [];
  });
}

/** A balance read beside its label, in the app's convention. */
export function labelledBalance(hit: LabelledAmount, kind: StatementKind, confidence: number): ReadValue<number> {
  return { value: balanceFromToken(hit.token, kind), text: displayLine(hit.line), page: hit.line.page, confidence };
}

/** A total read beside its label, as printed (positive). */
export function labelledTotal(hit: LabelledAmount, confidence: number): ReadValue<number> {
  return { value: hit.token.cents, text: displayLine(hit.line), page: hit.line.page, confidence };
}

/** A date printed in the label of a balance line ("Opening balance on Nov 1, 2026"), resolved against the period. */
export function dateInLabel(hit: LabelledAmount, context: { start?: string; end?: string }): string | null {
  const before = hit.line.text.slice(0, hit.token.start);
  const token = findDates(before).find((date) => date.start >= Math.max(0, hit.labelEnd - 40));
  if (!token || token.alternate) return null;
  return resolveDate(token, context);
}
