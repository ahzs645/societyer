import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { useRef, useState } from "react";
import { FileUp, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { usePermissionedMutation } from "../../hooks/usePermissionedMutation";
import { Select } from "../../components/Select";
import { Field } from "../../components/ui";
import { Money } from "../../components/Money";
import { useConfirm } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDateTime, pluralize } from "../../lib/format";
import { errorMessage } from "../bills/types";
import { PAYABLE_SOURCE_ADAPTERS, payableSourceAdapter } from "../../../shared/payables/registry";
import type { PayableParseResult } from "../../../shared/payables/contract";
import type { PayableSourceView, PayablesWorkspace } from "./types";

const MAX_FILE_BYTES = 10 * 1024 * 1024;

async function sha256(text: string): Promise<string | undefined> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

/**
 * The Payouts page's sources: each connected app, "Import file" (the file is
 * read in the browser by the source's adapter and previewed before anything
 * is saved), "Add a source" and remove.
 */
type Preview = { sourceId: string; fileName: string; contentHash?: string; result: PayableParseResult; repeatOf?: string };

export function PayoutSourcesCard({ societyId, workspace, canWrite }: { societyId: Id<"societies">; workspace: PayablesWorkspace | undefined; canWrite: boolean }) {
  const create = usePermissionedMutation(api.payables.createSource, canWrite);
  const importItems = usePermissionedMutation(api.payables.importItems, canWrite);
  const removeSource = usePermissionedMutation(api.payables.removeSource, canWrite);
  const toast = useToast();
  const confirm = useConfirm();
  const fileInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [adapterId, setAdapterId] = useState<string>(PAYABLE_SOURCE_ADAPTERS[0].id);
  const [name, setName] = useState("");
  const [pickFor, setPickFor] = useState<PayableSourceView | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [working, setWorking] = useState(false);

  const sources = workspace?.sources ?? [];

  const addSource = async () => {
    setWorking(true);
    try {
      await create({ societyId, adapterId, name: name.trim() || payableSourceAdapter(adapterId)?.label || "Source" });
      setAdding(false);
      setName("");
      toast.success("Source added", "Use Import file to bring in what it says you owe.");
    } catch (error) {
      toast.error("Couldn't add the source", errorMessage(error));
    } finally {
      setWorking(false);
    }
  };

  const chooseFile = (source: PayableSourceView) => {
    setPickFor(source);
    setPreview(null);
    if (fileInput.current) {
      fileInput.current.accept = payableSourceAdapter(source.adapterId)?.accept ?? ".csv,.json";
      fileInput.current.click();
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file || !pickFor) return;
    if (fileInput.current) fileInput.current.value = "";
    const adapter = payableSourceAdapter(pickFor.adapterId);
    if (!adapter) return toast.error("This source can't read files");
    if (file.size > MAX_FILE_BYTES) return toast.error("That file is too large", "Choose a file under 10 MB.");
    const text = await file.text();
    const contentHash = await sha256(text);
    const repeat = contentHash ? pickFor.imports.find((row) => row.contentHash === contentHash) : undefined;
    setPreview({ sourceId: pickFor._id, fileName: file.name, contentHash, result: adapter.parseFile(text, file.name), repeatOf: repeat?.importedAtISO });
  };

  const runImport = async () => {
    if (!preview) return;
    setWorking(true);
    try {
      const done = (await importItems({
        societyId,
        sourceId: preview.sourceId as Id<"payableSources">,
        fileName: preview.fileName,
        contentHash: preview.contentHash,
        batchExternalId: preview.result.batchExternalId,
        skippedCount: preview.result.skipped.length,
        items: preview.result.items,
      })) as { added: number; updated: number; unchanged: number };
      toast.success("Imported", `${pluralize(done.added, "new item")}, ${done.updated} changed, ${done.unchanged} already up to date.`);
      setPreview(null);
    } catch (error) {
      toast.error("Couldn't import the file", errorMessage(error));
    } finally {
      setWorking(false);
    }
  };

  const remove = async (source: PayableSourceView) => {
    const ok = await confirm({
      title: `Remove ${source.name}?`,
      message: <p>Its {pluralize(source.itemCount, "imported item")} and the bank links you confirmed for them are removed. Bank lines stay as they are.</p>,
      confirmLabel: "Remove source",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await removeSource({ id: source._id as Id<"payableSources"> });
      if (preview?.sourceId === source._id) setPreview(null);
    } catch (error) {
      toast.error("Couldn't remove the source", errorMessage(error));
    }
  };

  const adapter = payableSourceAdapter(adapterId);
  const previewSource = preview ? sources.find((source) => source._id === preview.sourceId) : undefined;

  return (
    <div className="card payout-sources">
      <div className="card__head">
        <h2 className="card__title">Where it's owed</h2>
        {canWrite && !adding && (
          <button type="button" className="btn-action" onClick={() => setAdding(true)}>
            <Plus size={12} aria-hidden="true" /> Add a source
          </button>
        )}
      </div>
      <div className="card__body col">
        <DocumentFileInput ref={fileInput} type="file" hidden onChange={(event) => void readFile(event.target.files?.[0])} />
        {workspace && sources.length === 0 && !adding && (
          <p className="muted">Add the app that tracks what you owe people, such as OTE manager for contributor payments, or any app that can export a spreadsheet.</p>
        )}
        {sources.map((source) => (
          <div key={source._id} className="payout-source">
            <div className="payout-source__main">
              <div className="payout-match__title">{source.name}</div>
              <div className="muted payout-items">
                {source.adapterLabel} · {pluralize(source.itemCount, "item")}
                {source.lastImportAtISO ? ` · last import ${formatDateTime(source.lastImportAtISO)}` : " · nothing imported yet"}
              </div>
            </div>
            {canWrite && (
              <div className="payout-match__actions">
                <button type="button" className="btn-action" disabled={working} onClick={() => chooseFile(source)}>
                  <FileUp size={12} aria-hidden="true" /> Import file
                </button>
                <button type="button" className="btn-action" disabled={working} onClick={() => void remove(source)} aria-label={`Remove ${source.name}`}>
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        ))}

        {preview && (
          <div className="payout-preview">
            <div className="payout-match__title">{preview.fileName}{previewSource ? ` → ${previewSource.name}` : ""}</div>
            <p>
              {pluralize(preview.result.items.length, "item")} found
              {preview.result.items.length > 0 && <> totalling <Money cents={preview.result.items.reduce((sum, item) => sum + item.amountCents, 0)} /></>}
              {preview.result.skipped.length > 0 && `, ${preview.result.skipped.length} left out`}.
            </p>
            {preview.repeatOf && <p className="muted">You imported this same file on {formatDateTime(preview.repeatOf)}. Importing it again changes nothing.</p>}
            {preview.result.warnings.length > 0 && (
              <ul className="payout-items payout-items--list">
                {preview.result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            )}
            {preview.result.skipped.length > 0 && (
              <details>
                <summary className="muted">What was left out</summary>
                <ul className="payout-items payout-items--list">
                  {preview.result.skipped.slice(0, 20).map((skip, index) => <li key={`${skip.ref}-${index}`}>{skip.ref}: {skip.reason}</li>)}
                  {preview.result.skipped.length > 20 && <li className="muted">and {preview.result.skipped.length - 20} more</li>}
                </ul>
              </details>
            )}
            <div className="payout-match__actions">
              <button type="button" className="btn-action btn-action--primary" disabled={working || preview.result.items.length === 0} onClick={() => void runImport()}>
                <FileUp size={12} aria-hidden="true" /> Import {pluralize(preview.result.items.length, "item")}
              </button>
              <button type="button" className="btn-action" disabled={working} onClick={() => setPreview(null)}>Cancel</button>
            </div>
          </div>
        )}

        {adding && (
          <div className="payout-preview">
            <Field label="Kind of source">
              <Select value={adapterId} onChange={setAdapterId} options={PAYABLE_SOURCE_ADAPTERS.map((option) => ({ value: option.id, label: option.label }))} />
            </Field>
            {adapter && <p className="muted">{adapter.summary} {adapter.fileHelp}</p>}
            <Field label="Name">
              <input className="input" value={name} placeholder={adapter?.label} maxLength={80} onChange={(event) => setName(event.target.value)} />
            </Field>
            <div className="payout-match__actions">
              <button type="button" className="btn-action btn-action--primary" disabled={working} onClick={() => void addSource()}>
                <Plus size={12} aria-hidden="true" /> Add source
              </button>
              <button type="button" className="btn-action" disabled={working} onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
