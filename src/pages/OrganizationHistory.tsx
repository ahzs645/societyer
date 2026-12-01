import { isLocalDataRuntime } from "../lib/staticRuntime";
import { CreateMenu } from "../components/CreateMenu";
import { usePermissionedMutation } from "../hooks/usePermissionedMutation";
import { usePermissions } from "@/hooks/usePermissions";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useUrlTab } from "../hooks/useUrlTab";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { RecordNotFound } from "../components/RecordNotFound";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { Badge, Drawer, Field } from "../components/ui";
import { SourceLink } from "../components/SourceLink";
import { usePaperless } from "../hooks/usePaperless";
import { PAPERLESS_UNREACHABLE_TITLE, SourceUnavailableError } from "../lib/sourceReachability";
import { Modal } from "../components/Modal";
import { Select } from "../components/Select";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { useWorkspaceStoragePolicy } from "../hooks/useWorkspaceStoragePolicy";
import { Tabs } from "../components/primitives";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  RecordTableEmpty,
  RecordListTable,
  ObjectRecordTable,
  FIELD_TYPES,
  staticRecordTable,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Landmark,
  Newspaper,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { StatTile } from "../components/StatTile";
import { Tooltip } from "../components/Tooltip";
import { formatDueDate } from "../lib/format";

type Confidence = "High" | "Medium" | "Review";
type Status = "Draft" | "Verified" | "NeedsReview" | "Archived";
type BadgeTone = "neutral" | "success" | "warn" | "danger" | "info" | "accent";
type HistorySection = "facts" | "people" | "motions" | "budgets" | "timeline" | "sources";
const PEOPLE_SECTIONS = ["summary", "terms"] as const;
type PeopleSection = (typeof PEOPLE_SECTIONS)[number];

const HISTORY_SECTIONS: HistorySection[] = ["facts", "people", "motions", "budgets", "timeline", "sources"];

function parseHistorySection(value: string | null): HistorySection | null {
  return HISTORY_SECTIONS.includes(value as HistorySection) ? (value as HistorySection) : null;
}

const CATEGORY_OPTIONS = [
  "Legal",
  "Registry",
  "Archive",
  "Governance",
  "Minutes",
  "Finance",
  "Budget",
  "Tax",
  "Publication",
  "Policy",
  "Other",
] as const;

const CONFIDENCE_OPTIONS: Confidence[] = ["High", "Medium", "Review"];
const STATUS_OPTIONS: Status[] = ["Draft", "Verified", "NeedsReview", "Archived"];
const CHANGE_TYPE_OPTIONS = ["appointed", "elected", "removed", "resigned", "ended", "unknown"];
const LINE_SECTION_OPTIONS = ["income", "expense", "balance", "note"];

/* The shapes these lists read from `organizationHistory.list` (untyped on the wire). */
type HistorySourceRow = {
  _id: string;
  externalSystem?: string;
  externalId?: string;
  title: string;
  notes?: string;
  sourceDate?: string;
  category?: string;
  confidence: Confidence;
  url?: string;
  paperlessDocumentUrl?: string;
};
type HistoryBoardTermRow = {
  _id: string;
  personName: string;
  position: string;
  committeeName?: string;
  startDate?: string;
  endDate?: string;
  changeType?: string;
  sourceIds?: string[];
};
type HistoryBudgetRow = {
  _id: string;
  fiscalYear?: string;
  periodLabel?: string;
  sourceDate?: string;
  title: string;
  currency?: string;
  totalIncomeCents?: number;
  totalExpenseCents?: number;
  endingBalanceCents?: number;
  lines: unknown[];
  sourceIds?: string[];
};
type RegisterTransactionRow = {
  transactionDate?: string;
  monthLabel?: string;
  description?: string;
  debitCredit?: string;
  amountCents?: number;
  checkNumber?: string;
  balanceCents?: number;
  category?: string;
};

type PersonConnectionRecord = { _id: string; name: string; positions: string; termCount: number; motionCount: number };
type BoardTermRecord = {
  _id: string;
  personName: string;
  position: string;
  committeeName: string;
  startDate: string | null;
  endDate: string | null;
  changeType: string;
  sources: string;
  term: HistoryBoardTermRow;
};
type BudgetSnapshotRecord = {
  _id: string;
  fiscalYear: string;
  title: string;
  lineCount: number;
  totalIncomeCents: number | null;
  totalExpenseCents: number | null;
  endingBalanceCents: number | null;
  sources: string;
  budget: HistoryBudgetRow;
};
type SourceRecordRow = {
  _id: string;
  externalId: string;
  title: string;
  notes: string;
  sourceDate: string | null;
  category: string;
  confidence: Confidence;
  document: string;
  source: HistorySourceRow;
};
type RegisterTransactionRecord = {
  _id: string;
  transactionDate: string | null;
  description: string;
  debitCredit: string;
  amountCents: number | null;
  checkNumber: string;
  balanceCents: number | null;
  category: string;
  row: RegisterTransactionRow;
};

const CONFIDENCE_SELECT_OPTIONS = [
  { value: "High", label: "High", color: "green" },
  { value: "Medium", label: "Medium", color: "blue" },
  { value: "Review", label: "Review", color: "amber" },
] as const;

const PEOPLE_TABLE = staticRecordTable({
  id: "org-history-people",
  nameSingular: "historyPerson",
  namePlural: "historyPeople",
  labelSingular: "Person",
  labelPlural: "People",
  labelIdentifierFieldName: "name",
  fields: [
    { name: "name", label: "Person", fieldType: FIELD_TYPES.TEXT, size: 220, config: { groupable: false } },
    { name: "positions", label: "Positions", fieldType: FIELD_TYPES.TEXT, size: 320 },
    { name: "termCount", label: "Terms", fieldType: FIELD_TYPES.NUMBER, size: 100 },
    { name: "motionCount", label: "Motions", fieldType: FIELD_TYPES.NUMBER, size: 100 },
  ],
});

const BOARD_TERMS_TABLE = staticRecordTable({
  id: "org-history-board-terms",
  nameSingular: "historyBoardTerm",
  namePlural: "historyBoardTerms",
  labelSingular: "Board term",
  labelPlural: "Board service terms",
  labelIdentifierFieldName: "personName",
  fields: [
    { name: "personName", label: "Person", fieldType: FIELD_TYPES.TEXT, size: 200, config: { groupable: false } },
    { name: "position", label: "Position", fieldType: FIELD_TYPES.TEXT, size: 180 },
    { name: "committeeName", label: "Board/group", fieldType: FIELD_TYPES.TEXT, size: 180, isVisible: false },
    { name: "startDate", label: "Started", fieldType: FIELD_TYPES.DATE, size: 130 },
    { name: "endDate", label: "Ended", fieldType: FIELD_TYPES.DATE, size: 150 },
    {
      name: "changeType",
      label: "Change",
      fieldType: FIELD_TYPES.SELECT,
      size: 120,
      config: { options: CHANGE_TYPE_OPTIONS.map((value) => ({ value, label: value, color: "gray" })) },
    },
    { name: "sources", label: "Source documents", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
  ],
});

const BUDGET_SNAPSHOTS_TABLE = staticRecordTable({
  id: "org-history-budgets",
  nameSingular: "historyBudget",
  namePlural: "historyBudgets",
  labelSingular: "Budget snapshot",
  labelPlural: "Budget snapshots",
  labelIdentifierFieldName: "title",
  fields: [
    { name: "fiscalYear", label: "Fiscal year", fieldType: FIELD_TYPES.TEXT, size: 120 },
    { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
    { name: "lineCount", label: "Line items", fieldType: FIELD_TYPES.NUMBER, size: 100 },
    { name: "totalIncomeCents", label: "Income", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "totalExpenseCents", label: "Expenses", fieldType: FIELD_TYPES.CURRENCY, size: 140, config: { isCents: true } },
    { name: "endingBalanceCents", label: "Ending balance", fieldType: FIELD_TYPES.CURRENCY, size: 150, config: { isCents: true } },
    { name: "sources", label: "Source documents", fieldType: FIELD_TYPES.TEXT, size: 260, config: { groupable: false } },
  ],
});

const SOURCES_TABLE = staticRecordTable({
  id: "org-history-sources",
  nameSingular: "historySource",
  namePlural: "historySources",
  labelSingular: "Source record",
  labelPlural: "Source records",
  labelIdentifierFieldName: "title",
  fields: [
    { name: "externalId", label: "External ID", fieldType: FIELD_TYPES.TEXT, size: 150 },
    { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, size: 320, config: { groupable: false } },
    { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, size: 280 },
    { name: "sourceDate", label: "Date", fieldType: FIELD_TYPES.DATE, size: 120 },
    {
      name: "category",
      label: "Category",
      fieldType: FIELD_TYPES.SELECT,
      size: 130,
      config: { options: CATEGORY_OPTIONS.map((value) => ({ value, label: value, color: "gray" })) },
    },
    { name: "confidence", label: "Confidence", fieldType: FIELD_TYPES.SELECT, size: 120, config: { options: CONFIDENCE_SELECT_OPTIONS } },
    { name: "document", label: "Document", fieldType: FIELD_TYPES.TEXT, size: 180 },
  ],
});

const SOURCE_REGISTER_TABLE = staticRecordTable({
  id: "org-history-source-register",
  nameSingular: "historyRegisterRow",
  namePlural: "historyRegisterRows",
  labelSingular: "Register row",
  labelPlural: "Register rows",
  labelIdentifierFieldName: "description",
  fields: [
    { name: "transactionDate", label: "Period", fieldType: FIELD_TYPES.DATE, size: 130 },
    { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, size: 280, config: { groupable: false } },
    {
      name: "debitCredit",
      label: "Debit/Credit",
      fieldType: FIELD_TYPES.SELECT,
      size: 120,
      config: {
        options: [
          { value: "credit", label: "credit", color: "green" },
          { value: "debit", label: "debit", color: "amber" },
          { value: "review", label: "review", color: "gray" },
        ],
      },
    },
    { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "checkNumber", label: "Cheque/ref", fieldType: FIELD_TYPES.TEXT, size: 120 },
    { name: "balanceCents", label: "Balance", fieldType: FIELD_TYPES.CURRENCY, size: 130, config: { isCents: true } },
    { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, size: 160 },
  ],
});

function newSourceForm() {
  return {
    externalSystem: "paperless",
    externalId: "",
    title: "",
    sourceDate: "",
    category: "Other",
    confidence: "Review" as Confidence,
    notes: "",
    url: "",
  };
}

/** The current section's record type first, so "+ Add" reads as the obvious next step. */
function orderCreateItems<T extends { id: string }>(section: string, items: T[]): T[] {
  return [...items.filter((item) => item.id === section), ...items.filter((item) => item.id !== section)];
}

function newFactForm() {
  return {
    label: "",
    value: "",
    confidence: "Review" as Confidence,
    status: "Draft" as Status,
    sourceIds: [] as string[],
  };
}

function newEventForm() {
  return {
    eventDate: "",
    title: "",
    summary: "",
    category: "Other",
    confidence: "Review" as Confidence,
    status: "Draft" as Status,
    sourceIds: [] as string[],
  };
}

function newBoardTermForm() {
  return {
    personName: "",
    position: "",
    committeeName: "Executive Board",
    startDate: "",
    endDate: "",
    changeType: "unknown",
    confidence: "Review" as Confidence,
    status: "Draft" as Status,
    sourceIds: [] as string[],
    notes: "",
  };
}

function newMotionForm() {
  return {
    meetingDate: "",
    meetingTitle: "",
    motionText: "",
    outcome: "",
    movedByName: "",
    secondedByName: "",
    votesFor: "",
    votesAgainst: "",
    abstentions: "",
    category: "Governance",
    sourceIds: [] as string[],
    notes: "",
  };
}

function newBudgetForm() {
  return {
    fiscalYear: "",
    title: "",
    sourceDate: "",
    confidence: "Review" as Confidence,
    status: "Draft" as Status,
    currency: "CAD",
    totalIncomeCents: undefined as number | undefined,
    totalExpenseCents: undefined as number | undefined,
    netCents: undefined as number | undefined,
    endingBalanceCents: undefined as number | undefined,
    lines: [] as any[],
    sourceIds: [] as string[],
    notes: "",
  };
}

export function OrganizationHistoryPage() {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  const society = useSociety();
  const data = useQuery(api.organizationHistory.list, society ? { societyId: society._id } : "skip");
  const saveSourceRecord = usePermissionedMutation(api.organizationHistory.saveSource, canWrite);
  const removeSourceRaw = usePermissionedMutation(api.organizationHistory.removeSource, canWrite);
  const saveItem = usePermissionedMutation(api.organizationHistory.saveItem, canWrite);
  const removeItemRaw = usePermissionedMutation(api.organizationHistory.removeItem, canWrite);
  const toast = useToast();
  const confirm = useConfirm();
  const bulkImport = usePermissionedMutation(api.organizationHistory.bulkImport, canWrite);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const [sourceForm, setSourceForm] = useState<any | null>(null);
  const [factForm, setFactForm] = useState<any | null>(null);
  const [eventForm, setEventForm] = useState<any | null>(null);
  const [boardTermForm, setBoardTermForm] = useState<any | null>(null);
  const [motionForm, setMotionForm] = useState<any | null>(null);
  const [budgetForm, setBudgetForm] = useState<any | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [peopleSection, setPeopleSection] = useUrlTab<PeopleSection>(PEOPLE_SECTIONS, "summary", "people");
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [factsViewId, setFactsViewId] = useState<Id<"views"> | undefined>(undefined);
  const [factsFilterOpen, setFactsFilterOpen] = useState(false);
  const section = parseHistorySection(searchParams.get("section")) ?? "facts";

  const factsTableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "profileFact",
    viewId: factsViewId,
  });

  // One memo so the lists below keep their identity between renders.
  const { sources, facts, events, boardTerms, motions, budgets } = useMemo(() => ({
    sources: data?.sources ?? [],
    facts: data?.facts ?? [],
    events: data?.events ?? [],
    boardTerms: data?.boardTerms ?? [],
    motions: data?.motions ?? [],
    budgets: data?.budgets ?? [],
  }), [data]);
  const reviewCount = facts.filter((item: any) => item.status !== "Verified").length
    + events.filter((item: any) => item.status !== "Verified").length
    + sources.filter((item: any) => item.confidence === "Review").length
    + boardTerms.filter((item: any) => item.status !== "Verified").length
    + motions.filter((item: any) => !isPositiveMotionOutcome(item.outcome)).length
    + budgets.filter((item: any) => item.status === "NeedsReview").length;

  const sourceById = useMemo(() => {
    return new Map(sources.map((source: any) => [source._id, source]));
  }, [sources]);

  const factRecords = useMemo(
    () =>
      facts.map((f: any) => ({
        _id: f._id,
        label: f.label,
        value: f.value,
        confidence: f.confidence,
        status: f.status,
        sourceIds: f.sourceIds ?? [],
      })),
    [facts],
  );

  // Converted motions as flat records: every column (and the outcome group /
  // record source used by the saved views) is a plain value the record table
  // can search, filter, group, export and show in its sidebar.
  const motionRecords = useMemo(
    () =>
      motions.map((motion: any) => ({
        ...motion,
        motionTitle: motionTitle(motion),
        people: motionPeopleText(motion),
        votes: motionVoteText(motion),
        outcome: motion.outcome || "NeedsReview",
        outcomeGroup: motionOutcomeGroup(motion.outcome),
        recordSource: motionReviewSourceLabel(motion),
        sources: sourceSearchText(motion.sourceIds, sourceById),
        _searchText: [motion.motionText, sourceSearchText(motion.sourceIds, sourceById), motionReviewSourceLabel(motion)].filter(Boolean).join(" "),
      })),
    [motions, sourceById],
  );

  const peopleConnections = useMemo(
    () => buildPeopleConnections(boardTerms, motions),
    [boardTerms, motions],
  );
  const personRecords = useMemo<PersonConnectionRecord[]>(
    () => peopleConnections.map((person) => ({
      _id: person.name,
      name: person.name,
      positions: person.positions.join(", "),
      termCount: person.termCount,
      motionCount: person.motionCount,
    })),
    [peopleConnections],
  );
  const boardTermRecords = useMemo<BoardTermRecord[]>(
    () => boardTerms.map((term: HistoryBoardTermRow) => ({
      _id: term._id,
      personName: term.personName,
      position: term.position,
      committeeName: term.committeeName ?? "",
      startDate: term.startDate || null,
      endDate: term.endDate || null,
      changeType: term.changeType ?? "unknown",
      sources: sourceSearchText(term.sourceIds, sourceById),
      term,
    })),
    [boardTerms, sourceById],
  );
  const budgetRecords = useMemo<BudgetSnapshotRecord[]>(
    () => budgets.map((budget: HistoryBudgetRow) => ({
      _id: budget._id,
      fiscalYear: budgetFiscalYearLabel(budget),
      title: budget.title,
      lineCount: budget.lines.length,
      totalIncomeCents: budget.totalIncomeCents ?? null,
      totalExpenseCents: budget.totalExpenseCents ?? null,
      endingBalanceCents: budget.endingBalanceCents ?? null,
      sources: sourceSearchText(budget.sourceIds, sourceById),
      budget,
    })),
    [budgets, sourceById],
  );
  const sourceRecords = useMemo<SourceRecordRow[]>(
    () => sources.map((source: HistorySourceRow) => ({
      _id: source._id,
      externalId: source.externalId || "manual",
      title: source.title,
      notes: source.notes ?? "",
      sourceDate: source.sourceDate || null,
      category: source.category ?? "Other",
      confidence: source.confidence,
      document: sourceLabel(source),
      source,
    })),
    [sources],
  );

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  if (data === undefined) return <PageLoading />;

  // Every history delete names what is lost and asks first (G-23).
  const KIND_LABELS: Record<string, string> = { fact: "fact", event: "event", boardTerm: "board term", motion: "motion", budget: "budget snapshot" };
  const removeItem = async (args: { id: any; kind: string }) => {
    const collections: Record<string, any[]> = { fact: facts, event: events, boardTerm: boardTerms, motion: motions, budget: budgets };
    const row = (collections[args.kind] ?? []).find((item: any) => item._id === args.id);
    const name = row?.label ?? row?.title ?? row?.personName ?? (row?.motionText ? String(row.motionText).slice(0, 60) : "this record");
    const ok = await confirm({
      title: `Delete this ${KIND_LABELS[args.kind] ?? "record"}?`,
      message: `"${name || "Untitled"}" will be removed from the organization history. Its source documents are not deleted.`,
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await removeItemRaw(args);
      toast.success("Deleted");
    } catch (error) {
      toast.error("Could not delete", error instanceof Error ? error.message : String(error));
    }
  };
  const removeSource = async (args: { id: any }) => {
    const row = sources.find((item: any) => item._id === args.id);
    const ok = await confirm({
      title: "Delete this source?",
      message: `"${row?.title ?? "Untitled source"}" will be removed. Facts, events and motions that cite it lose that citation.`,
      confirmLabel: "Delete source",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await removeSourceRaw(args);
      toast.success("Source deleted");
    } catch (error) {
      toast.error("Could not delete the source", error instanceof Error ? error.message : String(error));
    }
  };
  const requireFields = (what: string, fields: Array<[string, unknown]>) => {
    const missing = fields.filter(([, value]) => value === undefined || value === null || String(value).trim() === "").map(([label]) => label);
    if (missing.length) toast.error(`${what} not saved`, `Enter ${missing.join(", ")}.`);
    return missing.length === 0;
  };

  const saveSource = async () => {
    if (!canWrite) return;
    const payload = normalizeSource(sourceForm);
    if (!requireFields("Source", [["a title", payload.title]])) return;
    await saveSourceRecord({ societyId: society._id, id: sourceForm._id, payload });
    setSourceForm(null);
  };

  const saveFact = async () => {
    if (!canWrite) return;
    const payload = normalizeFact(factForm);
    if (!requireFields("Fact", [["a label", payload.label], ["a value", payload.value]])) return;
    await saveItem({ societyId: society._id, id: factForm._id, kind: "fact", payload });
    setFactForm(null);
  };

  const saveEvent = async () => {
    if (!canWrite) return;
    const payload = normalizeEvent(eventForm);
    if (!requireFields("Event", [["a date", payload.eventDate], ["a title", payload.title], ["a summary", payload.summary]])) return;
    await saveItem({ societyId: society._id, id: eventForm._id, kind: "event", payload });
    setEventForm(null);
  };

  const saveBoardTerm = async () => {
    if (!canWrite) return;
    const payload = normalizeBoardTerm(boardTermForm);
    if (!requireFields("Board term", [["the person's name", payload.personName], ["a position", payload.position]])) return;
    await saveItem({ societyId: society._id, id: boardTermForm._id, kind: "boardTerm", payload });
    setBoardTermForm(null);
  };

  const saveMotion = async () => {
    if (!canWrite) return;
    const payload = normalizeMotion(motionForm);
    if (!requireFields("Motion", [["the meeting date", payload.meetingDate], ["the motion text", payload.motionText], ["an outcome", payload.outcome]])) return;
    await saveItem({ societyId: society._id, id: motionForm._id, kind: "motion", payload });
    setMotionForm(null);
  };

  const saveBudget = async () => {
    if (!canWrite) return;
    const payload = normalizeBudget(budgetForm);
    if (!requireFields("Budget", [["the fiscal year", payload.fiscalYear], ["a title", payload.title]])) return;
    await saveItem({ societyId: society._id, id: budgetForm._id, kind: "budget", payload });
    setBudgetForm(null);
  };

  const runBulkImport = async () => {
    if (!canWrite) return;
    try {
      const parsed = JSON.parse(importText);
      const payload = {
        sources: normalizeImportSources(parsed.sources),
        facts: normalizeImportFacts(parsed.facts),
        events: normalizeImportEvents(parsed.events),
        boardTerms: normalizeImportBoardTerms(parsed.boardTerms),
        motions: normalizeImportMotions(parsed.motions),
        budgets: normalizeImportBudgets(parsed.budgets),
      };
      const counts = Object.entries(payload).map(([key, rows]) => [key, (rows ?? []).length] as const);
      const total = counts.reduce((sum, [, count]) => sum + count, 0);
      const supplied = ["sources", "facts", "events", "boardTerms", "motions", "budgets"]
        .reduce((sum, key) => sum + (Array.isArray(parsed?.[key]) ? parsed[key].length : 0), 0);
      if (total === 0) {
        // G-25: a wrongly shaped file used to close silently with nothing imported.
        setImportError(supplied
          ? `None of the ${supplied} row(s) could be imported. Facts need a text "label" and "value"; events need "eventDate", "title" and "summary"; see the field names in the example.`
          : "Nothing to import. The JSON needs at least one of: sources, facts, events, boardTerms, motions, budgets (each an array).");
        return;
      }
      await bulkImport({ societyId: society._id, ...payload });
      const skipped = supplied - total;
      toast.success(
        `Imported ${total} record${total === 1 ? "" : "s"}`,
        [counts.filter(([, count]) => count > 0).map(([key, count]) => `${count} ${key}`).join(", "), skipped > 0 ? `${skipped} row(s) skipped as incomplete` : ""].filter(Boolean).join(" · "),
      );
      setImportText("");
      setImportError("");
      setImportOpen(false);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Import failed");
    }
  };

  const setSection = (nextSection: HistorySection) => {
    const nextParams = new URLSearchParams(searchParams);
    if (nextSection === "facts") {
      nextParams.delete("section");
    } else {
      nextParams.set("section", nextSection);
    }
    setSearchParams(nextParams);
  };

  return (
    <div className="page org-history-page">
      <PageHeader
        title="Org history"
        icon={<Newspaper size={16} />}
        iconColor="purple"
        subtitle="A source-backed profile of the organization's history."
        info={<p>Build an editable organization profile from Paperless, archive, registry and meeting records. Each fact, board term, motion and budget links back to its sources.</p>}
        actions={
          <>
            <MoreActionsMenu
              items={[
                { id: "import", label: "Import JSON", icon: <Upload size={14} />, disabled: !canWrite, onSelect: () => setImportOpen(true) },
                { id: "workflow", label: "How it works", icon: <BookOpen size={14} />, onSelect: () => setWorkflowOpen(true) },
              ]}
            />
            <CreateMenu
              label="Add"
              disabled={!canWrite}
              items={orderCreateItems(section, [
                { id: "sources", label: "Source", onSelect: () => setSourceForm(newSourceForm()) },
                { id: "facts", label: "Fact", onSelect: () => setFactForm(newFactForm()) },
                { id: "people", label: "Board term", onSelect: () => setBoardTermForm(newBoardTermForm()) },
                { id: "motions", label: "Motion", onSelect: () => setMotionForm(newMotionForm()) },
                { id: "budgets", label: "Budget snapshot", onSelect: () => setBudgetForm(newBudgetForm()) },
                { id: "timeline", label: "Timeline event", onSelect: () => setEventForm(newEventForm()) },
              ])}
            />
          </>
        }
      />

      <div className="stat-grid">
        <StatTile label="Sources" value={String(sources.length)} icon={<Archive size={14} />} sub="documents, links, and external IDs" />
        <StatTile label="Profile facts" value={String(facts.length)} icon={<FileText size={14} />} sub="editable about/profile fields" />
        <StatTile label="Converted records" value={String(boardTerms.length + motions.length + budgets.length)} icon={<BookOpen size={14} />} sub="boards, motions, and budgets" />
        <StatTile label="Needs review" value={String(reviewCount)} icon={<ShieldCheck size={14} />} sub="drafts and low-confidence records" />
      </div>

      <Tabs<HistorySection>
        value={section}
        onChange={setSection}
        items={[
          { id: "facts", label: "Facts", count: facts.length },
          { id: "people", label: "People", count: peopleConnections.length },
          { id: "motions", label: "Motions", count: motions.length },
          { id: "budgets", label: "Budgets", count: budgets.length },
          { id: "timeline", label: "Timeline", count: events.length },
          { id: "sources", label: "Sources", count: sources.length },
        ]}
      />

      {section === "facts" && (
        <div className="card">
          {!factsTableData.loading && !factsTableData.objectMetadata ? (
            <RecordTableMetadataEmpty societyId={society?._id} objectLabel="profile-fact" />
          ) : factsTableData.objectMetadata ? (
            <RecordTableScope
              tableId="profileFacts"
              objectMetadata={factsTableData.objectMetadata}
              hydratedView={factsTableData.hydratedView}
              records={factRecords}
              onUpdate={canWrite ? async ({ recordId, fieldName, value }) => {
                if (!canWrite) return;
                const existing = facts.find((f: any) => f._id === recordId);
                if (!existing) return;
                if (fieldName === "sourceIds") return;
                const merged = { ...existing, [fieldName]: value };
                const payload = normalizeFact(merged);
                if (!payload.label || !payload.value) return;
                await saveItem({
                  societyId: society._id,
                  id: existing._id,
                  kind: "fact",
                  payload,
                });
              } : undefined}
            >
              <RecordTableViewToolbar
                societyId={society._id}
                objectMetadataId={factsTableData.objectMetadata._id as Id<"objectMetadata">}
                icon={<FileText size={14} />}
                label="Profile facts"
                views={factsTableData.views}
                currentViewId={factsViewId ?? factsTableData.views[0]?._id ?? null}
                onChangeView={(viewId) => setFactsViewId(viewId as Id<"views">)}
                onOpenFilter={() => setFactsFilterOpen((x) => !x)}
              />
              <RecordTableFilterPopover open={factsFilterOpen} onClose={() => setFactsFilterOpen(false)} />
              <RecordTableFilterChips />
              <RecordTable
                loading={factsTableData.loading}
                renderCell={({ record, field }) => {
                  if (field.name === "sourceIds") {
                    return <SourceBadges ids={record.sourceIds} sourceById={sourceById} />;
                  }
                  return undefined;
                }}
                renderRowActions={(fact) => {
                  const original = facts.find((f: any) => f._id === fact._id) ?? fact;
                  return (
                    <>
                      <IconButton
                        label={`Edit ${fact.label}`}
                        onClick={() => setFactForm({ ...original, sourceIds: original.sourceIds ?? [] })}
                      >
                        <Pencil size={12} />
                      </IconButton>
                      <IconButton
                        label={`Delete ${fact.label}`}
                        onClick={() => removeItem({ id: fact._id, kind: "fact" })}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </>
                  );
                }}
              />
            </RecordTableScope>
          ) : (
            <div className="record-table__loading">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="record-table__loading-row" />
              ))}
            </div>
          )}
        </div>
      )}

      {section === "people" && (
        <div className="card">
          <div className="card__head org-history__people-head">
            <div className="org-history__people-title-row">
              <div>
                <h2 className="card__title">{peopleSection === "summary" ? "People and service" : "Board service terms"}</h2>
                <span className="card__subtitle">
                  {peopleSection === "summary"
                    ? "Derived from board terms and motion records"
                    : "Editable service terms with linked source documents"}
                </span>
              </div>
            </div>

            <div className="org-history__inline-tabs" role="tablist" aria-label="People history views">
              <button
                type="button"
                role="tab"
                aria-selected={peopleSection === "summary"}
                className={`org-history__inline-tab${peopleSection === "summary" ? " is-active" : ""}`}
                onClick={() => setPeopleSection("summary")}
              >
                <Users size={16} />
                <span>People and service</span>
                <span className="org-history__inline-tab-count">{peopleConnections.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={peopleSection === "terms"}
                className={`org-history__inline-tab${peopleSection === "terms" ? " is-active" : ""}`}
                onClick={() => setPeopleSection("terms")}
              >
                <Landmark size={16} />
                <span>Board service terms</span>
                <span className="org-history__inline-tab-count">{boardTerms.length}</span>
              </button>
            </div>
          </div>
          {peopleSection === "summary" ? (
            <RecordListTable<PersonConnectionRecord>
              variant="card"
              table={PEOPLE_TABLE}
              tableId="org-history-people"
              label="People and service"
              icon={<Users size={14} />}
              records={personRecords}
              renderCell={({ record, field }) => {
                if (field.name === "name") return <strong>{record.name}</strong>;
                if (field.name === "positions") return <span>{record.positions || "-"}</span>;
                return undefined;
              }}
              emptyState={<RecordTableEmpty title="No board or motion connections yet" />}
            />
          ) : (
            <RecordListTable<BoardTermRecord>
              variant="card"
              table={BOARD_TERMS_TABLE}
              tableId="org-history-board-terms"
              label="Board service terms"
              icon={<Landmark size={14} />}
              records={boardTermRecords}
              onOpen={(record) => setBoardTermForm({ ...record.term, sourceIds: record.term.sourceIds ?? [] })}
              renderCell={({ record, field }) => {
                if (field.name === "personName") return <strong>{record.personName}</strong>;
                if (field.name === "startDate") return <span className="muted">{formatDueDate(record.term.startDate) || "?"}</span>;
                if (field.name === "endDate") return <span className="muted">{formatDueDate(record.term.endDate) || "present/unknown"}</span>;
                if (field.name === "changeType") return <Badge>{record.term.changeType}</Badge>;
                if (field.name === "sources") return <SourceBadges ids={record.term.sourceIds} sourceById={sourceById} />;
                return undefined;
              }}
              renderRowActions={(record) => (
                <>
                  <IconButton label={`Edit ${record.personName}`} onClick={() => setBoardTermForm({ ...record.term, sourceIds: record.term.sourceIds ?? [] })}>
                    <Pencil size={12} />
                  </IconButton>
                  <IconButton label={`Delete ${record.personName}`} onClick={() => removeItem({ id: record._id, kind: "boardTerm" })}>
                    <Trash2 size={12} />
                  </IconButton>
                </>
              )}
              emptyState={<RecordTableEmpty title="No historical board terms yet" />}
            />
          )}
        </div>
      )}

      {section === "motions" && (
        <div className="card org-history__motions-card">
          <div className="card__head">
            <div>
              <h2 className="card__title">Converted motions</h2>
              <span className="card__subtitle">Paperless minute motions merged with editable org-history records</span>
            </div>
          </div>
          <ObjectRecordTable
            societyId={society?._id}
            nameSingular="historyMotion"
            label="Converted motions"
            objectLabel="converted motion"
            icon={<BookOpen size={14} />}
            records={motionRecords}
            loading={data === undefined}
            onRecordClick={(_id, motion) => setMotionForm(motionEditForm(motion))}
            emptyState={<RecordTableEmpty title="No converted motions yet" />}
            renderCell={({ record: motion, field }) => {
              if (field.name === "motionTitle") return <MotionReviewCell motion={motion} />;
              if (field.name === "meetingDate") return <span className="muted">{formatDueDate(motion.meetingDate) || "-"}</span>;
              if (field.name === "meetingTitle") return <span className="org-history__motion-meeting">{motion.meetingTitle || "-"}</span>;
              if (field.name === "people") return <MotionPeople motion={motion} />;
              if (field.name === "outcome") return <MotionOutcomeBadge outcome={motion.outcome} />;
              if (field.name === "sources") return <SourceBadges ids={motion.sourceIds} sourceById={sourceById} />;
              return undefined;
            }}
            renderRowActions={(motion) => (
              <>
                <IconButton label={isPersistedMotion(motion) ? "Edit motion" : "Review motion as org-history item"} onClick={() => setMotionForm(motionEditForm(motion))}>
                  <Pencil size={12} />
                </IconButton>
                {isPersistedMotion(motion) && (
                  <IconButton label="Delete motion" onClick={() => removeItem({ id: motion._id, kind: "motion" })}>
                    <Trash2 size={12} />
                  </IconButton>
                )}
              </>
            )}
          />
        </div>
      )}

      {section === "budgets" && (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Budget snapshots</h2>
          </div>
          <RecordListTable<BudgetSnapshotRecord>
            variant="card"
            table={BUDGET_SNAPSHOTS_TABLE}
            tableId="org-history-budgets"
            label="Budget snapshots"
            icon={<Archive size={14} />}
            records={budgetRecords}
            onOpen={(record) => navigate(`/app/org-history/budgets/${record._id}`)}
            renderCell={({ record, field }) => {
              const { budget } = record;
              if (field.name === "fiscalYear") return <span className="table__cell--mono">{record.fiscalYear}</span>;
              if (field.name === "title") return <strong>{record.title}</strong>;
              if (field.name === "totalIncomeCents") return <span className="table__cell--mono">{formatCents(budget.totalIncomeCents, budget.currency)}</span>;
              if (field.name === "totalExpenseCents") return <span className="table__cell--mono">{formatCents(budget.totalExpenseCents, budget.currency)}</span>;
              if (field.name === "endingBalanceCents") return <span className="table__cell--mono">{formatCents(budget.endingBalanceCents, budget.currency)}</span>;
              if (field.name === "sources") return <SourceBadges ids={budget.sourceIds} sourceById={sourceById} />;
              return undefined;
            }}
            renderRowActions={(record) => (
              <>
                <IconButton label={`Edit ${record.title}`} onClick={() => setBudgetForm({ ...record.budget, sourceIds: record.budget.sourceIds ?? [] })}>
                  <Pencil size={12} />
                </IconButton>
                <IconButton label={`Delete ${record.title}`} onClick={() => removeItem({ id: record._id, kind: "budget" })}>
                  <Trash2 size={12} />
                </IconButton>
              </>
            )}
            emptyState={<RecordTableEmpty title="No budget snapshots yet" />}
          />
        </div>
      )}

      {section === "timeline" && (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">History timeline</h2>
          </div>
          <div className="card__body">
            {events.length > 0 ? (
              <div className="timeline-vertical">
                {events.map((event: any) => (
                  <div className="timeline-vertical__item" key={event._id}>
                    <span className="timeline-vertical__dot" />
                    <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                      <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>{formatDueDate(event.eventDate)}</span>
                      <Badge tone="accent">{event.category}</Badge>
                      <ConfidenceBadge confidence={event.confidence} />
                      <StatusBadge status={event.status} />
                      <div style={{ flex: 1 }} />
                      <IconButton label={`Edit ${event.title}`} onClick={() => setEventForm({ ...event, sourceIds: event.sourceIds ?? [] })}>
                        <Pencil size={12} />
                      </IconButton>
                      <IconButton label={`Delete ${event.title}`} onClick={() => removeItem({ id: event._id, kind: "event" })}>
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                    <div className="timeline-vertical__title" style={{ marginTop: 4 }}>
                      <strong>{event.title}</strong>
                    </div>
                    <div className="timeline-vertical__desc">{event.summary}</div>
                    <SourceBadges ids={event.sourceIds} sourceById={sourceById} />
                  </div>
                ))}
              </div>
            ) : (
              <EmptyCallout
                title="No history events yet"
                body="Create dated milestones after source records are added and reviewed."
                action={<button className="btn-action" onClick={() => setEventForm(newEventForm())} disabled={!canWrite}><Plus size={12} /> Add event</button>}
              />
            )}
          </div>
        </div>
      )}

      {section === "sources" && (
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Source records</h2>
          </div>
          {sources.length > 0 ? (
            <RecordListTable<SourceRecordRow>
              variant="card"
              table={SOURCES_TABLE}
              tableId="org-history-sources"
              label="Source records"
              icon={<FolderOpen size={14} />}
              records={sourceRecords}
              onOpen={(record) => setSourceForm(record.source)}
              renderCell={({ record, field }) => {
                if (field.name === "externalId") return <span className="table__cell--mono">{record.externalId}</span>;
                if (field.name === "title") return <strong>{record.title}</strong>;
                if (field.name === "notes") return <span className="muted">{record.notes || "-"}</span>;
                if (field.name === "sourceDate") return <span className="muted">{formatDueDate(record.source.sourceDate) || "-"}</span>;
                if (field.name === "category") return <Badge>{record.category}</Badge>;
                if (field.name === "confidence") return <ConfidenceBadge confidence={record.confidence} />;
                if (field.name === "document") return <SourceRecordLink source={record.source} />;
                return undefined;
              }}
              renderRowActions={(record) => (
                <>
                  <IconButton label={`Edit ${record.title}`} onClick={() => setSourceForm(record.source)}>
                    <Pencil size={12} />
                  </IconButton>
                  <IconButton label={`Delete ${record.title}`} onClick={() => removeSource({ id: record._id })}>
                    <Trash2 size={12} />
                  </IconButton>
                </>
              )}
            />
          ) : (
            <div className="card__body">
              <EmptyCallout
                title="No source records yet"
                body="Start by adding Paperless document IDs or importing a reviewed JSON bundle."
                action={<button className="btn-action" onClick={() => setSourceForm(newSourceForm())} disabled={!canWrite}><Plus size={12} /> Add source</button>}
              />
            </div>
          )}
        </div>
      )}

      <Modal
        open={workflowOpen}
        onClose={() => setWorkflowOpen(false)}
        title="Import workflow"
        size="lg"
        footer={<button className="btn btn--accent" onClick={() => setWorkflowOpen(false)}>Done</button>}
      >
        <div className="col" style={{ gap: 10 }}>
          <div className="muted">Everything here is data, not UI constants.</div>
          <WorkflowRow icon={<FolderOpen size={14} />} title="Add sources" body="Create a source for each Paperless document, registry record, archive note, or manual research citation." />
          <WorkflowRow icon={<FileText size={14} />} title="Attach facts" body="Connect profile claims to one or more source records, then mark each fact draft, verified, or needs review." />
          <WorkflowRow icon={<Landmark size={14} />} title="Build timeline" body="Create dated events from verified sources without overwriting current governance state." />
          <Link to="/app/documents" className="btn-action" style={{ width: "fit-content" }} onClick={() => setWorkflowOpen(false)}>
            Open documents <ArrowRight size={12} />
          </Link>
        </div>
      </Modal>

      <Drawer
        open={!!sourceForm}
        onClose={() => setSourceForm(null)}
        title={sourceForm?._id ? "Edit source" : "Add source"}
        footer={<><button className="btn" onClick={() => setSourceForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveSource} disabled={!canWrite}>Save source</button></>}
      >
        {sourceForm && (
          <div>
            <Field label="Title" required>
              <input disabled={!canWrite} className="input" value={sourceForm.title} onChange={(e) => setSourceForm({ ...sourceForm, title: e.target.value })} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="System">
                <input disabled={!canWrite} className="input" value={sourceForm.externalSystem ?? ""} onChange={(e) => setSourceForm({ ...sourceForm, externalSystem: e.target.value })} />
              </Field>
              <Field label="External ID">
                <input disabled={!canWrite} className="input" value={sourceForm.externalId ?? ""} onChange={(e) => setSourceForm({ ...sourceForm, externalId: e.target.value })} />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Source date">
                <input disabled={!canWrite} className="input" value={sourceForm.sourceDate ?? ""} onChange={(e) => setSourceForm({ ...sourceForm, sourceDate: e.target.value })} placeholder="YYYY-MM-DD or YYYY" />
              </Field>
              <Field label="Category">
                <Select disabled={!canWrite} value={sourceForm.category} onChange={(value) => setSourceForm({ ...sourceForm, category: value })}
                  options={CATEGORY_OPTIONS.map((option) => ({ value: option, label: option }))} />
              </Field>
              <Field label="Confidence">
                <Select disabled={!canWrite} value={sourceForm.confidence} onChange={(value) => setSourceForm({ ...sourceForm, confidence: value as Confidence })}
                  options={CONFIDENCE_OPTIONS.map((option) => ({ value: option, label: option }))} />
              </Field>
            </div>
            <Field label="URL">
              <input disabled={!canWrite} className="input" value={sourceForm.url ?? ""} onChange={(e) => setSourceForm({ ...sourceForm, url: e.target.value })} />
            </Field>
            <Field label="Notes">
              <MarkdownEditor readOnly={!canWrite} rows={4} value={sourceForm.notes ?? ""} onChange={(markdown) => setSourceForm({ ...sourceForm, notes: markdown })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!factForm}
        onClose={() => setFactForm(null)}
        title={factForm?._id ? "Edit profile fact" : "Add profile fact"}
        footer={<><button className="btn" onClick={() => setFactForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveFact} disabled={!canWrite}>Save fact</button></>}
      >
        {factForm && (
          <div>
            <Field label="Label" required>
              <input disabled={!canWrite} className="input" value={factForm.label} onChange={(e) => setFactForm({ ...factForm, label: e.target.value })} />
            </Field>
            <Field label="Value" required>
              <MarkdownEditor readOnly={!canWrite} rows={4} value={factForm.value} onChange={(markdown) => setFactForm({ ...factForm, value: markdown })} />
            </Field>
            <StatusFields form={factForm} setForm={setFactForm} />
            <Field label="Sources">
              <SourcePicker sources={sources} selectedIds={factForm.sourceIds ?? []} onChange={(sourceIds) => setFactForm({ ...factForm, sourceIds })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!eventForm}
        onClose={() => setEventForm(null)}
        title={eventForm?._id ? "Edit history event" : "Add history event"}
        footer={<><button className="btn" onClick={() => setEventForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveEvent} disabled={!canWrite}>Save event</button></>}
      >
        {eventForm && (
          <div>
            <Field label="Date" required>
              <input disabled={!canWrite} className="input" value={eventForm.eventDate} onChange={(e) => setEventForm({ ...eventForm, eventDate: e.target.value })} placeholder="YYYY-MM-DD or YYYY" />
            </Field>
            <Field label="Title" required>
              <input disabled={!canWrite} className="input" value={eventForm.title} onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })} />
            </Field>
            <Field label="Summary" required>
              <MarkdownEditor readOnly={!canWrite} rows={4} value={eventForm.summary} onChange={(markdown) => setEventForm({ ...eventForm, summary: markdown })} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Category">
                <Select disabled={!canWrite} value={eventForm.category} onChange={(value) => setEventForm({ ...eventForm, category: value })}
                  options={CATEGORY_OPTIONS.map((option) => ({ value: option, label: option }))} />
              </Field>
              <StatusFields form={eventForm} setForm={setEventForm} />
            </div>
            <Field label="Sources">
              <SourcePicker sources={sources} selectedIds={eventForm.sourceIds ?? []} onChange={(sourceIds) => setEventForm({ ...eventForm, sourceIds })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import history JSON"
        footer={<><button className="btn" onClick={() => setImportOpen(false)}>Cancel</button><button className="btn btn--accent" onClick={runBulkImport} disabled={!canWrite}>Import</button></>}
      >
        <Field
          label="JSON bundle"
          hint='Shape: {"sources":[...],"facts":[...],"events":[...],"boardTerms":[...],"motions":[...],"budgets":[...]}. Converted records can reference sourceExternalIds.'
          error={importError}
        >
          <textarea disabled={!canWrite}
            className="textarea"
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError("");
            }}
            rows={16}
            spellCheck={false}
          />
        </Field>
      </Drawer>

      <Drawer
        open={!!boardTermForm}
        onClose={() => setBoardTermForm(null)}
        title={boardTermForm?._id ? "Edit board term" : "Add board term"}
        footer={<><button className="btn" onClick={() => setBoardTermForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveBoardTerm} disabled={!canWrite}>Save term</button></>}
      >
        {boardTermForm && (
          <div>
            <Field label="Person" required>
              <input disabled={!canWrite} className="input" value={boardTermForm.personName} onChange={(e) => setBoardTermForm({ ...boardTermForm, personName: e.target.value })} />
            </Field>
            <Field label="Position" required>
              <input disabled={!canWrite} className="input" value={boardTermForm.position} onChange={(e) => setBoardTermForm({ ...boardTermForm, position: e.target.value })} />
            </Field>
            <Field label="Board / committee">
              <input disabled={!canWrite} className="input" value={boardTermForm.committeeName ?? ""} onChange={(e) => setBoardTermForm({ ...boardTermForm, committeeName: e.target.value })} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Start date">
                <input disabled={!canWrite} className="input" value={boardTermForm.startDate ?? ""} onChange={(e) => setBoardTermForm({ ...boardTermForm, startDate: e.target.value })} />
              </Field>
              <Field label="End date">
                <input disabled={!canWrite} className="input" value={boardTermForm.endDate ?? ""} onChange={(e) => setBoardTermForm({ ...boardTermForm, endDate: e.target.value })} />
              </Field>
              <Field label="Change">
                <Select disabled={!canWrite} value={boardTermForm.changeType} onChange={(value) => setBoardTermForm({ ...boardTermForm, changeType: value })}
                  options={CHANGE_TYPE_OPTIONS.map((option) => ({ value: option, label: option }))} />
              </Field>
            </div>
            <StatusFields form={boardTermForm} setForm={setBoardTermForm} />
            <Field label="Notes">
              <MarkdownEditor readOnly={!canWrite} rows={4} value={boardTermForm.notes ?? ""} onChange={(markdown) => setBoardTermForm({ ...boardTermForm, notes: markdown })} />
            </Field>
            <Field label="Sources">
              <SourcePicker sources={sources} selectedIds={boardTermForm.sourceIds ?? []} onChange={(sourceIds) => setBoardTermForm({ ...boardTermForm, sourceIds })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!motionForm}
        onClose={() => setMotionForm(null)}
        title={motionForm?._id ? "Edit motion" : "Add motion"}
        footer={<><button className="btn" onClick={() => setMotionForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveMotion} disabled={!canWrite}>Save motion</button></>}
      >
        {motionForm && (
          <div>
            <Field label="Meeting date" required>
              <input disabled={!canWrite} className="input" value={motionForm.meetingDate} onChange={(e) => setMotionForm({ ...motionForm, meetingDate: e.target.value })} />
            </Field>
            <Field label="Meeting title">
              <input disabled={!canWrite} className="input" value={motionForm.meetingTitle ?? ""} onChange={(e) => setMotionForm({ ...motionForm, meetingTitle: e.target.value })} />
            </Field>
            <Field label="Motion text" required>
              <MarkdownEditor readOnly={!canWrite} rows={4} value={motionForm.motionText} onChange={(markdown) => setMotionForm({ ...motionForm, motionText: markdown })} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Outcome" required>
                <input disabled={!canWrite} className="input" value={motionForm.outcome} onChange={(e) => setMotionForm({ ...motionForm, outcome: e.target.value })} />
              </Field>
              <Field label="Category">
                <input disabled={!canWrite} className="input" value={motionForm.category} onChange={(e) => setMotionForm({ ...motionForm, category: e.target.value })} />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Moved by">
                <input disabled={!canWrite} className="input" value={motionForm.movedByName ?? ""} onChange={(e) => setMotionForm({ ...motionForm, movedByName: e.target.value })} />
              </Field>
              <Field label="Seconded by">
                <input disabled={!canWrite} className="input" value={motionForm.secondedByName ?? ""} onChange={(e) => setMotionForm({ ...motionForm, secondedByName: e.target.value })} />
              </Field>
            </div>
            <div className="row" style={{ gap: 12 }}>
              <NumberField label="For" value={motionForm.votesFor} onChange={(votesFor) => setMotionForm({ ...motionForm, votesFor })} />
              <NumberField label="Against" value={motionForm.votesAgainst} onChange={(votesAgainst) => setMotionForm({ ...motionForm, votesAgainst })} />
              <NumberField label="Abstain" value={motionForm.abstentions} onChange={(abstentions) => setMotionForm({ ...motionForm, abstentions })} />
            </div>
            <Field label="Notes">
              <MarkdownEditor readOnly={!canWrite} rows={4} value={motionForm.notes ?? ""} onChange={(markdown) => setMotionForm({ ...motionForm, notes: markdown })} />
            </Field>
            <Field label="Sources">
              <SourcePicker sources={sources} selectedIds={motionForm.sourceIds ?? []} onChange={(sourceIds) => setMotionForm({ ...motionForm, sourceIds })} />
            </Field>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!budgetForm}
        onClose={() => setBudgetForm(null)}
        title={budgetForm?._id ? "Edit budget snapshot" : "Add budget snapshot"}
        footer={<><button className="btn" onClick={() => setBudgetForm(null)}>Cancel</button><button className="btn btn--accent" onClick={saveBudget} disabled={!canWrite}>Save budget</button></>}
      >
        {budgetForm && (
          <div>
            <Field label="Fiscal year" required>
              <input disabled={!canWrite} className="input" value={budgetForm.fiscalYear ?? ""} onChange={(e) => setBudgetForm({ ...budgetForm, fiscalYear: e.target.value })} />
            </Field>
            <Field label="Title" required>
              <input disabled={!canWrite} className="input" value={budgetForm.title} onChange={(e) => setBudgetForm({ ...budgetForm, title: e.target.value })} />
            </Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Source date">
                <input disabled={!canWrite} className="input" value={budgetForm.sourceDate ?? ""} onChange={(e) => setBudgetForm({ ...budgetForm, sourceDate: e.target.value })} />
              </Field>
              <Field label="Currency">
                <input disabled={!canWrite} className="input" value={budgetForm.currency} onChange={(e) => setBudgetForm({ ...budgetForm, currency: e.target.value.toUpperCase() })} />
              </Field>
            </div>
            <StatusFields form={budgetForm} setForm={setBudgetForm} />
            <div className="row" style={{ gap: 12 }}>
              <MoneyField label="Income" value={budgetForm.totalIncomeCents} onChange={(totalIncomeCents) => setBudgetForm({ ...budgetForm, totalIncomeCents })} />
              <MoneyField label="Expenses" value={budgetForm.totalExpenseCents} onChange={(totalExpenseCents) => setBudgetForm({ ...budgetForm, totalExpenseCents })} />
            </div>
            <div className="row" style={{ gap: 12 }}>
              <MoneyField label="Net" value={budgetForm.netCents} onChange={(netCents) => setBudgetForm({ ...budgetForm, netCents })} />
              <MoneyField label="Ending balance" value={budgetForm.endingBalanceCents} onChange={(endingBalanceCents) => setBudgetForm({ ...budgetForm, endingBalanceCents })} />
            </div>
            <Field label="Line items">
              <BudgetLinesEditor lines={budgetForm.lines ?? []} onChange={(lines) => setBudgetForm({ ...budgetForm, lines })} />
            </Field>
            <Field label="Notes">
              <MarkdownEditor readOnly={!canWrite} rows={4} value={budgetForm.notes ?? ""} onChange={(markdown) => setBudgetForm({ ...budgetForm, notes: markdown })} />
            </Field>
            <Field label="Sources">
              <SourcePicker sources={sources} selectedIds={budgetForm.sourceIds ?? []} onChange={(sourceIds) => setBudgetForm({ ...budgetForm, sourceIds })} />
            </Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}

export function OrganizationHistoryBudgetPage() {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  const { budgetId } = useParams();
  const society = useSociety();
  const data = useQuery(api.organizationHistory.list, society ? { societyId: society._id } : "skip");
  const extractBudgetSourceDetails = usePermissionedMutation(api.organizationHistory.extractBudgetSourceDetails, canWrite);
  const toast = useToast();
  const [extracting, setExtracting] = useState(false);
  const [collapsedBudgetGroups, setCollapsedBudgetGroups] = useState<Record<string, boolean>>({});

  const sources = data?.sources ?? [];
  const budgets = data?.budgets ?? [];
  const sourceById = useMemo(() => {
    return new Map(sources.map((source: any) => [source._id, source]));
  }, [sources]);
  const budget = budgets.find((item: any) => item._id === budgetId);
  const budgetLines = Array.isArray(budget?.lines) ? budget.lines : [];
  const budgetReconciliation = (() => {
    const out: string[] = [];
    const sumFor = (pattern: RegExp) => budgetLines
      .filter((line: any) => pattern.test(String(line.section ?? "")) && typeof line.amountCents === "number")
      .reduce((sum: number, line: any) => sum + line.amountCents, 0);
    const pairs: Array<[string, number | undefined, number, boolean]> = [
      ["Income", budget?.totalIncomeCents, sumFor(/income|revenue/i), budgetLines.some((line: any) => /income|revenue/i.test(String(line.section ?? "")))],
      ["Expenses", budget?.totalExpenseCents, sumFor(/expense|cost/i), budgetLines.some((line: any) => /expense|cost/i.test(String(line.section ?? "")))],
    ];
    for (const [label, header, lines, hasLines] of pairs) {
      if (typeof header === "number" && hasLines && header !== lines) {
        out.push(`${label}: header ${formatCents(header, budget?.currency)} vs lines ${formatCents(lines, budget?.currency)} (difference ${formatCents(header - lines, budget?.currency)}).`);
      }
    }
    return out;
  })();
  const budgetLineGroups = useMemo(() => groupBudgetLines(budgetLines), [budgetLines]);
  const budgetTotalMismatches = useMemo(() => budgetHeaderMismatches(budget, budgetLineGroups), [budget, budgetLineGroups]);
  const registerTransactions = Array.isArray(budget?.registerTransactions) ? budget.registerTransactions : [];
  // Register rows have no ids of their own; their position in the source keeps them apart.
  const registerRecords = useMemo<RegisterTransactionRecord[]>(() => {
    const rows: RegisterTransactionRow[] = Array.isArray(budget?.registerTransactions) ? budget.registerTransactions : [];
    return rows.map((row, index) => ({
      _id: `register-${index}`,
      transactionDate: row.transactionDate || null,
      description: row.description ?? "",
      debitCredit: row.debitCredit ?? "review",
      amountCents: row.amountCents ?? null,
      checkNumber: row.checkNumber ?? "",
      balanceCents: row.balanceCents ?? null,
      category: row.category ?? "",
      row,
    }));
  }, [budget]);
  const sourceObservations = Array.isArray(budget?.sourceObservations) ? budget.sourceObservations : [];
  const sourceSummary = budget?.sourceSummary;
  const fiscalYearLabel = budgetFiscalYearLabel(budget);

  const toggleBudgetGroup = (groupKey: string) => {
    setCollapsedBudgetGroups((current) => ({
      ...current,
      [groupKey]: !current[groupKey],
    }));
  };

  const runSourceExtraction = async () => {
    if (!canWrite || !society || !budget?._id) return;
    setExtracting(true);
    try {
      const result = await extractBudgetSourceDetails({ societyId: society._id, budgetId: budget._id });
      if (!result) {
        toast.error("No linked budget source could be extracted.");
        return;
      }
      toast.success(`Extracted ${result.budgetLineCount} budget lines and ${result.registerTransactionCount} register rows.`);
    } catch (error: any) {
      toast.error(error?.message ?? "Could not extract budget source details");
    } finally {
      setExtracting(false);
    }
  };

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;
  if (data === undefined) return <PageLoading />;

  if (!budget) {
    return <RecordNotFound recordLabel="Budget snapshot" backTo="/app/org-history?section=budgets" backLabel="Org history" icon={<Archive size={16} />} description="It may have been deleted." />;
  }

  return (
    <div className="page">
      <PageHeader
        title={budget.title}
        icon={<Archive size={16} />}
        iconColor="purple"
        subtitle={`Budget snapshot · ${fiscalYearLabel}${budget.sourceDate ? ` · source date ${budget.sourceDate}` : ""}`}
        actions={(
          <>
            <button
              className="btn-action"
              type="button"
              disabled={!canWrite || (extracting || !budget.sourceIds?.length)}
              title={!budget.sourceIds?.length ? "Link a source document to this budget snapshot to extract its detail." : !canWrite ? "You need write access to extract source detail." : undefined}
              onClick={runSourceExtraction}
            >
              {extracting ? <RefreshCw size={12} /> : <FileText size={12} />}
              {extracting ? "Extracting" : "Extract source detail"}
            </button>
            <Link className="btn-action" to="/app/org-history?section=budgets"><ArrowLeft size={12} /> Org history</Link>
          </>
        )}
      />

      {budgetReconciliation.length > 0 && (
        <div className="bylaw-rules__notice" role="status" style={{ marginBottom: 12 }}>
          <span>
            <strong>Totals do not match the line items.</strong>{" "}
            {budgetReconciliation.join(" ")} The header totals come from the source summary; the line items may be incomplete. Review the source before relying on either.
          </span>
        </div>
      )}
      <div className="stat-grid org-history__budget-stats">
        <StatTile label="Fiscal year" value={fiscalYearLabel} icon={<BookOpen size={14} />} sub={budget.sourceDate || "No source date"} />
        <StatTile label="Income" value={formatCents(budget.totalIncomeCents, budget.currency)} icon={<FileText size={14} />} />
        <StatTile label="Expenses" value={formatCents(budget.totalExpenseCents, budget.currency)} icon={<FileText size={14} />} />
        <StatTile label="Register rows" value={String(registerTransactions.length)} icon={<Archive size={14} />} sub={sourceSummary?.pageCount ? `${sourceSummary.pageCount} source pages` : undefined} />
      </div>

      {budgetTotalMismatches.length > 0 && (
        <div className="callout callout--warn" role="note" style={{ marginBottom: 16 }}>
          <div className="callout__body">
            <strong className="callout__title">Totals do not match the line items</strong>
            {budgetTotalMismatches.map((row) => (
              <div key={row.label} className="callout__note">
                {row.label}: snapshot total {formatCents(row.headerCents, budget.currency)}, line items add up to {formatCents(row.linesCents, budget.currency)} (difference {formatCents(row.headerCents - row.linesCents, budget.currency)}).
              </div>
            ))}
            <div className="callout__note muted">Some lines may be missing from the extraction, or the source total may include items that are not itemized. Check the source document before relying on these figures.</div>
          </div>
        </div>
      )}

      <div className="two-col org-history__budget-detail-grid">
        <div className="card">
          <div className="card__head">
            <h2 className="card__title">Line items</h2>
            <span className="card__subtitle">{budgetLines.length} item{budgetLines.length === 1 ? "" : "s"}</span>
          </div>
          <TableScroll>
            <table className="table table--report org-history__budget-lines">
              <thead>
                <tr>
                  <th>Line item</th>
                  <th>Type</th>
                  <th className="num">Amount</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {budgetLineGroups.map((group) => {
                  const collapsed = collapsedBudgetGroups[group.key] === true;
                  return (
                    <Fragment key={group.key}>
                      <tr className="org-history__budget-group-row">
                        <td>
                          <button
                            className="org-history__budget-group-toggle"
                            type="button"
                            aria-expanded={!collapsed}
                            aria-label={`${collapsed ? "Expand" : "Collapse"} ${group.label} budget lines`}
                            onClick={() => toggleBudgetGroup(group.key)}
                          >
                            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            <span>{group.label}</span>
                            <span className="org-history__budget-group-count">{group.lines.length}</span>
                          </button>
                        </td>
                        <td className="org-history__budget-cell--repeat"><Badge>{formatBudgetSection(group.section)}</Badge></td>
                        <td className="table__cell--mono num">{formatCents(group.totalCents, budget.currency)}</td>
                        <td className="muted">{group.hasExplicitTotal ? "Source total" : "Calculated from visible lines"}</td>
                      </tr>
                      {!collapsed && group.lines.map((line: any, index: number) => (
                        <tr key={`${group.key}-${line.section}-${line.label}-${index}`} className={isBudgetTotalLine(line) ? "org-history__budget-line-row is-total" : "org-history__budget-line-row"}>
                          <td>
                            <div className="org-history__budget-line-label">
                              <span>{line.label}</span>
                              {line.rawLabel && line.rawLabel !== line.label && <span className="muted">{line.rawLabel}</span>}
                            </div>
                          </td>
                          <td className={formatBudgetLineType(line.lineType ?? line.section) === group.label ? "org-history__budget-cell--repeat" : undefined}>{formatBudgetLineType(line.lineType ?? line.section)}</td>
                          <td className="table__cell--mono num">{formatCents(line.amountCents, budget.currency)}</td>
                          <td className={line.notes ? "muted" : "muted org-history__budget-cell--repeat"}>{line.notes || "-"}</td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
                {budgetLineGroups.length === 0 && (
                  <tr><td colSpan={4} className="muted" style={{ textAlign: "center", padding: 18 }}>No line items recorded.</td></tr>
                )}
              </tbody>
            </table>
          </TableScroll>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="card__head">
              <h2 className="card__title">Source documents</h2>
              <span className="card__subtitle">Paperless and archive links</span>
            </div>
            <div className="card__body">
              <SourceDocumentList ids={budget.sourceIds} sourceById={sourceById} societyId={society._id} />
            </div>
          </div>

          {sourceSummary && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Source extraction</h2>
                <span className="card__subtitle">{sourceSummary.extractedAtISO ?? "Extracted source detail"}</span>
              </div>
              <div className="card__body">
                <div className="kv-list">
                  <div><span>Prepared by</span><strong>{sourceSummary.preparedBy ?? "-"}</strong></div>
                  <div><span>Last modified</span><strong>{sourceSummary.lastModified ?? "-"}</strong></div>
                  <div><span>Budget rows</span><strong>{sourceSummary.budgetLineCount ?? 0}</strong></div>
                  <div><span>Register rows</span><strong>{sourceSummary.registerTransactionCount ?? 0}</strong></div>
                  <div><span>Closing balance</span><strong>{formatCents(sourceSummary.closingBalanceCents, budget.currency)}</strong></div>
                </div>
              </div>
            </div>
          )}

          {budget.notes && (
            <div className="card">
              <div className="card__head">
                <h2 className="card__title">Notes</h2>
              </div>
              <div className="card__body muted">{budget.notes}</div>
            </div>
          )}
        </div>
      </div>

      {registerTransactions.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card__head">
            <h2 className="card__title">Source register</h2>
            <span className="card__subtitle">Debit, credit, cheque/reference, and running-balance candidates from the linked PDF</span>
          </div>
          <RecordListTable<RegisterTransactionRecord>
            variant="card"
            table={SOURCE_REGISTER_TABLE}
            tableId="org-history-source-register"
            label="Source register"
            icon={<FileText size={14} />}
            records={registerRecords}
            renderCell={({ record, field }) => {
              const { row } = record;
              if (field.name === "transactionDate") return <span>{row.monthLabel ?? formatDueDate(row.transactionDate)}</span>;
              if (field.name === "description") return <strong>{row.description}</strong>;
              if (field.name === "debitCredit")
                return <Badge tone={row.debitCredit === "credit" ? "success" : row.debitCredit === "debit" ? "warn" : "neutral"}>{row.debitCredit ?? "review"}</Badge>;
              if (field.name === "amountCents") return <span className="table__cell--mono">{formatCents(row.amountCents, budget.currency)}</span>;
              if (field.name === "balanceCents") return <span className="table__cell--mono">{formatCents(row.balanceCents, budget.currency)}</span>;
              if (field.name === "checkNumber") return <span className="table__cell--mono">{row.checkNumber ?? "-"}</span>;
              if (field.name === "category") return <span>{row.category ?? "-"}</span>;
              return undefined;
            }}
          />
        </div>
      )}

      {sourceObservations.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card__head">
            <h2 className="card__title">Unlabelled source figures</h2>
            <span className="card__subtitle">OCR amounts that need reviewer labelling before use</span>
          </div>
          <TableScroll>
            <table className="table table--report">
              <thead>
                <tr>
                  <th>Label</th>
                  <th className="num">Amount</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {sourceObservations.map((row: any, index: number) => (
                  <tr key={`${row.label}-${index}`}>
                    <td><strong>{row.label}</strong></td>
                    <td className="table__cell--mono num">{formatCents(row.amountCents, budget.currency)}</td>
                    <td className="muted">{row.notes ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}
    </div>
  );
}

function normalizeOptional(value: unknown) {
  const text = String(value ?? "").trim();
  return text ? text : undefined;
}

function normalizeSource(form: any) {
  return {
    externalSystem: normalizeOptional(form.externalSystem),
    externalId: normalizeOptional(form.externalId),
    title: String(form.title ?? "").trim(),
    sourceDate: normalizeOptional(form.sourceDate),
    category: String(form.category ?? "Other"),
    confidence: (form.confidence ?? "Review") as Confidence,
    notes: normalizeOptional(form.notes),
    url: normalizeOptional(form.url),
  };
}

function normalizeFact(form: any) {
  return {
    label: String(form.label ?? "").trim(),
    value: String(form.value ?? "").trim(),
    confidence: (form.confidence ?? "Review") as Confidence,
    status: (form.status ?? "Draft") as Status,
    sourceIds: form.sourceIds ?? [],
  };
}

function normalizeEvent(form: any) {
  return {
    eventDate: String(form.eventDate ?? "").trim(),
    title: String(form.title ?? "").trim(),
    summary: String(form.summary ?? "").trim(),
    category: String(form.category ?? "Other"),
    confidence: (form.confidence ?? "Review") as Confidence,
    status: (form.status ?? "Draft") as Status,
    sourceIds: form.sourceIds ?? [],
  };
}

function normalizeBoardTerm(form: any) {
  return {
    personName: String(form.personName ?? "").trim(),
    position: String(form.position ?? "").trim(),
    committeeName: normalizeOptional(form.committeeName),
    startDate: normalizeOptional(form.startDate),
    endDate: normalizeOptional(form.endDate),
    changeType: String(form.changeType ?? "unknown"),
    confidence: (form.confidence ?? "Review") as Confidence,
    status: (form.status ?? "Draft") as Status,
    sourceIds: form.sourceIds ?? [],
    notes: normalizeOptional(form.notes),
  };
}

function normalizeMotion(form: any) {
  return {
    meetingDate: String(form.meetingDate ?? "").trim(),
    meetingTitle: normalizeOptional(form.meetingTitle),
    motionText: String(form.motionText ?? "").trim(),
    outcome: String(form.outcome ?? "").trim(),
    movedByName: normalizeOptional(form.movedByName),
    secondedByName: normalizeOptional(form.secondedByName),
    votesFor: normalizeNumber(form.votesFor),
    votesAgainst: normalizeNumber(form.votesAgainst),
    abstentions: normalizeNumber(form.abstentions),
    category: String(form.category ?? "Governance"),
    sourceIds: form.sourceIds ?? [],
    notes: normalizeOptional(form.notes),
  };
}

function motionTitle(motion: any) {
  return String(motion?.motionText || motion?.meetingTitle || motion?.category || "Motion").trim();
}

function MotionReviewCell({ motion }: { motion: any }) {
  // Rendered inside the record's open button, so it stays free of links; the
  // source documents have their own column.
  return (
    <span className="org-history__motion-cell">
      <span className="org-history__motion-text">{motionTitle(motion)}</span>
      <span className="org-history__motion-meta">
        <span>{formatDueDate(motion.meetingDate) || "Undated"}</span>
        {motion.meetingTitle && <span>{motion.meetingTitle}</span>}
        <Badge tone={motionReviewSourceTone(motion)}>{motionReviewSourceLabel(motion)}</Badge>
        {motion.matchedPaperlessMinutes && isPersistedMotion(motion) && <Badge tone="info">Matched minutes</Badge>}
      </span>
    </span>
  );
}

function MotionPeople({ motion }: { motion: any }) {
  const people = motionPeopleText(motion);
  const votes = motionVoteText(motion);
  if (!people && !votes) return <span className="muted">-</span>;
  return (
    <div className="org-history__motion-people">
      {people && <span>{people}</span>}
      {votes && <span className="table__cell--mono muted">{votes}</span>}
    </div>
  );
}

function MotionOutcomeBadge({ outcome }: { outcome: string }) {
  return <Badge tone={motionOutcomeTone(outcome)}>{outcome || "NeedsReview"}</Badge>;
}

function motionPeopleText(motion: any) {
  return [motion.movedByName, motion.secondedByName].map(normalizeOptional).filter(Boolean).join(" / ");
}

function motionVoteText(motion: any) {
  return [
    motion.votesFor != null ? `For ${motion.votesFor}` : "",
    motion.votesAgainst != null ? `Against ${motion.votesAgainst}` : "",
    motion.abstentions != null ? `Abstain ${motion.abstentions}` : "",
  ].filter(Boolean).join(" · ");
}

function isPersistedMotion(motion: any) {
  return motion?.motionRecordSource !== "paperlessMinutes" && !String(motion?._id ?? "").startsWith("minutes:");
}

function motionEditForm(motion: any) {
  const form = {
    meetingDate: motion.meetingDate ?? "",
    meetingTitle: motion.meetingTitle ?? "",
    motionText: motion.motionText ?? "",
    outcome: motion.outcome ?? "",
    movedByName: motion.movedByName ?? "",
    secondedByName: motion.secondedByName ?? "",
    votesFor: motion.votesFor ?? "",
    votesAgainst: motion.votesAgainst ?? "",
    abstentions: motion.abstentions ?? "",
    category: motion.category ?? "Governance",
    sourceIds: motion.sourceIds ?? [],
    notes: motion.notes ?? "",
  };
  return isPersistedMotion(motion) ? { ...form, _id: motion._id } : form;
}

function motionReviewSourceLabel(motion: any) {
  return motion?.motionRecordSource === "paperlessMinutes" ? "Paperless minutes" : "Org history";
}

function motionReviewSourceTone(motion: any): BadgeTone {
  return motion?.motionRecordSource === "paperlessMinutes" ? "info" : "neutral";
}

function motionOutcomeTone(outcome: string): BadgeTone {
  const text = String(outcome ?? "").toLowerCase();
  if (isPositiveMotionOutcome(text)) return "success";
  if (text.includes("defeat") || text.includes("reject") || text.includes("fail")) return "danger";
  if (text.includes("table") || text.includes("pending") || text.includes("review")) return "warn";
  return "neutral";
}

function motionOutcomeGroup(outcome: unknown) {
  const text = String(outcome ?? "").toLowerCase();
  if (isPositiveMotionOutcome(text)) return "passed";
  if (text.includes("defeat") || text.includes("reject") || text.includes("fail")) return "defeated";
  if (text.includes("table") || text.includes("pending")) return "pending";
  return "unclear";
}

function isPositiveMotionOutcome(outcome: unknown) {
  const text = String(outcome ?? "").toLowerCase();
  return text.includes("pass") || text.includes("approv") || text.includes("carried") || text.includes("carry") || text.includes("unanimous");
}

function normalizeBudget(form: any) {
  return {
    fiscalYear: String(form.fiscalYear ?? "").trim(),
    title: String(form.title ?? "").trim(),
    sourceDate: normalizeOptional(form.sourceDate),
    confidence: (form.confidence ?? "Review") as Confidence,
    status: (form.status ?? "Draft") as Status,
    currency: String(form.currency ?? "CAD").trim().toUpperCase(),
    totalIncomeCents: normalizeNumber(form.totalIncomeCents),
    totalExpenseCents: normalizeNumber(form.totalExpenseCents),
    netCents: normalizeNumber(form.netCents),
    endingBalanceCents: normalizeNumber(form.endingBalanceCents),
    lines: normalizeBudgetLines(form.lines),
    sourceIds: form.sourceIds ?? [],
    notes: normalizeOptional(form.notes),
  };
}

function normalizeNumber(value: unknown) {
  if (value === "" || value === undefined || value === null) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function normalizeImportSources(value: any) {
  return Array.isArray(value) ? value.map(normalizeSource).filter((source) => source.title) : [];
}

function normalizeImportFacts(value: any) {
  if (!Array.isArray(value)) return [];
  return value.map((fact) => ({
    label: String(fact.label ?? "").trim(),
    value: String(fact.value ?? "").trim(),
    confidence: (fact.confidence ?? "Review") as Confidence,
    status: (fact.status ?? "Draft") as Status,
    sourceExternalIds: Array.isArray(fact.sourceExternalIds) ? fact.sourceExternalIds.map(String) : [],
  })).filter((fact) => fact.label && fact.value);
}

function normalizeImportEvents(value: any) {
  if (!Array.isArray(value)) return [];
  return value.map((event) => ({
    eventDate: String(event.eventDate ?? "").trim(),
    title: String(event.title ?? "").trim(),
    summary: String(event.summary ?? "").trim(),
    category: String(event.category ?? "Other"),
    confidence: (event.confidence ?? "Review") as Confidence,
    status: (event.status ?? "Draft") as Status,
    sourceExternalIds: Array.isArray(event.sourceExternalIds) ? event.sourceExternalIds.map(String) : [],
  })).filter((event) => event.eventDate && event.title && event.summary);
}

function normalizeImportBoardTerms(value: any) {
  if (!Array.isArray(value)) return [];
  return value.map((term) => ({
    personName: String(term.personName ?? "").trim(),
    position: String(term.position ?? "").trim(),
    committeeName: normalizeOptional(term.committeeName),
    startDate: normalizeOptional(term.startDate),
    endDate: normalizeOptional(term.endDate),
    changeType: String(term.changeType ?? "unknown"),
    confidence: (term.confidence ?? "Review") as Confidence,
    status: (term.status ?? "Draft") as Status,
    sourceExternalIds: Array.isArray(term.sourceExternalIds) ? term.sourceExternalIds.map(String) : [],
    notes: normalizeOptional(term.notes),
  })).filter((term) => term.personName && term.position);
}

function normalizeImportMotions(value: any) {
  if (!Array.isArray(value)) return [];
  return value.map((motion) => ({
    meetingDate: String(motion.meetingDate ?? "").trim(),
    meetingTitle: normalizeOptional(motion.meetingTitle),
    motionText: String(motion.motionText ?? "").trim(),
    outcome: String(motion.outcome ?? "").trim(),
    movedByName: normalizeOptional(motion.movedByName),
    secondedByName: normalizeOptional(motion.secondedByName),
    votesFor: normalizeNumber(motion.votesFor),
    votesAgainst: normalizeNumber(motion.votesAgainst),
    abstentions: normalizeNumber(motion.abstentions),
    category: String(motion.category ?? "Governance"),
    sourceExternalIds: Array.isArray(motion.sourceExternalIds) ? motion.sourceExternalIds.map(String) : [],
    notes: normalizeOptional(motion.notes),
  })).filter((motion) => motion.meetingDate && motion.motionText && motion.outcome);
}

function normalizeImportBudgets(value: any) {
  if (!Array.isArray(value)) return [];
  return value.map((budget) => ({
    fiscalYear: String(budget.fiscalYear ?? "").trim(),
    title: String(budget.title ?? "").trim(),
    sourceDate: normalizeOptional(budget.sourceDate),
    confidence: (budget.confidence ?? "Review") as Confidence,
    status: (budget.status ?? "Draft") as Status,
    currency: String(budget.currency ?? "CAD").trim().toUpperCase(),
    totalIncomeCents: normalizeNumber(budget.totalIncomeCents),
    totalExpenseCents: normalizeNumber(budget.totalExpenseCents),
    netCents: normalizeNumber(budget.netCents),
    endingBalanceCents: normalizeNumber(budget.endingBalanceCents),
    lines: normalizeBudgetLines(budget.lines),
    sourceExternalIds: Array.isArray(budget.sourceExternalIds) ? budget.sourceExternalIds.map(String) : [],
    notes: normalizeOptional(budget.notes),
  })).filter((budget) => budget.fiscalYear && budget.title);
}

function normalizeBudgetLines(lines: any[]) {
  if (!Array.isArray(lines)) return [];
  return lines
    .map((line) => ({
      section: String(line.section ?? "note"),
      label: String(line.label ?? "").trim(),
      amountCents: normalizeNumber(line.amountCents),
      notes: normalizeOptional(line.notes),
    }))
    .filter((line) => line.label);
}

function buildPeopleConnections(boardTerms: any[], motions: any[]) {
  const byName = new Map<string, { name: string; positions: Set<string>; termCount: number; motionCount: number }>();
  const ensure = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return null;
    if (!byName.has(trimmed)) byName.set(trimmed, { name: trimmed, positions: new Set(), termCount: 0, motionCount: 0 });
    return byName.get(trimmed)!;
  };

  for (const term of boardTerms) {
    const person = ensure(term.personName);
    if (!person) continue;
    person.positions.add(term.position);
    person.termCount += 1;
  }

  for (const motion of motions) {
    for (const name of [motion.movedByName, motion.secondedByName]) {
      const person = ensure(name ?? "");
      if (person) person.motionCount += 1;
    }
  }

  return [...byName.values()]
    .map((person) => ({
      ...person,
      positions: [...person.positions].sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function formatCents(value: number | undefined, currency = "CAD") {
  if (value == null) return "-";
  return new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(value / 100);
}

function budgetFiscalYearLabel(budget: any) {
  const explicit = String(budget?.fiscalYear ?? budget?.periodLabel ?? "").trim();
  if (explicit) return explicit;
  const sourceYear = String(budget?.sourceDate ?? "").match(/\b(?:19|20)\d{2}\b/)?.[0];
  return sourceYear ?? "Unspecified";
}

type BudgetLineGroup = {
  key: string;
  label: string;
  section: string;
  lines: any[];
  totalCents?: number;
  hasExplicitTotal: boolean;
};

function groupBudgetLines(lines: any[]): BudgetLineGroup[] {
  const groups: BudgetLineGroup[] = [];
  const groupByKey = new Map<string, BudgetLineGroup>();

  for (const line of lines) {
    const section = normalizeText(line?.section) || "note";
    const label = normalizeText(line?.category) || formatBudgetSection(section);
    const key = `${section}:${label.toLowerCase()}`;
    let group = groupByKey.get(key);

    if (!group) {
      group = { key, label, section, lines: [], hasExplicitTotal: false };
      groups.push(group);
      groupByKey.set(key, group);
    }

    group.lines.push(line);
  }

  return groups.map((group) => {
    const explicitTotalLine = [...group.lines].reverse().find((line) => isBudgetTotalLine(line) && typeof line?.amountCents === "number");
    const numericDetailLines = group.lines.filter((line) => !isBudgetTotalLine(line) && typeof line?.amountCents === "number");
    const detailTotalCents = numericDetailLines.reduce((total, line) => total + line.amountCents, 0);

    return {
      ...group,
      totalCents: explicitTotalLine?.amountCents ?? (numericDetailLines.length > 0 ? detailTotalCents : undefined),
      hasExplicitTotal: Boolean(explicitTotalLine),
    };
  });
}

/** Header income/expense totals that disagree with the sum of their line groups (L14). */
function budgetHeaderMismatches(budget: any, groups: BudgetLineGroup[]) {
  const rows: Array<{ label: string; headerCents: number; linesCents: number }> = [];
  if (!budget) return rows;
  const sum = (pattern: RegExp) => {
    const matching = groups.filter((group) => pattern.test(group.section) && typeof group.totalCents === "number");
    return matching.length ? matching.reduce((total, group) => total + Number(group.totalCents), 0) : undefined;
  };
  const income = sum(/income|revenue/i);
  const expense = sum(/expense|expenditure|cost/i);
  if (typeof budget.totalIncomeCents === "number" && typeof income === "number" && Math.abs(budget.totalIncomeCents - income) >= 100) {
    rows.push({ label: "Income", headerCents: budget.totalIncomeCents, linesCents: income });
  }
  if (typeof budget.totalExpenseCents === "number" && typeof expense === "number" && Math.abs(budget.totalExpenseCents - expense) >= 100) {
    rows.push({ label: "Expenses", headerCents: budget.totalExpenseCents, linesCents: expense });
  }
  return rows;
}

function isBudgetTotalLine(line: any) {
  const lineType = normalizeText(line?.lineType ?? line?.rowKind).toLowerCase();
  const label = normalizeText(line?.label ?? line?.rawLabel).toLowerCase();
  return lineType.includes("total") || /^total\b/.test(label);
}

function formatBudgetSection(value: any) {
  return titleize(normalizeText(value) || "note");
}

function formatBudgetLineType(value: any) {
  const label = titleize(normalizeText(value).replace(/[-_]+/g, " "));
  return label || "-";
}

function normalizeText(value: any) {
  return String(value ?? "").trim();
}

function titleize(value: string) {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function TableScroll({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>;
}

function ConfidenceBadge({ confidence }: { confidence: Confidence }) {
  const tone: BadgeTone = confidence === "High" ? "success" : confidence === "Medium" ? "info" : "warn";
  return <Badge tone={tone}>{confidence}</Badge>;
}

function StatusBadge({ status }: { status: Status }) {
  const tone: BadgeTone = status === "Verified" ? "success" : status === "NeedsReview" ? "warn" : "neutral";
  return <Badge tone={tone}>{status}</Badge>;
}

function SourceBadges({
  ids,
  sourceById,
}: {
  ids?: string[];
  sourceById: Map<any, any>;
}) {
  const sourceIds = Array.isArray(ids) ? ids : [];
  if (sourceIds.length === 0) return <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>No sources linked.</div>;
  return (
    <div className="tag-list source-chip-list" style={{ marginTop: 4 }}>
      {sourceIds.map((id) => {
        const source = sourceById.get(id);
        return <SourceRecordLink key={id} source={source} missingLabel="Missing source" />;
      })}
    </div>
  );
}

function SourceDocumentList({
  ids,
  sourceById,
  societyId,
}: {
  ids?: string[];
  sourceById: Map<any, any>;
  societyId: any;
}) {
  const sourceIds = Array.isArray(ids) ? ids : [];
  if (sourceIds.length === 0) return <div className="muted">No source documents linked.</div>;

  return (
    <div className="source-document-list">
      {sourceIds.map((id) => (
        <SourceDocumentRow key={id} source={sourceById.get(id)} societyId={societyId} />
      ))}
    </div>
  );
}

function SourceDocumentRow({ source, societyId }: { source: any; societyId: any }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("documents:write") && can("settings:write");
  const downloadUrl = useQuery(api.files.getUrl, source?.storageId ? { storageId: source.storageId } : "skip");
  const hasPaperlessSource = Boolean(source?._id && sourcePaperlessExternalId(source));
  // Pulling needs this workspace's Paperless connection; in browser mode, also this device's token.
  const paperless = usePaperless(societyId, { enabled: canWrite && hasPaperlessSource });
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const label = source ? sourceLabel(source) : "Missing source";
  const url = sourceUrl(source);
  // Pulling copies the Paperless file into Convex, which the no-native-storage
  // mode forbids — keep "Open Paperless" but hide the pull/refresh action.
  const nativeUploads = useWorkspaceStoragePolicy().nativeUploads;
  const canPull = !isLocalDataRuntime() && paperless.active && hasPaperlessSource && nativeUploads;
  const needsDeviceToken = paperless.browserMode && !paperless.hasDeviceToken;

  const pull = async () => {
    const externalId = sourcePaperlessExternalId(source);
    if (!canWrite || !canPull || !source?._id || !externalId || needsDeviceToken) return;
    setBusy(true);
    try {
      const result = await paperless.pullSource({
        documentId: source._id,
        externalId,
      });
      toast.success(`Pulled ${result.fileName} from Paperless-ngx`);
    } catch (error) {
      if (error instanceof SourceUnavailableError) toast.error(PAPERLESS_UNREACHABLE_TITLE, error.message);
      else toast.error(error instanceof Error && error.message ? error.message : "Could not pull the Paperless source document");
    } finally {
      setBusy(false);
    }
  };

  if (!source) {
    return (
      <div className="source-document">
        <FileText className="source-document__icon" size={14} />
        <div className="source-document__main">
          <div className="source-document__title">Missing source</div>
          <div className="source-document__meta"><Badge tone="warn">Unresolved</Badge></div>
        </div>
      </div>
    );
  }

  return (
    <div className="source-document">
      <FileText className="source-document__icon" size={14} />
      <div className="source-document__main">
        <div className="source-document__title">{source.title}</div>
        <div className="source-document__meta">
          <Badge tone={sourceTone(source)}>{label}</Badge>
          {source.storageId ? (
            <Badge tone="success">Local copy</Badge>
          ) : canPull ? (
            <Badge tone="warn">No local copy</Badge>
          ) : null}
          {source.fileName && <span className="mono muted" style={{ fontSize: "var(--fs-xs)" }}>{source.fileName}</span>}
        </div>
      </div>
      <div className="source-document__actions">
        {downloadUrl && (
          <a className="btn btn--ghost btn--sm" href={downloadUrl} target="_blank" rel="noreferrer">
            <Download size={12} /> Open file
          </a>
        )}
        {url && (
          <SourceLink className="btn btn--ghost btn--sm" href={url} offlineLabel="Paperless not reachable">
            <ExternalLink size={12} /> Open Paperless
          </SourceLink>
        )}
        {canPull && (
          <button
            className="btn btn--ghost btn--sm"
            disabled={!canWrite || busy || needsDeviceToken}
            title={needsDeviceToken ? "Add your Paperless token on this device first (Paperless-ngx page)" : undefined}
            onClick={pull}
          >
            {busy ? <RefreshCw size={12} /> : <Download size={12} />}
            {busy ? "Pulling" : source.storageId ? "Refresh file" : "Pull file"}
          </button>
        )}
      </div>
    </div>
  );
}

function SourceRecordLink({ source, missingLabel }: { source: any; missingLabel?: string }) {
  const label = source ? sourceLabel(source) : (missingLabel ?? "Source");
  const url = sourceUrl(source);
  const tone = sourceTone(source);
  const className = sourceChipClass(tone, Boolean(url));
  const title = source ? [source.title, source.externalId, source.category].filter(Boolean).join(" · ") : label;

  if (url) {
    const external = /^https?:\/\//i.test(url);
    return (
      <a
        className={className}
        href={url}
        target={external ? "_blank" : undefined}
        rel={external ? "noreferrer" : undefined}
        title={title}
      >
        {label}
        <ExternalLink size={10} />
      </a>
    );
  }

  return <span className={className} title={title}>{label}</span>;
}

function sourceSearchText(ids: string[] | undefined, sourceById: Map<any, any>) {
  if (!Array.isArray(ids)) return "";
  return ids
    .map((id) => {
      const source = sourceById.get(id);
      return source ? [sourceLabel(source), source.title, source.externalId, source.category].filter(Boolean).join(" ") : "";
    })
    .join(" ");
}

function sourceLabel(source: any) {
  const externalSystem = String(source?.externalSystem ?? "").trim();
  const externalId = String(source?.externalId ?? "").trim();
  const paperlessMatch = externalId.match(/^paperless:(\d+)$/i);
  if (paperlessMatch) return `Paperless #${paperlessMatch[1]}`;
  if (externalSystem.toLowerCase() === "paperless" && /^\d+$/.test(externalId)) return `Paperless #${externalId}`;
  if (externalId) return `${externalSystem || "source"} ${externalId}`;
  return String(source?.title ?? "Manual source");
}

function sourceUrl(source: any) {
  const url = String(source?.url ?? source?.paperlessDocumentUrl ?? "").trim();
  return url || undefined;
}

function sourcePaperlessExternalId(source: any) {
  const externalSystem = String(source?.externalSystem ?? "").toLowerCase();
  const externalId = String(source?.externalId ?? "").trim();
  if (/^paperless:\d+$/i.test(externalId)) return externalId;
  if (externalSystem === "paperless" && /^\d+$/.test(externalId)) return `paperless:${externalId}`;
  return undefined;
}

function sourceTone(source: any): BadgeTone {
  if (!source) return "warn";
  const externalSystem = String(source.externalSystem ?? "").toLowerCase();
  const externalId = String(source.externalId ?? "").toLowerCase();
  return externalSystem === "paperless" || externalId.startsWith("paperless:") ? "info" : "neutral";
}

function sourceChipClass(tone: BadgeTone, interactive: boolean) {
  const classes = ["badge", "source-chip"];
  if (tone !== "neutral") classes.push(`badge--${tone}`);
  if (interactive) classes.push("source-chip--link");
  return classes.join(" ");
}

function SourcePicker({
  sources,
  selectedIds,
  onChange,
}: {
  sources: any[];
  selectedIds: string[];
  onChange: (sourceIds: string[]) => void;
}) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  if (sources.length === 0) return <div className="muted">Add source records before linking them here.</div>;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {sources.map((source) => {
        const checked = selectedIds.includes(source._id);
        return (
          <label key={source._id} className="row" style={{ gap: 8, alignItems: "flex-start" }}>
            <input disabled={!canWrite}
              type="checkbox"
              checked={checked}
              onChange={(event) => {
                onChange(
                  event.target.checked
                    ? [...selectedIds, source._id]
                    : selectedIds.filter((id) => id !== source._id),
                );
              }}
            />
            <span>
              <strong>{source.title}</strong>
              <span className="muted"> · {source.externalId || "manual"} · {source.category}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function StatusFields({ form, setForm }: { form: any; setForm: (form: any) => void }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  return (
    <>
      <Field label="Confidence">
        <Select disabled={!canWrite} value={form.confidence} onChange={(value) => setForm({ ...form, confidence: value as Confidence })}
          options={CONFIDENCE_OPTIONS.map((option) => ({ value: option, label: option }))} />
      </Field>
      <Field label="Status">
        <Select disabled={!canWrite} value={form.status} onChange={(value) => setForm({ ...form, status: value as Status })}
          options={STATUS_OPTIONS.map((option) => ({ value: option, label: option }))} />
      </Field>
    </>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: string | number | undefined; onChange: (value: number | undefined) => void }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  return (
    <Field label={label}>
      <input disabled={!canWrite}
        className="input"
        type="number"
        value={value ?? ""}
        onChange={(e) => onChange(normalizeNumber(e.target.value))}
      />
    </Field>
  );
}

function MoneyField({ label, value, onChange }: { label: string; value: number | undefined; onChange: (value: number | undefined) => void }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  return (
    <Field label={label}>
      <input disabled={!canWrite}
        className="input"
        type="number"
        step="0.01"
        value={value == null ? "" : value / 100}
        onChange={(e) => {
          const number = normalizeNumber(e.target.value);
          onChange(number == null ? undefined : Math.round(number * 100));
        }}
      />
    </Field>
  );
}

function BudgetLinesEditor({ lines, onChange }: { lines: any[]; onChange: (lines: any[]) => void }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  const updateLine = (index: number, patch: any) => {
    if (!canWrite) return;
    onChange(lines.map((line, i) => i === index ? { ...line, ...patch } : line));
  };

  return (
    <div className="col" style={{ gap: 10 }}>
      {lines.map((line, index) => (
        <div
          key={index}
          className="budget-line-row"
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(90px, 110px) minmax(0, 1fr) minmax(96px, 120px) 34px",
            gap: 8,
            alignItems: "center",
          }}
        >
          <Select disabled={!canWrite} value={line.section ?? "note"} onChange={(value) => updateLine(index, { section: value })}
            options={LINE_SECTION_OPTIONS.map((option) => ({ value: option, label: option }))} />
          <input disabled={!canWrite} className="input" value={line.label ?? ""} onChange={(e) => updateLine(index, { label: e.target.value })} placeholder="Line label" />
          <input disabled={!canWrite}
            className="input"
            type="number"
            step="0.01"
            value={line.amountCents == null ? "" : line.amountCents / 100}
            onChange={(e) => {
              const number = normalizeNumber(e.target.value);
              updateLine(index, { amountCents: number == null ? undefined : Math.round(number * 100) });
            }}
            placeholder="Amount"
          />
          <button className="btn btn--ghost btn--sm btn--icon" aria-label="Remove line" onClick={() => onChange(lines.filter((_, i) => i !== index))} disabled={!canWrite}>
            <Trash2 size={12} />
          </button>
        </div>
      ))}
      <button
        className="btn-action"
        onClick={() => onChange([...lines, { section: "note", label: "", amountCents: undefined, notes: "" }])}
        type="button" disabled={!canWrite}
      >
        <Plus size={12} /> Add line
      </button>
    </div>
  );
}

function WorkflowRow({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
      <span style={{ marginTop: 2 }}>{icon}</span>
      <span>
        <strong>{title}</strong>
        <span className="muted"> · {body}</span>
      </span>
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  const { loaded, can } = usePermissions();
  const canWrite = loaded && can("society:write");
  return (
    <button className="btn btn--ghost btn--sm btn--icon" aria-label={label} title={label} onClick={onClick} disabled={!canWrite}>
      {children}
    </button>
  );
}

function EmptyCallout({ title, body, action }: { title: string; body: string; action: ReactNode }) {
  return (
    <div className="col" style={{ gap: 10, alignItems: "flex-start" }}>
      <strong>{title}</strong>
      <div className="muted">{body}</div>
      {action}
    </div>
  );
}
