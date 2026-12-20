import { recordSaveShortcut } from "@/lib/dialogForm";
import { useDirtyCloseGuard } from "../hooks/useDirtyCloseGuard";
import { AssetDepreciation } from "../features/financials/automation/AssetDepreciation";
import { useFinancePermissions } from "@/hooks/useFinancePermissions";
import { lazy, Suspense, type ComponentProps, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import {
  ArrowLeft,
  CalendarCheck,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Link2,
  MoreHorizontal,
  Package,
  PackageCheck,
  Pencil,
  Plus,
  QrCode,
  Repeat2,
  ScanLine,
  Trash2,
  Upload,
  Wrench,
} from "lucide-react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { DatePicker } from "../components/DatePicker";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { Tabs } from "../components/primitives";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { singularUnit } from "./inventory/helpers";
import { Menu, type MenuSection } from "../components/Menu";
import { Select as StyledSelect } from "../components/Select";
import { ObjectRecordTable, RecordTableEmpty } from "@/platform/record-engine";
import { formatDate } from "../lib/format";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { RecordNotFound } from "../components/RecordNotFound";
import {
  hasErrors,
  validateAssetDisposalInput,
  validateAssetEventInput,
  validateAssetMaintenanceInput,
  type FieldErrors,
} from "../../shared/recordValidation";
import { useRecordQuery } from "../hooks/useRecordQuery";
import { useUrlTab } from "../hooks/useUrlTab";
import { AssetQrLabel } from "../features/assets/AssetQrLabel";
import { AssetScanner } from "../features/assets/AssetScanner";
import { openGlobalAssetCreate } from "@/features/assets/GlobalAssetCreate";
import {
  AssetFormFields,
  useAssetFormData,
  type AssetFormValue,
} from "../features/assets/AssetFormFields";
import {
  ASSET_CATEGORIES,
  ASSET_CONDITIONS,
  ASSET_LABEL_TYPES,
  ASSET_STATUSES,
  CUSTODIAN_TYPES,
  MAINTENANCE_KINDS,
  assetUrl,
  assetsToCsv,
  categorySupportsMaintenance,
  centsToInput,
  downloadText,
  formFromAsset,
  inputToCents,
  isDue,
  isAssetPurchaseTransaction,
  money,
  normalizeAssetForm,
  parseAssetCsv,
  summarizeAssets,
  todayDate,
} from "../features/assets/assetUtils";
import { StatStrip, StatTile } from "../components/StatTile";
import { isDemoMode } from "../lib/demoMode";
import { isLocalDataRuntime } from "../lib/staticRuntime";

const AssetWorkbookImport = lazy(() => import("../features/assets/AssetWorkbookImport"));

/** Seeded asset views this page offers; older workspaces are topped up. */
const ASSET_SEEDED_VIEWS = ["Needs attention", "Disposed"] as const;

function useAssetEditForm(onClose: () => void) {
  const [initial, setInitial] = useState<AssetFormValue | null>(null);
  const [form, setForm] = useState<AssetFormValue | null>(null);
  const begin = (record: AssetFormValue) => {
    setInitial(record);
    setForm(record);
  };
  const dirty = Boolean(initial && form &&
    (Object.keys(initial) as (keyof AssetFormValue)[]).some(key => form[key] !== initial[key]));
  const discard = useDirtyCloseGuard(dirty, onClose, "asset edits");
  return { form, setForm, begin, discard };
}

export function AssetsPage() {
  const confirm = useConfirm();
  const { canWrite, canExport } = useFinancePermissions();
  const society = useSociety();
  const navigate = useNavigate();
  const toast = useToast();
  const currentUser = useCurrentUser();
  const assets = useQuery(api.assets.list, society ? { societyId: society._id } : "skip");
  const maintenance = useQuery(api.assets.maintenance, society ? { societyId: society._id } : "skip");
  const verificationRuns = useQuery(api.assets.verificationRuns, society ? { societyId: society._id } : "skip");
  const documents = useQuery(api.documents.list, society ? { societyId: society._id } : "skip");
  const transactions = useQuery(api.financialHub.transactions, society ? { societyId: society._id, limit: 200 } : "skip");
  const create = useMutation(api.assets.create);
  const update = useMutation(api.assets.update);
  const addConsumableStock = useMutation(api.assets.addConsumableStock);
  const linkReceiptLine = useMutation(api.assets.linkReceiptLine);
  const remove = useMutation(api.assets.remove);
  const startVerificationRun = useMutation(api.assets.startVerificationRun);
  const [drawer, setDrawer] = useState<"new" | "edit" | "import" | "workbook" | "verify" | "stock" | "receiptLine" | null>(null);
  const [saving, setSaving] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanCode, setScanCode] = useState<string | null>(null);
  const scanResult = useQuery(
    api.assets.resolveScan,
    society && scanCode ? { societyId: society._id, code: scanCode } : "skip",
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [stockAsset, setStockAsset] = useState<any>(null);
  const [stockForm, setStockForm] = useState({ observedQuantityBefore: "", quantityAdded: "", notes: "" });
  const [receiptLinkAsset, setReceiptLinkAsset] = useState<any>(null);
  const [receiptLinkForm, setReceiptLinkForm] = useState({ receiptDocumentId: "", financialTransactionId: "", receiptLineLabel: "", receiptLineIndex: "", quantity: "", unitOfMeasure: "each", unitCost: "", totalCost: "", sourceText: "", notes: "", createInventoryItem: true });
  const formData = useAssetFormData(society?._id);
  const { form, setForm, begin, discard } = useAssetEditForm(() => setDrawer(null));
  const cancelEdit = () => { if (!saving) void discard(); };
  const [csvInput, setCsvInput] = useState("");
  const [verificationTitle, setVerificationTitle] = useState(`Physical inventory ${todayDate()}`);


  const rows = (assets ?? []) as any[];
  const stats = useMemo(() => summarizeAssets(rows, (maintenance ?? []) as any[], (verificationRuns ?? []) as any[]), [rows, maintenance, verificationRuns]);
  const records = useMemo(
    () => rows.map((row) => ({
      ...row,
      custodian: row.custodianName ?? "",
      value: row.bookValueCents ?? row.purchaseValueCents ?? 0,
      purchaseEvidence: row.receiptDocumentId || row.purchaseTransactionId ? "linked" : "",
      needsAttention: assetNeedsAttention(row),
    })),
    [rows],
  );

  useEffect(() => {
    if (!scanCode || scanResult === undefined) return;
    if (scanResult) {
      setScanOpen(false);
      setScanCode(null);
      navigate(`/app/assets/${scanResult._id}`);
    } else {
      toast.error("No asset found for that code", scanCode);
      setScanCode(null);
    }
  }, [scanResult, scanCode, navigate, toast]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const openEdit = (row: any) => {
    setEditingId(row._id);
    begin(formFromAsset(row) as AssetFormValue);
    setDrawer("edit");
  };

  const save = async () => {
    if (!form || !editingId || saving) return;
    const payload = normalizeAssetForm(form);
    if (!payload.assetTag || !payload.name) {
      toast.error("Asset tag and name are required.");
      return;
    }
    setSaving(true);
    try {
      await update({ id: editingId as any, patch: payload as any });
      toast.success("Asset updated");
      setDrawer(null);
    } catch (error: any) {
      toast.error("Could not update asset", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const importRows = async () => {
    if (saving) return;
    const parsed = parseAssetCsv(csvInput).filter((row) => row.assetTag && row.name);
    if (!parsed.length) {
      toast.error("No valid rows found. Each row needs an assetTag and name.");
      return;
    }
    setSaving(true);
    let imported = 0;
    const failures: string[] = [];
    for (const row of parsed) {
      try {
        await create({ societyId: society._id, ...row, sourceDocumentIds: [] } as any);
        imported += 1;
      } catch (error: any) {
        failures.push(`${row.assetTag}: ${error?.message ?? "failed"}`);
      }
    }
    setSaving(false);
    if (imported) toast.success(`${imported} asset${imported === 1 ? "" : "s"} imported`);
    if (failures.length) {
      toast.error(`${failures.length} row${failures.length === 1 ? "" : "s"} skipped`, failures.slice(0, 3).join("; "));
    }
    if (imported) {
      setCsvInput("");
      setDrawer(null);
    }
  };

  const startVerification = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const id = await startVerificationRun({
        societyId: society._id,
        title: verificationTitle || `Physical inventory ${todayDate()}`,
        reviewerName: currentUser?.displayName || "Treasurer",
      });
      toast.success("Verification run started");
      setDrawer(null);
      if (id) navigate(`/app/assets/verification/${id}`);
    } catch (error: any) {
      toast.error("Could not start verification", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const openStockIntake = (row: any) => {
    setStockAsset(row);
    setStockForm({ observedQuantityBefore: row.quantityOnHand?.toString?.() ?? "", quantityAdded: "", notes: "" });
    setDrawer("stock");
  };

  const saveStockIntake = async () => {
    if (!stockAsset || saving) return;
    const observedQuantityBefore = Number(stockForm.observedQuantityBefore);
    const quantityAdded = Number(stockForm.quantityAdded);
    if (!Number.isFinite(observedQuantityBefore) || observedQuantityBefore < 0 || !Number.isFinite(quantityAdded) || quantityAdded < 0) {
      toast.error("Enter non-negative counts for remaining and added quantities.");
      return;
    }
    setSaving(true);
    try {
      await addConsumableStock({
        assetId: stockAsset._id,
        observedQuantityBefore,
        quantityAdded,
        notes: stockForm.notes || undefined,
      });
      toast.success(`Stock updated to ${observedQuantityBefore + quantityAdded}`);
      setDrawer(null);
      setStockAsset(null);
    } catch (error: any) {
      toast.error("Could not update stock", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const openReceiptLineLink = (row: any) => {
    setReceiptLinkAsset(row);
    setReceiptLinkForm({
      receiptDocumentId: row.receiptDocumentId ?? "",
      financialTransactionId: row.purchaseTransactionId ?? "",
      receiptLineLabel: row.name ?? "",
      receiptLineIndex: "",
      quantity: row.category === "Consumable" ? row.quantityOnHand?.toString?.() ?? "" : "1",
      unitOfMeasure: row.quantityUnit ?? "each",
      unitCost: centsToInput(row.purchaseValueCents),
      totalCost: centsToInput(row.purchaseValueCents),
      sourceText: "",
      notes: "",
      createInventoryItem: true,
    });
    setDrawer("receiptLine");
  };

  const saveReceiptLineLink = async () => {
    if (!receiptLinkAsset || saving) return;
    if (!receiptLinkForm.receiptDocumentId) {
      toast.error("Choose a receipt document to link.");
      return;
    }
    setSaving(true);
    try {
      await linkReceiptLine({
        societyId: society._id,
        assetId: receiptLinkAsset._id,
        receiptDocumentId: receiptLinkForm.receiptDocumentId as any,
        financialTransactionId: receiptLinkForm.financialTransactionId ? receiptLinkForm.financialTransactionId as any : undefined,
        receiptLineLabel: receiptLinkForm.receiptLineLabel || undefined,
        receiptLineIndex: receiptLinkForm.receiptLineIndex ? Number(receiptLinkForm.receiptLineIndex) : undefined,
        quantity: receiptLinkForm.quantity ? Number(receiptLinkForm.quantity) : undefined,
        unitOfMeasure: receiptLinkForm.unitOfMeasure || undefined,
        unitCostCents: inputToCents(receiptLinkForm.unitCost),
        totalCostCents: inputToCents(receiptLinkForm.totalCost),
        sourceText: receiptLinkForm.sourceText || undefined,
        notes: receiptLinkForm.notes || undefined,
        createInventoryItem: receiptLinkForm.createInventoryItem,
      } as any);
      toast.success("Receipt line linked");
      setDrawer(null);
      setReceiptLinkAsset(null);
    } catch (error: any) {
      toast.error("Could not link receipt line", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const removeAsset = async (row: any) => {
    if (saving) return;
    const approved = await confirm({
      title: `Delete asset ${row.assetTag}?`,
      message: `${row.assetTag} — ${row.name} will be permanently deleted, together with its custody, maintenance, verification and receipt-link history. To keep the history, use Dispose instead. This cannot be undone.`,
      confirmLabel: "Delete asset",
      tone: "danger",
    });
    if (!approved) return;
    setSaving(true);
    try {
      await remove({ id: row._id });
      toast.success("Asset deleted", `${row.assetTag} — ${row.name}`);
    } catch (error: any) {
      toast.error("Could not delete asset", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const assetMenuSections = (row: any): MenuSection[] => [
    {
      id: "actions",
      items: [
        {
          id: "open",
          label: "Open",
          icon: <ExternalLink size={14} />,
          onSelect: () => navigate(`/app/assets/${row._id}`),
        },
        ...(row.category === "Consumable"
          ? [
              { disabled: !canWrite,
                id: "stock",
                label: "Add stock",
                icon: <ClipboardList size={14} />,
                onSelect: () => openStockIntake(row),
              },
            ]
          : []),
        { disabled: !canWrite,
          id: "receipt",
          label: "Link receipt item",
          icon: <Link2 size={14} />,
          onSelect: () => openReceiptLineLink(row),
        },
        { disabled: !canWrite,
          id: "edit",
          label: "Edit",
          icon: <Pencil size={14} />,
          onSelect: () => openEdit(row),
        },
      ],
    },
    {
      id: "danger",
      items: [
        { disabled: !canWrite,
          id: "delete",
          label: "Delete",
          icon: <Trash2 size={14} />,
          destructive: true,
          onSelect: () => { void removeAsset(row); },
        },
      ],
    },
  ];

  return (
    <div className="page">
      <PageHeader
        title="Assets"
        description="Equipment, custody, maintenance and labels."
        info={<p>The asset register with QR labels, custody, grant restrictions, maintenance, insurance, finance, physical verification and disposal evidence.</p>}
        actions={
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <MoreActionsMenu
              items={[
                { disabled: !canExport, id: "export", label: "Export CSV", icon: <Download size={14} />, onSelect: () => downloadText(`societyer-assets-${todayDate()}.csv`, assetsToCsv(rows)) },
                { disabled: !canWrite, id: "import", label: "Import CSV", icon: <Upload size={14} />, onSelect: () => setDrawer("import") },
                ...(!isLocalDataRuntime() && !isDemoMode() ? [{ disabled: !canWrite || assets === undefined, id: "workbook", label: "Import inventory workbook", icon: <FileSpreadsheet size={14} />, onSelect: () => setDrawer("workbook") }] : []),
                { disabled: !canWrite, id: "verify", label: "Start verification", icon: <ClipboardCheck size={14} />, onSelect: () => setDrawer("verify") },
              ]}
            />
            <button className="btn-action" onClick={() => setScanOpen(true)}>
              <ScanLine size={12} /> Scan
            </button>
            <button className="btn-action btn-action--primary" onClick={() => openGlobalAssetCreate()} disabled={!canWrite}>
              <Plus size={12} /> New asset
            </button>
          </div>
        }
      />

      <StatStrip className="stat-strip--fit" ariaLabel="Asset summary">
        <StatTile label="Assets" value={stats.total} sub={`${stats.active} active`} />
        <StatTile label="Checked out" value={stats.checkedOut} sub="assigned custody" tone={stats.checkedOut ? "info" : undefined} />
        <StatTile label="Review flags" value={stats.needsReview} sub="condition or status" tone={stats.needsReview ? "warn" : undefined} />
        <StatTile label="Register value" value={money(stats.valueCents)} sub={stats.dueMaintenance ? `${stats.dueMaintenance} maintenance due soon` : "Book value where known"} tone={stats.dueMaintenance ? "warn" : undefined} />
      </StatStrip>

      {stats.openRun && (
        <div className="callout callout--info">
          <ClipboardCheck size={16} />
          <div className="callout__body">
            <strong className="callout__title">{stats.openRun.title}</strong>
            <div className="callout__note muted">A physical inventory run is open.</div>
          </div>
          <Link className="btn btn--sm" to={`/app/assets/verification/${stats.openRun._id}`}>Open</Link>
        </div>
      )}

      {/* One register at every width: phones get the same one-row toolbar
          (views, search, filter, sort, group, export) above asset cards that
          follow its row model; tablet and desktop get the table. */}
      <div className="asset-register">
        <ObjectRecordTable
          societyId={society._id}
          nameSingular="asset"
          tableId="assets"
          label="All inventory"
          objectLabel="asset"
          icon={<Package size={14} />}
          records={records}
          loading={assets === undefined}
          requiredViewNames={ASSET_SEEDED_VIEWS}
          onRecordClick={(recordId) => navigate(`/app/assets/${recordId}`)}
          renderCell={({ record: row, field }) => {
            if (field.name === "assetTag") return <span className="mono">{row.assetTag}</span>;
            if (field.name === "name") return <AssetCell row={row} />;
            if (field.name === "status") return <StatusBadge status={row.status} />;
            if (field.name === "custodian") return <CustodyCell row={row} />;
            if (field.name === "location") return <span>{row.location}</span>;
            if (field.name === "quantityOnHand") return row.category === "Consumable" ? <span>{formatQuantity(row.quantityOnHand, row.quantityUnit)}</span> : <span className="muted">—</span>;
            if (field.name === "value") return <ValueCell row={row} />;
            if (field.name === "nextMaintenanceDate") return <DueDate date={row.nextMaintenanceDate} />;
            if (field.name === "purchaseEvidence") return <EvidenceCell row={row} documents={documents ?? []} transactions={transactions ?? []} />;
            return undefined;
          }}
          rowMenuSections={assetMenuSections}
          renderPhoneCard={(row) => (
            <AssetMobileCard
              row={row}
              documents={documents ?? []}
              transactions={transactions ?? []}
              onOpen={() => navigate(`/app/assets/${row._id}`)}
              onEdit={() => openEdit(row)}
              onAddStock={() => openStockIntake(row)}
            />
          )}
        />
      </div>

      <Drawer
        open={drawer === "edit"}
        onClose={cancelEdit}
        title="Edit asset"
        size="wide"
        footer={
          <>
            <button
              className="btn btn--ghost btn--sm"
              style={{ marginRight: "auto" }}
              disabled={!canWrite || (saving)}
              onClick={async () => {
                const row = rows.find((r) => r._id === editingId);
                if (row && await discard()) openReceiptLineLink(row);
              }}
            >
              <Link2 size={12} /> Link receipt item
            </button>
            <button className="btn" onClick={cancelEdit} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" {...recordSaveShortcut} onClick={save} disabled={!canWrite || (saving)}>{saving ? "Saving…" : "Save asset"}</button>
          </>
        }
      >
        {form && (
          <AssetFormFields
            value={form}
            onChange={(patch) => setForm((prev) => (prev ? { ...prev, ...patch } : prev))}
            data={formData}
            autoFocusName={false}
          />
        )}
      </Drawer>

      <Drawer
        open={drawer === "stock"}
        onClose={() => { if (!saving) setDrawer(null); }}
        title={stockAsset ? `Add stock: ${stockAsset.name}` : "Add consumable stock"}
        footer={
          <>
            <button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" onClick={saveStockIntake} disabled={!canWrite || (saving)}>{saving ? "Saving…" : "Update stock"}</button>
          </>
        }
      >
        <div className="form-grid">
          {/* The count prompt is a society setting: when off, we trust the
              register's current on-hand instead of asking for a recount. */}
          {society.consumableIntakeCountPromptEnabled ? (
            <Field label="Current amount left" hint="Count what is still on hand before adding the new stock.">
              <input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={stockForm.observedQuantityBefore} onChange={(event) => setStockForm({ ...stockForm, observedQuantityBefore: event.target.value })} />
            </Field>
          ) : (
            <Field label="Current on hand">
              <input className="input" readOnly value={stockForm.observedQuantityBefore || "0"} />
            </Field>
          )}
          <Field label="Amount being added">
            <input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={stockForm.quantityAdded} onChange={(event) => setStockForm({ ...stockForm, quantityAdded: event.target.value })} />
          </Field>
          <Field label="Resulting total">
            <input className="input" readOnly value={stockTotalPreview(stockForm)} />
          </Field>
          <Field label="Notes">
            <textarea className="textarea" rows={3} value={stockForm.notes} onChange={(event) => setStockForm({ ...stockForm, notes: event.target.value })} />
          </Field>
        </div>
      </Drawer>

      <Drawer
        open={drawer === "receiptLine"}
        onClose={() => { if (!saving) setDrawer(null); }}
        title={receiptLinkAsset ? `Link receipt item: ${receiptLinkAsset.name}` : "Link receipt item"}
        size="wide"
        footer={
          <>
            <button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" onClick={saveReceiptLineLink} disabled={!canWrite || (saving)}>{saving ? "Saving…" : "Link item"}</button>
          </>
        }
      >
        <ReceiptLineLinkForm
          form={receiptLinkForm}
          setForm={setReceiptLinkForm}
          documents={documents ?? []}
          transactions={transactions ?? []}
        />
      </Drawer>

      {drawer === "workbook" && society && <Suspense fallback={<p role="status">Loading inventory import preview…</p>}>
        <AssetWorkbookImport societyId={society._id} assets={assets ?? []} onClose={() => { if (!saving) setDrawer(null); }} />
      </Suspense>}

      <Drawer
        open={drawer === "import"}
        onClose={() => { if (!saving) setDrawer(null); }}
        title="Import assets from CSV"
        size="wide"
        footer={
          <>
            <button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" onClick={importRows} disabled={!canWrite || (saving)}><FileSpreadsheet size={14} /> {saving ? "Importing…" : "Import"}</button>
          </>
        }
      >
        <Field label="CSV rows" hint="Headers should match the export format. assetTag and name are required.">
          <textarea className="textarea" rows={14} value={csvInput} onChange={(event) => setCsvInput(event.target.value)} />
        </Field>
      </Drawer>

      <Drawer
        open={drawer === "verify"}
        onClose={() => { if (!saving) setDrawer(null); }}
        title="Start physical inventory"
        footer={
          <>
            <button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button>
            <button className="btn btn--accent" onClick={startVerification} disabled={!canWrite || (saving)}><ClipboardCheck size={14} /> {saving ? "Starting…" : "Start"}</button>
          </>
        }
      >
        <Field label="Run title">
          <input className="input" value={verificationTitle} onChange={(event) => setVerificationTitle(event.target.value)} />
        </Field>
        <p className="muted">This creates a verification checklist for every current asset in the register.</p>
      </Drawer>

      <AssetScanner
        open={scanOpen}
        onClose={() => { setScanOpen(false); setScanCode(null); }}
        onDetected={(code) => setScanCode(code)}
        title="Scan an asset"
        hint="Point the camera at an asset's QR code or barcode to open its record."
      />
    </div>
  );
}

const DETAIL_TABS = ["overview", "maintenance", "custody", "compliance", "depreciation", "label"] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

export function AssetDetailPage() {
  const { canWrite, canExport } = useFinancePermissions();
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const bundle = useRecordQuery<any>(api.assets.bundle, id ? { id: id as any } : "skip");
  const society = useSociety();
  const documents = useQuery(api.documents.list, society ? { societyId: society._id } : "skip");
  const transactions = useQuery(api.financialHub.transactions, society ? { societyId: society._id, limit: 200 } : "skip");
  const formData = useAssetFormData(society?._id);
  const update = useMutation(api.assets.update);
  const recordEvent = useMutation(api.assets.recordEvent);
  const scheduleMaintenance = useMutation(api.assets.scheduleMaintenance);
  const completeMaintenance = useMutation(api.assets.completeMaintenance);
  const dispose = useMutation(api.assets.dispose);
  const [drawer, setDrawer] = useState<"custody" | "maintenance" | "disposal" | null>(null);
  const [saving, setSaving] = useState(false);
  // Editing an asset from its own page is a full-screen edit (the body becomes
  // the form), not the side drawer — the drawer edit is reserved for the table
  // view, where you're editing a row without leaving the list.
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useUrlTab<DetailTab>(DETAIL_TABS, "overview");
  const { form, setForm, begin, discard } = useAssetEditForm(() => setEditing(false));
  const [eventForm, setEventForm] = useState<any>({ eventType: "checkout", toCustodianType: "member", toCustodianName: "", responsiblePersonName: "", location: "", condition: "Good", expectedReturnDate: "", acceptanceSignature: "", notes: "" });
  const [maintenanceForm, setMaintenanceForm] = useState<any>({ title: "Asset maintenance", kind: "maintenance", dueDate: todayDate(), createTask: true, notes: "" });
  const [disposalForm, setDisposalForm] = useState<any>({ disposedAt: todayDate(), disposalMethod: "sold", disposalReason: "", disposalValue: "", notes: "" });
  const [labelType, setLabelType] = useState("qr");
  const [formErrors, setFormErrors] = useState<FieldErrors>({});

  useEffect(() => {
    if (bundle?.asset) setLabelType(bundle.asset.preferredLabelType ?? "qr");
  }, [bundle?.asset?._id, bundle?.asset?.preferredLabelType]);

  if (bundle === undefined) return <PageLoading />;
  if (bundle === null) return <RecordNotFound recordLabel="Asset" backTo="/app/assets" backLabel="All assets" />;
  // `assets.bundle` resolves to `{ asset, events, maintenance, ... }`. Some
  // runtimes hand back a transient placeholder (e.g. an empty array) before the
  // real bundle loads — treat any asset-less, non-null shape as still loading
  // rather than dereferencing `asset` and crashing.
  if (Array.isArray(bundle) || !bundle.asset) return <PageLoading />;
  const { asset, events, maintenance } = bundle;
  const maintenanceRecords = ((maintenance ?? []) as any[]).map((row) => ({
    ...row,
    isOverdue: row.status !== "Completed" && isDue(row.dueDate, -1),
  }));
  const eventRecords = ((events ?? []) as any[]).map((row) => ({
    ...row,
    event: humanizeEventType(row.eventType),
    custody: row.toCustodianName || row.location || "",
    quantity: row.quantityAfter == null ? "" : `${row.observedQuantityBefore ?? "—"} + ${row.quantityAdded ?? "—"} = ${row.quantityAfter}`,
  }));
  const receiptDocument = (documents ?? []).find((doc: any) => doc._id === asset.receiptDocumentId);
  const purchaseTransaction = (transactions ?? []).find((txn: any) => txn._id === asset.purchaseTransactionId);
  // Consumables (food, supplies) have no warranty/maintenance/verification
  // lifecycle, so that whole tab is hidden for them.
  const serviceable = categorySupportsMaintenance(asset.category);
  const activeTab: DetailTab = !serviceable && tab === "maintenance" ? "overview" : tab;
  const linkedDocuments = ((asset.sourceDocumentIds ?? []) as string[])
    .map((docId) => (documents ?? []).find((doc: any) => doc._id === docId))
    .filter(Boolean) as any[];
  const resourceLinks = Array.isArray(asset.resourceLinks) ? asset.resourceLinks : [];

  const openEdit = () => {
    begin(formFromAsset(asset) as AssetFormValue);
    setEditing(true);
  };

  const runSave = async (label: string, fn: () => Promise<unknown>, success: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await fn();
      toast.success(success);
      setDrawer(null);
    } catch (error: any) {
      toast.error(label, error?.message);
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!form || saving) return;
    setSaving(true);
    try {
      await update({ id: asset._id, patch: normalizeAssetForm(form) as any });
      toast.success("Asset updated");
      setEditing(false);
    } catch (error: any) {
      toast.error("Could not update asset", error?.message);
    } finally {
      setSaving(false);
    }
  };

  const openDrawer = (next: "custody" | "maintenance" | "disposal") => {
    setFormErrors({});
    setDrawer(next);
  };

  const saveEvent = async () => {
    const event = cleanEvent(eventForm);
    const errors = validateAssetEventInput(event);
    setFormErrors(errors);
    if (hasErrors(errors)) return;
    await runSave("Could not record custody event", () => recordEvent({ assetId: asset._id, event }), "Custody event recorded");
  };

  const saveMaintenance = async () => {
    const errors = validateAssetMaintenanceInput(maintenanceForm);
    setFormErrors(errors);
    if (hasErrors(errors)) return;
    await runSave("Could not schedule maintenance", () => scheduleMaintenance({ assetId: asset._id, ...maintenanceForm, title: String(maintenanceForm.title ?? "").trim() }), "Maintenance scheduled");
  };

  const saveDisposal = async () => {
    const errors = validateAssetDisposalInput({
      disposedAt: disposalForm.disposedAt,
      disposalMethod: disposalForm.disposalMethod,
      disposalReason: disposalForm.disposalReason,
      disposalValueCents: inputToCents(disposalForm.disposalValue),
    });
    setFormErrors(errors);
    if (hasErrors(errors)) return;
    await runSave(
      "Could not dispose asset",
      () => dispose({
        assetId: asset._id,
        disposedAt: disposalForm.disposedAt,
        disposalMethod: disposalForm.disposalMethod,
        disposalReason: disposalForm.disposalReason,
        disposalValueCents: inputToCents(disposalForm.disposalValue),
        notes: disposalForm.notes,
      }),
      "Asset disposed",
    );
  };

  return (
    <div className="page">
      <PageHeader
        title={editing ? `Edit ${asset.name}` : asset.name}
        subtitle={asset.status === "Disposed" ? `${asset.assetTag} · Disposed${asset.disposedAt ? ` ${formatDate(asset.disposedAt)}` : ""}` : asset.assetTag}
        routeKey="/app/assets"
        actions={
          editing ? (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="btn-action" onClick={() => void discard()} disabled={saving}><ArrowLeft size={12} /> Cancel</button>
              <button className="btn-action btn-action--primary" onClick={saveEdit} disabled={!canWrite || (saving)}><Pencil size={12} /> {saving ? "Saving…" : "Save"}</button>
            </div>
          ) : (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Link className="btn-action" to="/app/assets"><ArrowLeft size={12} /> Assets</Link>
              <MoreActionsMenu
                items={[
                  ...(asset.status !== "Disposed" ? [{ id: "custody", label: "Log custody change", icon: <Repeat2 size={14} />, disabled: !canWrite, onSelect: () => openDrawer("custody") }] : []),
                  ...(serviceable && asset.status !== "Disposed" ? [{ id: "maintenance", label: "Schedule maintenance", icon: <Wrench size={14} />, disabled: !canWrite, onSelect: () => openDrawer("maintenance") }] : []),
                  ...(asset.status !== "Disposed" ? [{ id: "dispose", label: "Dispose", icon: <Trash2 size={14} />, destructive: true, disabled: !canWrite, onSelect: () => openDrawer("disposal") }] : []),
                ]}
              />
              <button className="btn-action btn-action--primary" onClick={openEdit} disabled={!canWrite}><Pencil size={12} /> Edit</button>
            </div>
          )
        }
      />

      {editing ? (
        <section className="card asset-edit-panel">
          {form && (
            <AssetFormFields
              value={form}
              onChange={(patch) => setForm((prev) => (prev ? { ...prev, ...patch } : prev))}
              data={formData}
              autoFocusName={false}
            />
          )}
        </section>
      ) : (
      <div className="asset-detail">
        <Tabs<DetailTab>
          value={activeTab}
          onChange={setTab}
          items={[
            { id: "overview", label: "Overview", icon: <Package size={14} /> },
            ...(serviceable
              ? [{ id: "maintenance" as const, label: "Maintenance", icon: <Wrench size={14} />, count: maintenance.length || null }]
              : []),
            { id: "custody", label: "Custody", icon: <Repeat2 size={14} />, count: events.length || null },
            { id: "compliance", label: "Compliance", icon: <ClipboardCheck size={14} /> },
            { id: "depreciation", label: "Depreciation" },
            { id: "label", label: "Label", icon: <QrCode size={14} /> },
          ]}
        />

        {activeTab === "depreciation" && <AssetDepreciation key={asset._id} societyId={asset.societyId} assetId={asset._id} currency={asset.currency} canWrite={canWrite} />}

        {activeTab === "overview" && (
          <>
          <section className="card asset-info">
            <div className="card__head"><h2 className="card__title">Details</h2>{!asset.imageUrl && <StatusBadge status={asset.status} />}</div>
            <div className="card__body asset-info__details">
              {asset.imageUrl ? (
                <figure className="asset-hero">
                  <img src={asset.imageUrl} alt={`Photo of ${asset.name}`} />
                  <span className="asset-hero__status"><StatusBadge status={asset.status} /></span>
                </figure>
              ) : null}
              <dl className="record-kv">
                <div><dt>Category</dt><dd>{asset.category}</dd></div>
                {asset.serialNumber && <div><dt>Serial</dt><dd className="mono">{asset.serialNumber}</dd></div>}
                <div><dt>Condition</dt><dd>{asset.condition}</dd></div>
                {asset.category === "Consumable" && <div><dt>Quantity on hand</dt><dd>{formatQuantity(asset.quantityOnHand, asset.quantityUnit)}</dd></div>}
                <div><dt>Location</dt><dd>{asset.location || "—"}</dd></div>
                <div><dt>Responsible person</dt><dd>{asset.responsiblePersonName || "—"}</dd></div>
                <div><dt>Custodian</dt><dd>{asset.custodianName || "—"}</dd></div>
              </dl>
            </div>
          </section>
          <section className="card asset-info">
            <div className="card__head">
              <h2 className="card__title">Purchase &amp; accounting</h2>
              <Link className="btn btn--ghost btn--sm" to="/app/financials?tab=transactions"><Link2 size={12} /> Transactions</Link>
            </div>
            <dl className="card__body record-kv">
              <div><dt>Supplier</dt><dd>{asset.supplier || "—"}</dd></div>
              <div><dt>Purchase date</dt><dd>{formatDate(asset.purchaseDate)}</dd></div>
              <div><dt>Purchase value</dt><dd>{money(asset.purchaseValueCents, asset.currency)}</dd></div>
              <div><dt>Book value</dt><dd>{money(asset.bookValueCents, asset.currency)}</dd></div>
              <div><dt>Receipt or invoice</dt><dd>{receiptDocument ? <Link to={`/app/documents/${receiptDocument._id}`}>{receiptDocument.title}</Link> : "—"}</dd></div>
              <div><dt>Accounting purchase</dt><dd>{purchaseTransaction ? <Link to={`/app/financials?tab=transactions&transaction=${purchaseTransaction._id}`}>{formatDate(purchaseTransaction.date)} · {purchaseTransaction.description} · {money(Math.abs(purchaseTransaction.amountCents), asset.currency)}</Link> : "—"}</dd></div>
            </dl>
          </section>
          </>
        )}

        {activeTab === "maintenance" && (
          <>
            <section className="card asset-info">
              <div className="card__head"><h2 className="card__title">Maintenance and warranty</h2><Wrench size={16} /></div>
              <dl className="card__body record-kv">
                <div><dt>Warranty expires</dt><dd>{asset.warrantyExpiresAt ? <DueDate date={asset.warrantyExpiresAt} /> : "—"}</dd></div>
                <div><dt>Next maintenance</dt><dd>{asset.nextMaintenanceDate ? <DueDate date={asset.nextMaintenanceDate} /> : "—"}</dd></div>
                <div><dt>Next verification</dt><dd>{asset.nextVerificationDate ? <DueDate date={asset.nextVerificationDate} /> : "—"}</dd></div>
              </dl>
            </section>
            <ObjectRecordTable
              societyId={society?._id}
              nameSingular="assetMaintenance"
              label="Maintenance schedule"
              objectLabel="maintenance schedule"
              icon={<Wrench size={14} />}
              records={maintenanceRecords}
              renderCell={({ record: row, field }) => {
                if (field.name === "kind") return <span className="cell-tag">{row.kind}</span>;
                if (field.name === "dueDate") return <DueDate date={row.dueDate} />;
                if (field.name === "status") return <Badge tone={row.status === "Completed" ? "success" : "warn"}>{row.status}</Badge>;
                return undefined;
              }}
              renderRowActions={(row) => row.status !== "Completed" ? (
                <button className="btn btn--ghost btn--sm" onClick={() => completeMaintenance({ id: row._id, completedAtISO: new Date().toISOString(), notes: row.notes })} disabled={!canWrite}>
                  <CheckCircle2 size={12} /> Done
                </button>
              ) : null}
              emptyState={<RecordTableEmpty title="No maintenance scheduled" description="Use Schedule maintenance to add a service, calibration or inspection." />}
            />
            <section className="card asset-info">
              <div className="card__head"><h2 className="card__title">Documentation &amp; resources</h2><FileText size={16} /></div>
              {linkedDocuments.length === 0 && resourceLinks.length === 0 ? (
                <p className="card__body muted" style={{ margin: 0 }}>
                  No manuals, warranty documents, or resource links yet. Use <strong>Edit</strong> to attach a document or add a link.
                </p>
              ) : (
                <dl className="card__body record-kv">
                  <div>
                    <dt>Documents</dt>
                    <dd>
                      {linkedDocuments.length ? (
                        <ul className="asset-detail__doc-links">
                          {linkedDocuments.map((doc: any) => (
                            <li key={doc._id}>
                              <Link to={`/app/documents/${doc._id}`}><FileText size={13} /> {doc.title}</Link>
                            </li>
                          ))}
                        </ul>
                      ) : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>Resource links</dt>
                    <dd>
                      {resourceLinks.length ? (
                        <ul className="asset-detail__doc-links">
                          {resourceLinks.map((link: any, i: number) => (
                            <li key={i}>
                              <a href={link.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> {link.label || link.url}</a>
                            </li>
                          ))}
                        </ul>
                      ) : "—"}
                    </dd>
                  </div>
                </dl>
              )}
            </section>
          </>
        )}

        {activeTab === "custody" && (
          <ObjectRecordTable
            societyId={society?._id}
            nameSingular="assetEvent"
            label="Custody and audit history"
            objectLabel="custody history"
            icon={<ClipboardCheck size={14} />}
            records={eventRecords}
            renderCell={({ record: row, field }) => {
              if (field.name === "event") return <span className="cell-tag">{row.eventType}</span>;
              return undefined;
            }}
            emptyState={<RecordTableEmpty title="No custody events yet" description="Record a checkout, transfer or check-in to start the audit trail." />}
          />
        )}

        {activeTab === "compliance" && (
          <section className="card asset-info">
            <div className="card__head"><h2 className="card__title">Grant and compliance</h2></div>
            <dl className="card__body record-kv">
              <div><dt>Funding source</dt><dd>{asset.fundingSource || "—"}</dd></div>
              <div><dt>Grant restrictions</dt><dd>{asset.grantRestrictions || "—"}</dd></div>
              <div><dt>Retention until</dt><dd>{formatDate(asset.retentionUntil)}</dd></div>
              <div><dt>Disposal rules</dt><dd>{asset.disposalRules || "—"}</dd></div>
              <div><dt>Insurance notes</dt><dd>{asset.insuranceNotes || "—"}</dd></div>
            </dl>
          </section>
        )}

        {activeTab === "label" && (
          <section className="card asset-info">
            <div className="card__head"><h2 className="card__title">QR label</h2><QrCode size={16} /></div>
            <div className="card__body col">
              <Field label="Label type">
                <StyledSelect
                  value={labelType}
                  onChange={(value) => setLabelType(value)}
                  options={ASSET_LABEL_TYPES.map((type) => ({ value: type.value, label: type.label }))}
                />
              </Field>
              <AssetQrLabel assetTag={asset.assetTag} name={asset.name} url={assetUrl(asset._id)} labelType={labelType} />
              <div><button className="btn btn--sm" onClick={() => window.print()} disabled={!canExport}>Print label</button></div>
            </div>
          </section>
        )}
      </div>
      )}

      <Drawer open={drawer === "custody"} onClose={() => { if (!saving) setDrawer(null); }} title="Record custody event" footer={<><button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button><button className="btn btn--accent" onClick={saveEvent} disabled={!canWrite || (saving)}>{saving ? "Saving…" : "Record"}</button></>}>
        <CustodyForm form={eventForm} setForm={setEventForm} errors={formErrors} />
      </Drawer>
      <Drawer open={drawer === "maintenance"} onClose={() => { if (!saving) setDrawer(null); }} title="Schedule maintenance" footer={<><button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button><button className="btn btn--accent" onClick={saveMaintenance} disabled={!canWrite || (saving)}>{saving ? "Saving…" : "Schedule"}</button></>}>
        <MaintenanceForm form={maintenanceForm} setForm={setMaintenanceForm} errors={formErrors} />
      </Drawer>
      <Drawer open={drawer === "disposal"} onClose={() => { if (!saving) setDrawer(null); }} title="Dispose asset" footer={<><button className="btn" onClick={() => setDrawer(null)} disabled={saving}>Cancel</button><button className="btn btn--danger" onClick={saveDisposal} disabled={!canWrite || (saving)}>{saving ? "Disposing…" : "Dispose"}</button></>}>
        <DisposalForm form={disposalForm} setForm={setDisposalForm} errors={formErrors} />
      </Drawer>
    </div>
  );
}

export function AssetVerificationPage() {
  const { canWrite } = useFinancePermissions();
  const { runId } = useParams();
  const navigate = useNavigate();
  const society = useSociety();
  const currentUser = useCurrentUser();
  const runs = useQuery(api.assets.verificationRuns, society ? { societyId: society._id } : "skip");
  const run = (runs ?? []).find((candidate: any) => candidate._id === runId);
  const items = useQuery(api.assets.verificationItems, run ? { runId: run._id } : "skip");
  const assets = useQuery(api.assets.list, society ? { societyId: society._id } : "skip");
  const verifyAsset = useMutation(api.assets.verifyAsset);
  const completeRun = useMutation(api.assets.completeVerificationRun);
  const verifierName = currentUser?.displayName || "Treasurer";
  const toast = useToast();
  const [scanOpen, setScanOpen] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [scanCode, setScanCode] = useState<string | null>(null);
  const scanResult = useQuery(
    api.assets.resolveScan,
    society && scanCode ? { societyId: society._id, code: scanCode } : "skip",
  );
  const assetById = new Map(((assets ?? []) as any[]).map((asset) => [asset._id, asset]));
  const rows = ((items ?? []) as any[]).map((item) => ({ ...item, asset: assetById.get(item.assetId) }));
  const verificationRecords = rows.map((row) => ({
    ...row,
    assetTag: row.asset?.assetTag ?? String(row.assetId),
    assetName: row.asset?.name ?? "",
    expectedLocation: row.asset?.location ?? "",
    expectedCondition: row.asset?.condition ?? "",
  }));
  const pending = rows.filter((row) => row.status === "pending").length;

  useEffect(() => {
    if (!scanCode || scanResult === undefined) return;
    const code = scanCode;
    setScanCode(null);
    if (!scanResult) {
      toast.error("No asset found for that code", code);
      return;
    }
    const item = rows.find((row) => row.assetId === scanResult._id);
    if (!item) {
      toast.error("Not in this run", `${scanResult.assetTag} — ${scanResult.name}`);
      return;
    }
    if (item.status === "verified") {
      toast.info("Already verified", `${scanResult.assetTag} — ${scanResult.name}`);
      return;
    }
    void verifyAsset({
      itemId: item._id,
      status: "verified",
      verifiedByName: verifierName,
      observedLocation: scanResult.location,
      observedCondition: scanResult.condition,
    }).then(() => toast.success("Verified by scan", `${scanResult.assetTag} — ${scanResult.name}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanResult, scanCode]);

  if (society === undefined || (society && (runs === undefined || assets === undefined))) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  if (!run) return <RecordNotFound recordLabel="Physical inventory run" backTo="/app/assets" backLabel="All assets" description="It may have been deleted." />;
  if (items === undefined) return <PageLoading />;

  const finishRun = async () => {
    if (completing) return;
    setCompleting(true);
    try {
      await completeRun({ id: run._id });
      navigate("/app/assets");
    } catch (error: any) {
      toast.error("Could not complete the physical inventory", error?.message ?? "Try again.");
    } finally { setCompleting(false); }
  };

  return (
    <div className="page">
      <PageHeader
        title="Physical inventory"
        routeKey="/app/assets"
        subtitle={`${pending} asset${pending === 1 ? "" : "s"} still pending.`}
        actions={<><Link className="btn-action" to="/app/assets"><ArrowLeft size={12} /> Assets</Link><button className="btn-action" onClick={() => setScanOpen(true)} disabled={!canWrite}><ScanLine size={12} /> Scan to verify</button><button className="btn-action btn-action--primary" disabled={!canWrite || (completing)} onClick={finishRun}><CheckCircle2 size={12} /> {completing ? "Completing…" : "Complete run"}</button></>}
      />
      <ObjectRecordTable
        societyId={society?._id}
        nameSingular="assetVerificationItem"
        label="Verification checklist"
        objectLabel="verification checklist"
        icon={<CalendarCheck size={14} />}
        records={verificationRecords}
        loading={items === undefined || assets === undefined}
        onRecordClick={(_recordId, row) => navigate(`/app/assets/${row.assetId}`)}
        renderCell={({ record: row, field }) => {
          if (field.name === "assetTag") return <span className="mono">{row.assetTag}</span>;
          if (field.name === "status") return <Badge tone={row.status === "verified" ? "success" : row.status === "pending" ? "neutral" : "warn"}>{row.status}</Badge>;
          return undefined;
        }}
        renderRowActions={(row) => (
          <>
            <button className="btn btn--ghost btn--sm" onClick={() => verifyAsset({ itemId: row._id, status: "verified", verifiedByName: verifierName, observedLocation: row.asset?.location, observedCondition: row.asset?.condition })} disabled={!canWrite}>
              <CheckCircle2 size={12} /> Verified
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => verifyAsset({ itemId: row._id, status: "missing", verifiedByName: verifierName })} disabled={!canWrite}>
              Missing
            </button>
          </>
        )}
      />

      <AssetScanner
        open={scanOpen}
        onClose={() => { setScanOpen(false); setScanCode(null); }}
        onDetected={(code) => setScanCode(code)}
        continuous
        title="Scan to verify"
        hint="Scan each asset's code to mark it verified. Keep scanning to work through the shelf."
      />
    </div>
  );
}

function ReceiptLineLinkForm({
  form,
  setForm,
  documents,
  transactions,
}: {
  form: any;
  setForm: (form: any) => void;
  documents: any[];
  transactions: any[];
}) {
  const receiptDocuments = documents.filter((doc) =>
    doc.category === "Receipt" ||
    (doc.tags ?? []).some((tag: string) => /receipt|invoice/i.test(tag)),
  );
  const purchaseTransactions = transactions.filter(isAssetPurchaseTransaction);
  return (
    <div className="form-grid">
      <Field label="Receipt document" required>
        <StyledSelect
          value={form.receiptDocumentId}
          onChange={(value) => setForm({ ...form, receiptDocumentId: value })}
          options={[
            { value: "", label: "Choose receipt or invoice" },
            ...receiptDocuments.map((doc) => ({ value: doc._id, label: doc.title })),
          ]}
        />
      </Field>
      <Field label="Financial transaction">
        <StyledSelect
          value={form.financialTransactionId}
          onChange={(value) => setForm({ ...form, financialTransactionId: value })}
          options={[
            { value: "", label: "No transaction linked" },
            ...purchaseTransactions.map((txn) => ({ value: txn._id, label: `${txn.date} · ${txn.description} · ${money(Math.abs(txn.amountCents))}` })),
          ]}
        />
      </Field>
      <Field label="Receipt line label">
        <input className="input" value={form.receiptLineLabel} onChange={(event) => setForm({ ...form, receiptLineLabel: event.target.value })} />
      </Field>
      <Field label="Line number">
        <input className="input" type="number" inputMode="numeric" min="0" value={form.receiptLineIndex} onChange={(event) => setForm({ ...form, receiptLineIndex: event.target.value })} />
      </Field>
      <Field label="Quantity">
        <input className="input" type="number" inputMode="decimal" min="0" step="0.01" value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} />
      </Field>
      <Field label="Unit">
        <input className="input" value={form.unitOfMeasure} onChange={(event) => setForm({ ...form, unitOfMeasure: event.target.value })} />
      </Field>
      <Field label="Unit cost">
        <input className="input" inputMode="decimal" value={form.unitCost} onChange={(event) => setForm({ ...form, unitCost: event.target.value })} />
      </Field>
      <Field label="Total cost">
        <input className="input" inputMode="decimal" value={form.totalCost} onChange={(event) => setForm({ ...form, totalCost: event.target.value })} />
      </Field>
      <Field label="Inventory">
        <label className="checkbox">
          <input type="checkbox" checked={Boolean(form.createInventoryItem)} onChange={(event) => setForm({ ...form, createInventoryItem: event.target.checked })} />
          Link this asset to an inventory item
        </label>
      </Field>
      <Field label="Receipt line text">
        <textarea className="textarea" rows={3} value={form.sourceText} onChange={(event) => setForm({ ...form, sourceText: event.target.value })} />
      </Field>
      <Field label="Notes">
        <textarea className="textarea" rows={3} value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} />
      </Field>
    </div>
  );
}
function CustodyForm({ form, setForm, errors = {} }: { form: any; setForm: (form: any) => void; errors?: FieldErrors }) {
  const needsCustodian = form.eventType === "checkout" || form.eventType === "transfer";
  return (
    <div className="form-grid">
      <Field label="Event"><Select value={form.eventType} options={["checkout", "checkin", "transfer", "note"]} onChange={(eventType) => setForm({ ...form, eventType })} /></Field>
      <Field label="Custodian type"><Select value={form.toCustodianType} options={CUSTODIAN_TYPES} onChange={(toCustodianType) => setForm({ ...form, toCustodianType })} /></Field>
      <Field label="Custodian" required={needsCustodian} error={errors.toCustodianName}><input className="input" value={form.toCustodianName} onChange={(event) => setForm({ ...form, toCustodianName: event.target.value })} /></Field>
      <Field label="Responsible person"><input className="input" value={form.responsiblePersonName} onChange={(event) => setForm({ ...form, responsiblePersonName: event.target.value })} /></Field>
      <Field label="Location" required={form.eventType === "checkin"} error={errors.location}><input className="input" value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} /></Field>
      <Field label="Condition"><Select value={form.condition} options={ASSET_CONDITIONS} onChange={(condition) => setForm({ ...form, condition })} /></Field>
      <Field label="Expected return"><DatePicker value={form.expectedReturnDate} onChange={(value) => setForm({ ...form, expectedReturnDate: value })} /></Field>
      <Field label="Acceptance signature"><input className="input" value={form.acceptanceSignature} onChange={(event) => setForm({ ...form, acceptanceSignature: event.target.value })} /></Field>
      <Field label="Notes"><MarkdownEditor rows={4} value={form.notes} onChange={(markdown) => setForm({ ...form, notes: markdown })} /></Field>
    </div>
  );
}

function MaintenanceForm({ form, setForm, errors = {} }: { form: any; setForm: (form: any) => void; errors?: FieldErrors }) {
  return (
    <div className="form-grid">
      <Field label="Title" required error={errors.title}><input className="input" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></Field>
      <Field label="Kind" required error={errors.kind}><Select value={form.kind} options={MAINTENANCE_KINDS} onChange={(kind) => setForm({ ...form, kind })} /></Field>
      <Field label="Due date" required error={errors.dueDate}><DatePicker value={form.dueDate} onChange={(value) => setForm({ ...form, dueDate: value })} /></Field>
      <Field label="Create task"><label className="checkbox"><input type="checkbox" checked={Boolean(form.createTask)} onChange={(event) => setForm({ ...form, createTask: event.target.checked })} /> Add to Tasks</label></Field>
      <Field label="Notes"><MarkdownEditor rows={4} value={form.notes} onChange={(markdown) => setForm({ ...form, notes: markdown })} /></Field>
    </div>
  );
}

function DisposalForm({ form, setForm, errors = {} }: { form: any; setForm: (form: any) => void; errors?: FieldErrors }) {
  return (
    <div className="form-grid">
      <Field label="Disposed at" required error={errors.disposedAt}><DatePicker value={form.disposedAt} onChange={(value) => setForm({ ...form, disposedAt: value })} /></Field>
      <Field label="Method" required error={errors.disposalMethod}><Select value={form.disposalMethod} options={["sold", "donated", "recycled", "destroyed", "lost", "returned to funder"]} onChange={(disposalMethod) => setForm({ ...form, disposalMethod })} /></Field>
      <Field label="Disposal value" error={errors.disposalValueCents}><input className="input" value={form.disposalValue} onChange={(event) => setForm({ ...form, disposalValue: event.target.value })} /></Field>
      <Field label="Reason" required error={errors.disposalReason}><MarkdownEditor rows={3} value={form.disposalReason} onChange={(markdown) => setForm({ ...form, disposalReason: markdown })} /></Field>
      <Field label="Notes"><MarkdownEditor rows={3} value={form.notes} onChange={(markdown) => setForm({ ...form, notes: markdown })} /></Field>
    </div>
  );
}

/** A plain list of string choices, labelled by its enclosing `<Field>`. */
function Select({
  value,
  options,
  onChange,
  ...props
}: {
  value?: string;
  options: string[];
  onChange: (value: string) => void;
} & Pick<ComponentProps<typeof StyledSelect<string>>, "id" | "aria-describedby" | "aria-invalid" | "disabled">) {
  return (
    <StyledSelect
      {...props}
      value={value ?? ""}
      onChange={onChange}
      options={options.map((option) => ({ value: option, label: option }))}
    />
  );
}

function AssetMobileCard({
  row,
  documents,
  transactions,
  onOpen,
  onEdit,
  onAddStock,
}: {
  row: any;
  documents: any[];
  transactions: any[];
  onOpen: () => void;
  onEdit: () => void;
  onAddStock: () => void;
}) {
  const { canWrite } = useFinancePermissions();
  const hasPurchaseEvidence = Boolean(row.receiptDocumentId || row.purchaseTransactionId);
  return (
    <article className="asset-mobile-card">
      <div className="asset-mobile-card__head">
        <button className="asset-mobile-card__title" onClick={onOpen}>
          <strong>{row.name}</strong>
          <span>{[row.assetTag, row.category].filter(Boolean).join(" · ")}</span>
        </button>
        <span className="row" style={{ gap: 4, alignItems: "center", flex: "none" }}>
          <StatusBadge status={row.status} />
          <Menu
            align="right"
            trigger={
              <button type="button" className="btn btn--ghost btn--sm btn--icon" aria-label={`Actions for ${row.name}`}>
                <MoreHorizontal size={14} />
              </button>
            }
            sections={[{
              id: "asset",
              items: [
                { id: "edit", label: "Edit", icon: <Pencil size={14} />, disabled: !canWrite, onSelect: onEdit },
                ...(row.category === "Consumable" ? [{ id: "stock", label: "Add stock", icon: <Plus size={14} />, disabled: !canWrite, onSelect: onAddStock }] : []),
              ],
            }]}
          />
        </span>
      </div>
      <dl className="asset-mobile-card__facts">
        <div><dt>Location</dt><dd>{row.location || "Not set"}</dd></div>
        <div><dt>Custody</dt><dd>{row.custodianName || "Unassigned"}</dd></div>
        <div>
          <dt>{row.category === "Consumable" ? "On hand" : "Value"}</dt>
          <dd>{row.category === "Consumable" ? formatQuantity(row.quantityOnHand, row.quantityUnit) : money(row.bookValueCents ?? row.purchaseValueCents, row.currency)}</dd>
        </div>
        {row.serialNumber && <div><dt>Serial</dt><dd className="mono">{row.serialNumber}</dd></div>}
      </dl>
      {hasPurchaseEvidence && (
        <details className="asset-mobile-card__evidence">
          <summary>Purchase records</summary>
          <EvidenceCell row={row} documents={documents} transactions={transactions} />
        </details>
      )}
    </article>
  );
}

function AssetCell({ row }: { row: any }) {
  return (
    <div className="record-table__identifier-lines">
      <strong className="record-table__identifier-primary">{row.name}</strong>
      <div className="record-table__identifier-secondary muted">
        {[row.category, row.serialNumber].filter(Boolean).join(" · ")}
      </div>
    </div>
  );
}

function ValueCell({ row }: { row: any }) {
  const usingBookValue = row.bookValueCents != null;
  const amount = money(row.bookValueCents ?? row.purchaseValueCents, row.currency);
  return (
    <div>
      <span className="mono">{amount}</span>
      <div className="muted" style={{ fontSize: 11 }}>
        {usingBookValue ? "Book value" : "Purchase price"}
      </div>
    </div>
  );
}

function CustodyCell({ row }: { row: any }) {
  return (
    <div>
      <strong>{row.custodianName || "Unassigned"}</strong>
      <div className="muted">{row.responsiblePersonName || row.custodianType || "No responsible person"}</div>
    </div>
  );
}

function EvidenceCell({ row, documents, transactions }: { row: any; documents: any[]; transactions: any[] }) {
  const doc = documents.find((candidate) => candidate._id === row.receiptDocumentId);
  const txn = transactions.find((candidate) => candidate._id === row.purchaseTransactionId);
  if (!doc && !txn) return <span className="muted">No receipt linked</span>;
  return (
    <div>
      {doc ? <Link to={`/app/documents/${doc._id}`}>{doc.title}</Link> : txn ? <span className="muted">Accounting purchase linked</span> : null}
      {txn && <div><Link className="muted" to={`/app/financials?tab=transactions&transaction=${txn._id}`}>{formatDate(txn.date)} · {txn.description}</Link></div>}
    </div>
  );
}

/** Lost, in for repair or flagged — or maintenance or verification already due. */
function assetNeedsAttention(row: any) {
  if (row.status === "Disposed") return false;
  if (["Needs review", "In maintenance", "Lost"].includes(row.status)) return true;
  return isDue(row.nextMaintenanceDate, 0) || isDue(row.nextVerificationDate, 0);
}

function humanizeEventType(eventType?: string) {
  const text = String(eventType ?? "").replace(/[_-]+/g, " ").trim();
  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : "Event";
}

function StatusBadge({ status }: { status?: string }) {
  const tone = status === "Available" ? "success" : status === "Checked out" ? "info" : status === "Disposed" || status === "Lost" ? "danger" : "warn";
  return <Badge tone={tone as any}>{status || "Unknown"}</Badge>;
}

function DueDate({ date }: { date?: string }) {
  if (!date) return <span className="muted">Not scheduled</span>;
  return <Badge tone={isDue(date, 0) ? "danger" : isDue(date, 30) ? "warn" : "neutral"}>{formatDate(date)}</Badge>;
}

function formatQuantity(quantity?: number | null, unit?: string | null) {
  if (quantity == null) return "—";
  return `${quantity.toLocaleString("en-CA")}${unit ? ` ${Math.abs(quantity) === 1 ? singularUnit(unit) : unit}` : ""}`;
}

function stockTotalPreview(form: { observedQuantityBefore: string; quantityAdded: string }) {
  const observed = Number(form.observedQuantityBefore);
  const added = Number(form.quantityAdded);
  if (!Number.isFinite(observed) || !Number.isFinite(added)) return "";
  return String(observed + added);
}

function cleanEvent(form: any) {
  return {
    eventType: form.eventType,
    toCustodianType: form.toCustodianType || undefined,
    toCustodianName: form.toCustodianName || undefined,
    responsiblePersonName: form.responsiblePersonName || undefined,
    location: form.location || undefined,
    condition: form.condition || undefined,
    expectedReturnDate: form.expectedReturnDate || undefined,
    acceptanceSignature: form.acceptanceSignature || undefined,
    notes: form.notes || undefined,
  };
}
