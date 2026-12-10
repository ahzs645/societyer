import { useEffect, useMemo, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Link } from "react-router-dom";
import { api } from "@/lib/convexApi";
import type { Id } from "../../../convex/_generated/dataModel";
import { Drawer, Field } from "@/components/ui";
import { useDocumentUpload } from "@/hooks/useDocumentUpload";
import { fileDigest, readWorkbookEvidence, type WorkbookAsset, type WorkbookEvidence } from "./assetWorkbook";
import "./assetWorkbookImport.css";

type Asset = { _id: Id<"assets">; name: string; assetTag: string; serialNumber?: string; status: string };
type Decision = { action: "create" | "link" | "hold"; assetId?: Id<"assets"> };

const keyText = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
function suggestion(row: WorkbookAsset, assets: Asset[]): Decision {
  if (row.quantity === null) return { action: "hold" };
  const matches = assets.filter((asset) =>
    (row.tag && keyText(row.tag) === keyText(asset.assetTag)) ||
    (row.serial && keyText(row.serial) === keyText(asset.serialNumber || "")) ||
    keyText(row.name) === keyText(asset.name));
  if (matches.length === 1) return { action: "link", assetId: matches[0]._id };
  return { action: matches.length ? "hold" : "create" };
}

function formValues(row: WorkbookAsset, digest: string) {
  const parts = row.section.split(";").map((value) => value.trim());
  const category = parts.at(-1) ?? "";
  const targetCategory = /furniture/i.test(category) ? "Furniture"
    : /computer|electronics/i.test(category) ? "IT"
    : /appliance|tool|hardware/i.test(category) ? "Program equipment" : "Other";
  return {
    name: row.name,
    tag: row.tag || `XLSX-${digest.slice(0, 10)}-${Array.from(row.sheet).reduce((code, char) => (Math.imul(code, 31) + char.charCodeAt(0)) >>> 0, 0).toString(36)}-${row.row}`,
    serial: row.serial,
    category: targetCategory,
    location: [...new Set([parts[0], row.location].filter(Boolean))].join(" · "),
    condition: !row.condition ? "Unknown" : /^good\b/i.test(row.condition) ? "Good"
      : /wobbl|bent|damag|broken|repair/i.test(row.condition) ? "Needs repair" : "Fair",
    notes: [
      `Observed in workbook ${row.sheet}, row ${row.row}. Quantity recorded by the source: ${row.quantity}.`,
      row.section ? `Source section: ${row.section}.` : "",
      row.condition ? `Source condition: ${row.condition}.` : "No condition recorded in the source.",
      row.description,
    ].filter(Boolean).join("\n"),
  };
}

function RowPhoto({ row }: { row: WorkbookAsset }) {
  const [url, setUrl] = useState("");
  const file = row.photos[0];
  useEffect(() => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return <div className="asset-workbook__photo">
    {url && <a href={url} target="_blank" rel="noreferrer"><img loading="lazy" src={url} alt={`Workbook photo of ${row.name}`} /></a>}
    {row.originals.map((path) => <small key={path}>{path.split("/").at(-1)}</small>)}
    {!url && !row.originals.length && <small>—</small>}
  </div>;
}

export default function AssetWorkbookImport({
  societyId, assets, onClose,
}: { societyId: Id<"societies">; assets: Asset[]; onClose: () => void }) {
  const convex = useConvex();
  const upload = useDocumentUpload(societyId, { preferNativeOriginal: true });
  const applyRow = useMutation(api.assets.applyWorkbookRow);
  const [preview, setPreview] = useState<WorkbookEvidence>();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [saved, setSaved] = useState<Record<string, Id<"assets">>>({});
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState("");
  const [failures, setFailures] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [onlyHeld, setOnlyHeld] = useState(false);
  const [includeExtras, setIncludeExtras] = useState(false);
  const [summary, setSummary] = useState("");
  const busyRef = useRef(false);
  const alreadySaved = useQuery(api.assets.workbookProgress, preview ? { societyId, digest: preview.digest } : "skip") as Array<{ row: string; assetId: Id<"assets"> }> | undefined;
  const done = useMemo(() => ({ ...Object.fromEntries((alreadySaved ?? []).map((value) => [value.row, value.assetId])), ...saved }), [alreadySaved, saved]);
  const existing = useMemo(() => assets.filter((asset) => asset.status !== "Disposed").sort((a, b) => a.assetTag.localeCompare(b.assetTag)), [assets]);
  const attachedPaths = new Set(preview?.rows
    .filter((row) => row.quantity !== null && decisions[row.key]?.action !== "hold")
    .flatMap((row) => row.originals) ?? []);
  const extras = preview?.files.filter((path) => !attachedPaths.has(path)) ?? [];
  const eligible = (preview?.rows ?? []).filter((row) =>
    !done[row.key] && row.quantity !== null && decisions[row.key]?.action !== "hold" &&
    (decisions[row.key]?.action !== "link" || decisions[row.key].assetId));
  const shown = (preview?.rows ?? []).filter((row) =>
    (!onlyHeld || decisions[row.key]?.action === "hold") &&
    `${row.key} ${row.name} ${row.section} ${row.location}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const choose = async (file?: File) => {
    if (!file || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setWorking("Reading workbook and photos…");
    setFailures([]);
    setSummary("");
    setPreview(undefined);
    setSaved({});
    try {
      const next = await readWorkbookEvidence(file);
      setDecisions(Object.fromEntries(next.rows.map((row) => [row.key, suggestion(row, existing)])));
      setPreview(next);
      setFilter("");
      setOnlyHeld(false);
      setIncludeExtras(false);
    } catch (error) {
      setFailures([error instanceof Error ? error.message : "Could not read the workbook."]);
    } finally {
      busyRef.current = false;
      setBusy(false);
      setWorking("");
    }
  };

  const apply = async () => {
    if (!preview || busyRef.current || !upload.canUpload || !alreadySaved) return;
    busyRef.current = true;
    setBusy(true);
    setFailures([]);
    setSummary("");
    const errors: string[] = [];
    const uploads = new Map<string, Promise<Id<"documents">>>();
    const retain = (key: string, file: () => Promise<File>, title?: string) => {
      const pending = uploads.get(key);
      if (pending) return pending;
      const next = (async () => {
        const original = await file();
        const label = title ?? original.name;
        const digest = await fileDigest(await original.arrayBuffer());
        const prior = await convex.query(api.assets.workbookEvidence, { societyId, title: label, digest }) as Id<"documents"> | null;
        if (prior) return prior;
        return upload.upload(original, {
          title: label,
          category: "Other",
          librarySection: "other",
          tags: ["Inventory evidence", `inventory-sha256:${digest}`],
        });
      })();
      uploads.set(key, next);
      return next;
    };
    let created = 0;
    let linked = 0;
    let archived = 0;
    try {
      setWorking("Saving the original workbook…");
      const workbookId = await retain("workbook", async () => preview.workbook);
      for (let start = 0; start < eligible.length; start += 4) {
        const chunk = eligible.slice(start, start + 4);
        setWorking(`Applying items ${start + 1}–${start + chunk.length} of ${eligible.length}…`);
        await Promise.all(chunk.map(async (row) => {
          try {
            const files = row.originals.length
              ? await Promise.all(row.originals.map((path) => retain(path, () => preview.file(path))))
              : await Promise.all(row.photos.map((pic, index) => retain(`${row.key}/${index}`, async () => pic, `${preview.workbook.name} · ${row.key} · ${pic.name}`)));
            const decision = decisions[row.key];
            const assetId = await applyRow({
              societyId, digest: preview.digest, row: row.key, quantity: row.quantity!,
              ...formValues(row, preview.digest), evidence: [workbookId, ...new Set(files)],
              ...(decision.action === "link" ? { existingAssetId: decision.assetId } : {}),
            }) as Id<"assets">;
            if (decision.action === "link") linked++; else created++;
            setSaved((current) => ({ ...current, [row.key]: assetId }));
          } catch (error) {
            errors.push(`${row.key} ${row.name} — ${error instanceof Error ? error.message : "Could not save"}`);
          }
        }));
      }
      if (includeExtras) {
        for (let start = 0; start < extras.length; start += 4) {
          setWorking(`Saving additional evidence ${start + 1}–${Math.min(start + 4, extras.length)} of ${extras.length}…`);
          await Promise.all(extras.slice(start, start + 4).map(async (path) => {
            try {
              await retain(path, () => preview.file(path));
              archived++;
            } catch (error) {
              errors.push(`${path} — ${error instanceof Error ? error.message : "Could not save"}`);
            }
          }));
        }
      }
      setSummary(`${created} created · ${linked} linked · ${archived} additional files retained.`);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Could not save the workbook.");
    } finally {
      setFailures(errors);
      setWorking("");
      busyRef.current = false;
      setBusy(false);
    }
  };

  return <Drawer open onClose={() => { if (!busy) onClose(); }} size="wide" title="Inventory import preview"
    footer={<>
      <button className="btn" disabled={busy} onClick={onClose}>Close</button>
      <button className="btn btn--accent" disabled={busy || !upload.canUpload || !alreadySaved || (!eligible.length && !(includeExtras && extras.length))} onClick={() => void apply()}>
        {eligible.length ? `Apply ${eligible.length} rows` : "Save evidence"}
      </button>
    </>}>
    <div className="asset-workbook">
      <Field label="Inventory workbook or source ZIP"
        hint="Use an XLSX with Item Name and Quantity columns. A source ZIP can include the workbook, original photos, and other documents.">
        <input className="input" aria-label="Inventory workbook or source ZIP" type="file" accept=".xlsx,.zip" disabled={busy} onChange={(event) => {
          void choose(event.target.files?.[0]);
          event.target.value = "";
        }} />
      </Field>
      {!upload.canUpload && <p className="muted">Saving evidence requires document upload access in this workspace.</p>}
      {working && <p role="status">{working}</p>}
      {summary && <p role="status">{summary}</p>}
      {failures.length > 0 && <div role="alert"><p>{failures.length} {failures.length === 1 ? "issue" : "issues"}. You can retry rows that have not been saved.</p><ul>{failures.map((failure) => <li key={failure}>{failure}</li>)}</ul></div>}
      {preview && <>
        <div className="asset-workbook__summary">
          <strong>{preview.workbook.name}</strong>
          <span>{preview.rows.length} item rows · {eligible.length} ready · {Object.keys(done).length} saved</span>
        </div>
        <details><summary>Existing assets ({existing.length})</summary><ul>{existing.map((asset) =>
          <li key={asset._id}><Link to={`/app/assets/${asset._id}`}>{asset.assetTag} · {asset.name}</Link></li>)}</ul></details>
        {extras.length > 0 && <details>
          <summary>Additional evidence ({extras.length})</summary>
          <label><input type="checkbox" checked={includeExtras} disabled={busy} onChange={(event) => setIncludeExtras(event.target.checked)} /> Save these files in Documents</label>
          <ul>{extras.map((path) => <li key={path}>{path}</li>)}</ul>
        </details>}
        <div className="asset-workbook__filters">
          <input className="input" type="search" aria-label="Search workbook rows" placeholder="Search items, location or row" value={filter} onChange={(event) => setFilter(event.target.value)} />
          <label><input type="checkbox" checked={onlyHeld} onChange={(event) => setOnlyHeld(event.target.checked)} /> Show held rows</label>
        </div>
        <div className="asset-workbook__table">
          <table>
            <thead><tr><th>Item and source row</th><th>Observed</th><th>Photo</th><th>Decision</th></tr></thead>
            <tbody>{shown.map((row) => {
              const decision = decisions[row.key];
              return <tr key={row.key}>
                <td><strong>{row.name}</strong><small>{row.key} · {row.section}</small><small>{row.location}</small></td>
                <td>{row.quantity ?? "Uncounted"}<small>{row.condition}</small>{row.description && <small>{row.description}</small>}</td>
                <td><RowPhoto row={row} /></td>
                <td>{done[row.key] ? <Link to={`/app/assets/${done[row.key]}`}>Open saved asset</Link> :
                  row.quantity === null ? <span>Hold · count needed</span> : <>
                    <select className="input" aria-label={`Decision for ${row.key}`} value={decision.action} disabled={busy}
                      onChange={(event) => setDecisions((current) => ({ ...current, [row.key]: { action: event.target.value as Decision["action"], assetId: decision.assetId } }))}>
                      <option value="create">Create asset</option><option value="link">Link existing</option><option value="hold">Hold for review</option>
                    </select>
                    {decision.action === "link" && <select className="input" aria-label={`Existing asset for ${row.key}`} value={decision.assetId ?? ""} disabled={busy}
                      onChange={(event) => setDecisions((current) => ({ ...current, [row.key]: { ...decision, assetId: event.target.value as Id<"assets"> || undefined } }))}>
                      <option value="">Choose an asset</option>{existing.map((asset) => <option key={asset._id} value={asset._id}>{asset.assetTag} · {asset.name}</option>)}
                    </select>}
                  </>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </>}
    </div>
  </Drawer>;
}
