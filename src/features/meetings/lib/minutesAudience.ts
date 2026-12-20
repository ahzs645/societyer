import { inCameraFacts } from "../../../../shared/minutesPrivacy";

export const COPY_LABELS = { internal: "Internal", members: "Members", public: "Public" };
export type CopyAudience = keyof typeof COPY_LABELS;

export function copyAudience(value: string | null, standalone: boolean): CopyAudience {
  if (value === "internal" || value === "members") return value;
  return value === null && !standalone ? "internal" : "public";
}

/** Decide visibility before remapping section positions. Treat ambiguous private
 * business as withheld. A separate preview must never recover it from an agenda. */
export function withheldSections(minutes: any) {
  const facts = inCameraFacts(minutes);
  const hidden = new Set(facts.sectionIndexes);
  let privateGroup = false;
  for (const [i, section] of (minutes?.sections ?? []).entries()) {
    if (!section.depth) privateGroup = section.publicVisible === false;
    if (privateGroup || section.publicVisible === false || facts.unlocated) hidden.add(i);
  }
  return hidden;
}

/** Walk data, never HTML. Keep machine-readable dates, references and enum values intact. */
export function scrubCopy<T>(value: T, scrub: (text: string) => string): T {
  return JSON.parse(JSON.stringify(value), (key, entry) => {
    if (typeof entry !== "string" || /(?:Id|At|ISO)$|^(type|status|outcome|timeZone|resolutionType)$/.test(key)) return entry;
    return scrub(entry);
  });
}
