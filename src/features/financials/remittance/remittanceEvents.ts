/**
 * After a payment is confirmed, the screen that recorded it hands the
 * remittance advice it was offered to the page's prompt
 * (RemittancePromptHost): "Send Coastal Printing a remittance advice?".
 * Advice the vendor's setting sent automatically, or skipped, isn't asked
 * about; the prompt only says what happened.
 */
export type RemittanceOffer = { id: string; status: string; payeeName: string; to?: string; setting: string };

const EVENT = "societyer:remittance-offer";

export function offerRemittancePrompt(offers: ReadonlyArray<RemittanceOffer> | RemittanceOffer | null | undefined) {
  const list = (Array.isArray(offers) ? offers : offers ? [offers] : []).filter((offer): offer is RemittanceOffer => Boolean(offer?.id));
  if (!list.length || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<RemittanceOffer[]>(EVENT, { detail: list }));
}

export function onRemittanceOffer(listener: (offers: RemittanceOffer[]) => void) {
  const handler = (event: Event) => listener((event as CustomEvent<RemittanceOffer[]>).detail ?? []);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
