/**
 * Readable form of a provider's record id. Wave's ids are base64 global ids
 * ("Business:<uuid>;Vendor:11324043" or "Bill:1976841315;Business:<uuid>");
 * people know the number, so show that and keep the raw id for copying.
 */
export function displayProviderExternalId(provider: string | undefined, externalId: string): string {
  if ((provider ?? "").toLowerCase() !== "wave") return externalId;
  let decoded: string;
  try {
    decoded = atob(externalId);
  } catch {
    return externalId;
  }
  const parts = decoded.split(";").map((part) => /^([A-Za-z]+):(.+)$/.exec(part)).filter((m): m is RegExpExecArray => m !== null);
  const record = parts.find((m) => m[1] !== "Business");
  return record ? record[2] : externalId;
}
