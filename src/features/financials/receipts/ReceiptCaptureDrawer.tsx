import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { Copy, FileSearch, Mail, RefreshCw } from "lucide-react";
import { api } from "@/lib/convexApi";
import { Badge, Drawer, Field } from "../../../components/ui";
import { Toggle } from "../../../components/Controls";
import { useConfirm } from "../../../components/Modal";
import { useToast } from "../../../components/Toast";
import { formatDate } from "../../../lib/format";
import { errorMessage } from "../banking/types";
import { isLocalDataRuntime } from "../../../lib/staticRuntime";
import { useReceiptReading, type PaperlessConnectionInfo } from "./useReceiptReading";
import type { ReceiptCaptureSettings } from "./types";

type ConnectionRow = { status?: string; mode?: "server" | "browser"; baseUrl?: string } | null;

/**
 * Receipt inbox settings: the secret address receipts can be forwarded to,
 * which senders it accepts, adding a receipt that is already in Paperless,
 * and whether receipt text may be read by the workspace's AI provider.
 */
export function ReceiptCaptureDrawer({ societyId, canWrite, settings, demo, onClose }: { societyId: string; canWrite: boolean; demo: boolean; settings: ReceiptCaptureSettings | undefined; onClose: () => void }) {
  const createAddress = useAction(api.receiptCaptureActions.makeEmailAddress);
  const turnOff = useMutation(api.receiptCapture.turnOffEmailIn);
  const setSenders = useMutation(api.receiptCapture.setAllowedSenders);
  const setAiReading = useMutation(api.receiptCapture.setAiReading);
  const connectionRow = useQuery(api.paperless.listConnection, { societyId }) as ConnectionRow | undefined;
  const reader = useReceiptReading(societyId);
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [senderEdits, setSendersText] = useState<string | null>(null);
  const [paperlessNumber, setPaperlessNumber] = useState("");
  const senders = senderEdits ?? settings?.allowedSenders.join("\n") ?? "";

  const connection: PaperlessConnectionInfo = connectionRow && connectionRow.status !== "disconnected" && (!isLocalDataRuntime() || connectionRow.mode === "browser") ? { mode: connectionRow.mode === "browser" ? "browser" : "server", baseUrl: connectionRow.baseUrl } : null;
  const canManage = Boolean(settings?.canManage);

  const run = async (label: string, work: () => Promise<unknown>, success?: string) => {
    setBusy(label);
    try {
      await work();
      if (success) toast.success(success);
    } catch (error: unknown) {
      toast.error(`Could not ${label}`, errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const newAddress = async () => {
    if (settings?.address) {
      const ok = await confirm({
        title: "Make a new address?",
        message: "The current address stops working at once. Anyone forwarding receipts needs the new one.",
        confirmLabel: "Make a new address",
      });
      if (!ok) return;
    }
    await run("make the address", () => createAddress({ societyId }), "Forwarding address ready");
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Address copied");
    } catch {
      toast.info("Select the address and copy it");
    }
  };

  const addPaperless = () => {
    const id = Number(paperlessNumber.trim());
    if (!connection || !Number.isSafeInteger(id) || id <= 0) {
      toast.error("Enter the Paperless document number, for example 1234");
      return;
    }
    void run("add the Paperless document", async () => {
      await reader.addFromPaperless(id, connection);
      setPaperlessNumber("");
    }, "Added to the inbox and read");
  };

  return (
    <Drawer open onClose={onClose} title="Email and reading" className="receipt-capture-drawer">
      <section className="receipt-capture__section" aria-labelledby="receipt-capture-email">
        <h3 id="receipt-capture-email"><Mail size={14} aria-hidden="true" /> Forward receipts by email</h3>
        {settings === undefined ? (
          <p className="muted">Loading…</p>
        ) : demo || !settings.deploymentEmailIn ? (
          <p className="muted">Forwarding by email isn't set up on this server. Whoever runs the server can turn it on.</p>
        ) : settings.address ? (
          <>
            <p className="muted">Forward receipts and bills to this address. PDFs and photos attached to the email are added to the inbox, and the details are read from the email.</p>
            <div className="receipt-capture__address">
              <code>{settings.address}</code>
              <button type="button" className="btn btn--sm" onClick={() => void copy(settings.address!)}><Copy size={12} aria-hidden="true" /> Copy</button>
            </div>
            <p className="muted receipt-capture__fine">Keep the address private.{settings.addressCreatedAtISO ? ` Created ${formatDate(settings.addressCreatedAtISO)}.` : ""}</p>
            {canManage && (
              <div className="receipt-capture__row">
                <button type="button" className="btn btn--sm" disabled={Boolean(busy)} onClick={() => void newAddress()}><RefreshCw size={12} aria-hidden="true" /> Make a new address</button>
                <button type="button" className="btn btn--sm btn--ghost" disabled={Boolean(busy)} onClick={() => void run("turn off forwarding", () => turnOff({ societyId }), "Forwarding turned off")}>Turn off</button>
              </div>
            )}
          </>
        ) : settings.emailStorageAvailable === false ? (
          <p className="muted">Forwarding needs file storage enabled for this workspace.</p>
        ) : canManage ? (
          <>
            <p className="muted">Get a private address to forward receipts and bills to. Their PDFs and photos land in this inbox.</p>
            <button type="button" className="btn btn--sm btn--accent" disabled={Boolean(busy)} onClick={() => void newAddress()}><Mail size={12} aria-hidden="true" /> {busy === "make the address" ? "Making…" : "Make a forwarding address"}</button>
          </>
        ) : (
          <p className="muted">An admin can make a forwarding address for this workspace.</p>
        )}
        {settings?.deploymentEmailIn && !demo && (settings.emailStorageAvailable !== false || settings.address) && canManage && (
          <Field label="Only accept email from" hint="One address or @domain per line. Leave empty to accept anyone who has the address. Listed senders must pass the email provider's sender checks.">
            <textarea className="input receipt-capture__senders" rows={3} value={senders} disabled={Boolean(busy)} placeholder={"treasurer@example.org\n@example.org"} onChange={(event) => setSendersText(event.target.value)} />
          </Field>
        )}
        {settings?.deploymentEmailIn && !demo && (settings.emailStorageAvailable !== false || settings.address) && canManage && (
          <button type="button" className="btn btn--sm" disabled={Boolean(busy)} onClick={() => void run("save the senders", async () => {
            await setSenders({ societyId, senders: senders.split(/[\n,;]+/).map((line) => line.trim()).filter(Boolean) });
            setSendersText(null);
          }, "Senders saved")}>Save senders</button>
        )}
        {Boolean(settings?.recentMessages.length) && (
          <>
            <h4 className="receipt-capture__subhead">Recent emails</h4>
            <ul className="receipt-capture__messages">
              {settings!.recentMessages.map((message) => (
                <li key={message._id}>
                  <span className="receipt-capture__message-subject">{message.subject || "(no subject)"}</span>
                  <span className="muted">{message.fromAddress ?? "Unknown sender"} · {formatDate(message.receivedAtISO)}</span>
                  <span>
                    <Badge tone={message.status === "accepted" ? "success" : message.status === "rejected" ? "warn" : "neutral"}>
                      {message.status === "accepted" ? `${message.acceptedCount} added` : message.status === "rejected" ? "Not added" : "Receiving"}
                    </Badge>
                    {message.reason ? <span className="muted"> {message.reason}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {connection && (
        <section className="receipt-capture__section" aria-labelledby="receipt-capture-paperless">
          <h3 id="receipt-capture-paperless"><FileSearch size={14} aria-hidden="true" /> Add from Paperless</h3>
          <p className="muted">
            Add a receipt that is already in Paperless by its document number. Paperless's text is read to fill in the details; the file stays in Paperless.
            {connection.mode === "browser" ? " This workspace reaches Paperless from browsers on its own network, so use a computer on that network." : ""}
          </p>
          <div className="receipt-capture__row">
            <input className="input input--sm receipt-capture__number" inputMode="numeric" aria-label="Paperless document number" placeholder="Document number" value={paperlessNumber} disabled={!canWrite || Boolean(busy)} onChange={(event) => setPaperlessNumber(event.target.value.replace(/\D/g, ""))} />
            <button type="button" className="btn btn--sm" disabled={!canWrite || Boolean(busy) || !paperlessNumber} onClick={addPaperless}>{busy === "add the Paperless document" ? "Adding…" : "Add"}</button>
          </div>
        </section>
      )}

      <section className="receipt-capture__section" aria-labelledby="receipt-capture-ai">
        <h3 id="receipt-capture-ai">Reading with AI</h3>
        <p className="muted">
          Receipts are read here with built-in rules. If you turn this on, someone can ask the workspace's AI provider to read a receipt's text when the rules miss something. Only the text is sent, never the file, and card numbers, phone numbers and emails are hidden first.
        </p>
        {demo || isLocalDataRuntime() ? (
          <p className="muted">Reading with AI needs a connected workspace. It isn't available on this device or in the demo.</p>
        ) : (
          <Toggle
            checked={Boolean(settings?.aiReadingEnabled)}
            disabled={!canManage || Boolean(busy) || settings === undefined}
            onChange={(enabled) => void run("change AI reading", () => setAiReading({ societyId, enabled }), enabled ? "AI reading turned on" : "AI reading turned off")}
            label="Allow reading receipt text with AI"
            hint={canManage ? "Off unless you turn it on." : "Only an admin can change this."}
          />
        )}
      </section>
    </Drawer>
  );
}
