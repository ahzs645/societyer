type PublishedFunding = { amountText?: unknown; amountMinCents?: unknown; amountMaxCents?: unknown; currency?: unknown };

/** Source funding is descriptive; it never sets a workspace's requested budget. */
export function grantFundingAmount(source: PublishedFunding): string | undefined {
  if (typeof source.amountText === "string" && source.amountText.trim()) return source.amountText.trim();
  const cents = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const min = cents(source.amountMinCents), max = cents(source.amountMaxCents);
  if (min === undefined && max === undefined) return undefined;
  const currency = typeof source.currency === "string" && /^[A-Z]{3}$/.test(source.currency) ? ` ${source.currency}` : "";
  const amount = (value: number) => `${(value / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency}`;
  if (min !== undefined && max !== undefined) return min === max ? amount(min) : `${amount(min)} – ${amount(max)}`;
  return min !== undefined ? `From ${amount(min)}` : `Up to ${amount(max!)}`;
}
