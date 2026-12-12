import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { usePermissions } from "@/hooks/usePermissions";
import { Modal, useConfirm } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { convexAuthSiteUrl } from "@/lib/convexSite";
import { copyTextToClipboard } from "@/lib/regulatoryCitations";
import { relative } from "@/lib/format";
import { BUILT_IN_GRANT_SOURCES } from "../../../../shared/grantSourceLibrary";
import type { GrantSourceReceipt } from "../../../../shared/grantDiscovery/protocol";

const INITIAL_SOURCES = ["cihr-researchnet", "bc-arts-council", "pacifican-funding", "northern-development-initiative-trust", "innovate-bc"];
const sourceName = (id: string) => BUILT_IN_GRANT_SOURCES.find(source => source.libraryKey === id)?.name ?? id;
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
type Settings = { enabled: boolean; sourceIds: string[]; createdAt: number; lastUsedAt: number | null; latestPublicationId: string | null; latestResult: { inserted: number; updated: number; unchanged: number; stale: number; committedAtISO: string } | null; sourceHealth: { sourceId: string; updatedAt: number; receipt: GrantSourceReceipt }[] };

/** Only hosted administrators pair the server; keys live in memory until this dialog closes. */
export function GrantPublisherConnectionPanel({ societyId }: { societyId: string }) {
  const permissions = usePermissions(), canManage = permissions.can("settings:write");
  const settings = useQuery(api.grantPublisher.settings, canManage ? { societyId } : "skip") as Settings | null | undefined;
  const configure = useMutation(api.grantPublisher.configure), revoke = useMutation(api.grantPublisher.revoke);
  const confirm = useConfirm(), toast = useToast();
  const [selected, setSelected] = useState<string[]>(INITIAL_SOURCES);
  const [busy, setBusy] = useState(false), [pairing, setPairing] = useState<{ societyId: string; origin: string; key: string } | null>(null);
  const pairingScope = useRef({ societyId, canManage });
  // Retire pending secret responses immediately on a scope change, even before
  // effects run. An old workspace's response must never reopen the new dialog.
  if (pairingScope.current.societyId !== societyId || pairingScope.current.canManage !== canManage) pairingScope.current = { societyId, canManage };
  useEffect(() => {
    if (pairingScope.current.societyId !== societyId || pairingScope.current.canManage !== canManage) pairingScope.current = { societyId, canManage };
    return () => { pairingScope.current = { societyId: "", canManage: false }; };
  }, [societyId, canManage]);
  const selectedIds = settings?.sourceIds.join("|") ?? "";
  useEffect(() => { setSelected(selectedIds ? selectedIds.split("|") : INITIAL_SOURCES); }, [selectedIds, societyId]);
  useEffect(() => { setPairing(null); }, [societyId, canManage]);
  if (!canManage || settings === undefined) return null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { toast.error("Couldn't update the grants connection", error instanceof Error ? error.message : undefined); }
    finally { setBusy(false); }
  };
  const create = async () => {
    const scope = pairingScope.current;
    if (settings && !await confirm({ title: "Replace the grants pairing key?", message: "The existing key stops working immediately. Enter the new key in the Zoer grants plugin to publish again.", confirmLabel: "Replace key", tone: "warn" })) return;
    if (pairingScope.current !== scope) return;
    await run(async () => {
      const url = new URL(convexAuthSiteUrl());
      if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/") throw new Error("Set a public HTTPS Convex site address before pairing Zoer.");
      const key = hex(crypto.getRandomValues(new Uint8Array(32)));
      const keyHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));
      await configure({ societyId, keyHash, sourceIds: selected });
      if (pairingScope.current === scope) setPairing({ societyId, origin: url.origin, key });
    });
  };
  const remove = async () => {
    if (!await confirm({ title: "Remove the grants connection?", message: "Zoer will need a new pairing key to publish again. Collected opportunities and your pipeline remain available.", confirmLabel: "Remove", tone: "danger" })) return;
    await run(async () => { await revoke({ societyId }); setPairing(null); });
  };
  const copy = async (value: string) => {
    if (await copyTextToClipboard(value)) toast.success("Copied");
    else toast.error("Clipboard unavailable", "Select the field and copy it instead.");
  };
  const dirty = [...selected].sort().join("|") !== [...(settings?.sourceIds ?? INITIAL_SOURCES)].sort().join("|");
  const choices = Array.from(new Set([...INITIAL_SOURCES, ...(settings?.sourceIds ?? [])]));
  const latest = settings?.latestResult;
  const visiblePairing = pairing?.societyId === societyId ? pairing : null;
  return <section className="card col" aria-label="Zoer grant discovery" style={{ gap: 12, marginBottom: 20 }}>
    <div>
      <h2 className="card__title">Zoer grant discovery</h2>
      <p className="muted">Collect funder listings in Zoer, then publish a checked snapshot to this discovery queue. Use Add to pipeline on an opportunity when you want to pursue it.</p>
    </div>
    <p>{!settings ? "Not paired. Create a key and enter it in the Zoer grants plugin." : !settings.enabled ? "Publishing is turned off." : settings.lastUsedAt ? `Pairing key last used ${relative(settings.lastUsedAt)}.` : "Pairing key ready. Zoer has not used it yet."}</p>
    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ fontWeight: 600, marginBottom: 8 }}>Sources this connection can publish</legend>
      <div className="col" style={{ gap: 6 }}>
        {choices.map(id => <label key={id} className="row" style={{ gap: 8 }}><input type="checkbox" checked={selected.includes(id)} onChange={event => setSelected(values => event.target.checked ? [...values, id] : values.filter(value => value !== id))} />{sourceName(id)}</label>)}
      </div>
    </fieldset>
    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
      <button type="button" className="btn" disabled={busy || selected.length === 0} onClick={() => void create()}>{settings ? "Replace pairing key" : "Create pairing key"}</button>
      {settings && dirty && <button type="button" className="btn btn--accent" disabled={busy || selected.length === 0} onClick={() => void run(async () => { await configure({ societyId, sourceIds: selected }); })}>Save sources</button>}
      {settings && <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await configure({ societyId, enabled: !settings.enabled }); })}>{settings.enabled ? "Turn publishing off" : "Turn publishing on"}</button>}
      {settings && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void remove()}>Remove connection</button>}
    </div>
    {latest && <p className="muted">Last publication {relative(Date.parse(latest.committedAtISO))}: {latest.inserted} new, {latest.updated} updated, {latest.unchanged} unchanged{latest.stale ? `, ${latest.stale} older observations skipped` : ""}.</p>}
    {settings && settings.sourceHealth.length > 0 && <div className="col" style={{ gap: 8 }}>
      <h3 className="card__title">Last source checks</h3>
      {settings.sourceHealth.map(({ sourceId, receipt }) => <div key={sourceId}>
        <strong>{sourceName(sourceId)}</strong>: {receipt.status} · {receipt.recordsFound} entries · {receipt.detailsProcessed} detail pages · {receipt.documentsProcessed} documents · {relative(Date.parse(receipt.observedAtISO))}
        {receipt.warnings.map((warning, index) => <p key={index} className="muted" style={{ margin: "4px 0" }}>{warning}</p>)}
      </div>)}
    </div>}
    <Modal open={visiblePairing !== null} onClose={() => setPairing(null)} title="Pair the Zoer grants plugin" size="md" dismissOnBackdrop={false} footer={<button type="button" className="btn btn--accent" onClick={() => setPairing(null)}>Done</button>}>
      <p>In Zoer, open the grants plugin’s Societyer connection form. Copy these two values. The pairing key is shown only once.</p>
      {visiblePairing && <div className="col" style={{ gap: 12 }}>
        <label className="col" style={{ gap: 4 }}>Societyer address<input className="input mono" value={visiblePairing.origin} readOnly onFocus={event => event.currentTarget.select()} /><button type="button" className="btn" onClick={() => void copy(visiblePairing.origin)}>Copy address</button></label>
        <label className="col" style={{ gap: 4 }}>Pairing key<input className="input mono" value={visiblePairing.key} readOnly autoComplete="off" onFocus={event => event.currentTarget.select()} /><button type="button" className="btn" onClick={() => void copy(visiblePairing.key)}>Copy pairing key</button></label>
        <p className="muted">After connecting, collect the selected sources, prepare a publication and publish it to this workspace.</p>
      </div>}
    </Modal>
  </section>;
}
