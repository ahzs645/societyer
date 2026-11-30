import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../lib/convexApi";
import { useToast } from "../../../components/Toast";

type Option = { id: string; label: string };
type Settings = { reader: string; feedOwner: string | null; readers: Option[]; feeds: Option[]; recipients: Option[]; canShare: boolean };

export function FeedSettings({ societyId }: { societyId: string }) {
  const settings = useQuery(api.procurementFeeds.settings, { societyId }) as Settings | undefined;
  const select = useMutation(api.procurementFeeds.select), share = useMutation(api.procurementFeeds.share);
  const [recipient, setRecipient] = useState(""), [busy, setBusy] = useState(false);
  const toast = useToast();
  if (!settings) return null;
  const save = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try { await operation(); toast.success("Procurement settings saved"); }
    catch (error) { toast.error("Couldn't save procurement settings", error instanceof Error ? error.message : undefined); }
    finally { setBusy(false); }
  };
  return <section className="card procurement-review__state">
    <div className="card__head"><h2 className="card__title">Connection and feed</h2></div>
    <div className="card__body col">
      <label>BC Bid feed
        <select className="input" disabled={busy} value={settings.feedOwner ?? ""} onChange={e => {
          const feedOwner = e.currentTarget.value || null;
          void save(() => select({ societyId, feedOwner }));
        }}>
          <option value="">This workspace’s publication</option>
          {settings.feedOwner && !settings.feeds.some(feed => feed.id === settings.feedOwner) && <option value={settings.feedOwner}>Unavailable shared feed</option>}
          {settings.feeds.map(feed => <option key={feed.id} value={feed.id}>{feed.label} · shared feed</option>)}
        </select>
      </label>
      {settings.feedOwner ? <p>Shared notices and attachments use the publisher’s connection. Your triage and tasks belong to this workspace.</p> : <label>SharePoint connection
        <select className="input" disabled={busy} value={settings.reader} onChange={e => {
          const reader = e.currentTarget.value;
          void save(() => select({ societyId, reader, feedOwner: null }));
        }}>
          {!settings.readers.some(item => item.id === settings.reader) && <option value={settings.reader}>Unavailable connection</option>}
          {settings.readers.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
      <p className="muted">To receive a feed, give its administrator this workspace ID: <code>{societyId}</code>.</p>
      {settings.canShare && <form className="col" onSubmit={event => {
        event.preventDefault();
        void save(async () => { await share({ societyId, recipient: recipient.trim(), enabled: true }); setRecipient(""); });
      }}>
        <label>Share this workspace’s published notices and attachments with
          <input className="input" placeholder="Recipient workspace ID" value={recipient} onChange={e => setRecipient(e.target.value)} />
        </label>
        <button className="btn" disabled={!recipient.trim() || busy}>Share feed</button>
      </form>}
      {settings.recipients.map(item => <div className="row" key={item.id}>{item.label}
        <button className="btn btn--ghost" disabled={busy} onClick={() => void save(() => share({ societyId, recipient: item.id, enabled: false }))}>Stop sharing</button>
      </div>)}
    </div>
  </section>;
}
