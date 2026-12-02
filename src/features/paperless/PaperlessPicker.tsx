import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ExternalLink, FileText } from "lucide-react";
import type { PaperlessItem, PaperlessPage } from "../../../shared/paperless/picker";
import { fileMatchesAccept, formatBytes } from "../../components/FileDropZone";
import { Modal } from "../../components/Modal";
import type { PickerTarget } from "./PaperlessPickerContext";
import type { PickerClient } from "./pickerClient";

const PdfPreview = lazy(() => import("../../components/PdfPreview").then(module => ({ default: module.PdfPreview })));
const message = (error: unknown) => error instanceof Error ? error.message : "Paperless couldn't read the document.";

function Preview({ item, client }: { item: PaperlessItem; client: PickerClient }) {
  const [pdf, setPdf] = useState<Blob | null>(null);
  const [image, setImage] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void (async () => {
      try {
        const blob = await client.preview(item.id, controller.signal);
        if (controller.signal.aborted) return;
        if (blob.type.split(";")[0] === "application/pdf") setPdf(blob);
        else if (blob.type.startsWith("image/")) { url = URL.createObjectURL(blob); setImage(url); }
        else if (blob.type.startsWith("text/") || blob.type.startsWith("application/json")) {
          const excerpt = await blob.slice(0, 16_384).text();
          if (!controller.signal.aborted) setText(excerpt + (blob.size > 16_384 ? "…" : ""));
        } else setError("Open the original in Paperless to preview this format.");
      } catch (err) { if (!controller.signal.aborted) setError(message(err)); }
    })();
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [client, item.id]);
  return <section className="paperless-picker__preview" aria-label="Document preview">
    <strong>{item.title}</strong>
    <span className="muted">{item.fileName} · #{item.id}{item.date && ` · ${item.date}`}</span>
    <a href={item.url} target="_blank" rel="noopener noreferrer">Open in Paperless <ExternalLink size={12} /></a>
    {pdf ? <Suspense fallback={<p role="status">Loading PDF viewer…</p>}><PdfPreview blob={pdf} fitToPage /></Suspense> :
      image ? <img src={image} alt={`Preview of ${item.title}`} /> :
      text !== null ? <pre>{text}</pre> : <p role="status">{error || "Loading preview…"}</p>}
  </section>;
}

export default function PaperlessPicker({ client, target, onClose }: { client: PickerClient; target: PickerTarget; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<PaperlessPage | null>(null);
  const [selected, setSelected] = useState<PaperlessItem | null>(null);
  const [selection, setSelection] = useState<PaperlessItem[]>([]);
  const [error, setError] = useState("");
  const [attaching, setAttaching] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const { input, chooseDevice, maxBytes } = target;
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await client.search(query, page, controller.signal);
        if (controller.signal.aborted) return;
        setResults(response);
        if (response.items.length === 1) setSelected(response.items[0]);
      } catch (err) { if (!controller.signal.aborted) setError(message(err)); }
    }, query ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, page, client]);

  function resetResults() {
    setError(""); setResults(null); setSelected(null);
  }
  const chosen = selection.length ? selection : selected ? [selected] : [];
  async function attach() {
    if (pending.current || !chosen.length) return;
    const controller = new AbortController();
    pending.current = controller;
    setAttaching(true);
    setError("");
    try {
      if (!input.isConnected || input.matches(":disabled")) throw new Error("This field is no longer available.");
      if (target.onPaperlessLinks) {
        for (const item of chosen) {
          if (input.accept && !fileMatchesAccept({ name: item.fileName, type: item.mimeType || "" }, input.accept)) {
            throw new Error(`${item.fileName} isn't supported here. Choose a file matching ${input.accept}.`);
          }
        }
        await target.onPaperlessLinks(chosen.map(item => client.selection(item)));
        if (!controller.signal.aborted) onClose();
        return;
      }
      const files = new DataTransfer();
      for (const item of chosen) {
        const checkSize = maxBytes === undefined ? undefined : (size: number) => {
          if (size > maxBytes) throw new Error(`${item.fileName} exceeds the ${formatBytes(maxBytes)} limit.`);
        };
        const file = await client.original(item, controller.signal, checkSize);
        if (controller.signal.aborted) return;
        if (!fileMatchesAccept(file, input.accept)) throw new Error(`${file.name} isn't supported here. Choose a file matching ${input.accept}.`);
        files.items.add(file);
      }
      if (!input.isConnected || input.matches(":disabled")) throw new Error("This upload field is no longer available.");
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      onClose();
    } catch (err) {
      if (!controller.signal.aborted) setError(message(err));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setAttaching(false);
    }
  }
  let attachLabel = attaching ? "Getting file…" : chosen.length > 1 ? "Use selected file copies" : "Use a file copy";
  if (target.onPaperlessLinks) attachLabel = attaching ? "Linking…" : chosen.length > 1 ? "Link selected documents" : "Link this document";
  return <Modal open onClose={onClose} title={chooseDevice ? "Choose a file" : "Choose from Paperless"} size="lg"
    footer={<>
      {chooseDevice && <button type="button" className="btn" disabled={attaching} onClick={() => { onClose(); if (input.isConnected && !input.matches(":disabled")) chooseDevice(); }}>Choose from device</button>}
      <button type="button" className="btn" onClick={onClose}>Cancel</button>
      <button type="button" className="btn btn--accent" disabled={!chosen.length || attaching} onClick={() => void attach()}>
        {attachLabel}
      </button>
    </>}>
    <div className="paperless-picker">
      <label><span className="field__label">Search Paperless</span><input className="input" type="search" autoFocus maxLength={2000}
        placeholder="Title, document number, or Paperless link" value={query} disabled={attaching}
        onChange={event => { resetResults(); setQuery(event.target.value); setPage(1); }} /></label>
      {error && <p className="field__error" role="alert">{error}</p>}
      <div className="paperless-picker__columns">
        <div className="paperless-picker__results">
          {results?.items.map(item => <button key={item.id} type="button" className="btn paperless-picker__result"
            disabled={attaching} aria-pressed={selected?.id === item.id} onClick={() => { setSelected(item); setError(""); }}>
            <FileText size={15} aria-hidden="true" /><span>{item.title}<small>#{item.id}{item.date && ` · ${item.date}`}</small></span>
          </button>)}
          {!results && !error && <p role="status">Searching Paperless…</p>}
          {results && !results.items.length && <p role="status">No documents found.</p>}
          {results && (page > 1 || results.more) && <div className="paperless-picker__pages">
            <button type="button" className="btn btn--sm" disabled={attaching || page === 1} onClick={() => { resetResults(); setPage(page - 1); }}>Previous</button>
            <button type="button" className="btn btn--sm" disabled={attaching || !results.more} onClick={() => { resetResults(); setPage(page + 1); }}>Next</button>
          </div>}
        </div>
        {!selected && !!results?.items.length && <p className="muted">Select a document to preview it.</p>}
        {selected && <div><Preview key={selected.id} item={selected} client={client} />
          {input.multiple && <button className="btn btn--sm" type="button" disabled={attaching || selection.some(item => item.id === selected.id)}
            onClick={() => setSelection([...selection, selected])}>Add to selection</button>}
        </div>}
      </div>
      {selection.length > 0 && <div aria-label="Selected documents">{selection.map(item => <button type="button" className="btn btn--sm" key={item.id} disabled={attaching}
        aria-label={`Remove ${item.title} from selection`} onClick={() => setSelection(selection.filter(row => row.id !== item.id))}>{item.title} ×</button>)}</div>}
    </div>
  </Modal>;
}
