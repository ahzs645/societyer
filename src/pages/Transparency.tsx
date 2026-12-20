import { useSearchParams } from "react-router-dom";
import { useEffect } from "react";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { useInterfaceMode } from "../hooks/useInterfaceMode";
import { usePermissions } from "../hooks/usePermissions";
import { isLocalDataRuntime } from "../lib/staticRuntime";
import { appRouteHref, appRouteAbsoluteHref } from "../lib/appRouteHref";
import { PUBLICATION_CATEGORY_LABELS } from "../lib/publicationCategories";
import { publicationUrl } from "../lib/publicationUrl";
import { useCurrentUserId } from "../hooks/useCurrentUser";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { Badge, Drawer, Field } from "../components/ui";
import { Globe, Plus, Save, Trash2, Copy, ExternalLink } from "lucide-react";
import { InfoPopover } from "../components/InfoPopover";
import { useToast } from "../components/Toast";
import { useConfirm } from "../components/Modal";
import { RecordTableMetadataEmpty } from "../components/RecordTableMetadataEmpty";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { MoreActionsMenu } from "../components/MoreActionsMenu";
import { DatePicker } from "../components/DatePicker";
import { Select } from "../components/Select";
import { organizationVocabulary } from "../lib/organizationVocabulary";
import {
  RecordTable,
  RecordTableScope,
  RecordTableViewToolbar,
  RecordTableFilterChips,
  RecordTableFilterPopover,
  useObjectRecordTableData,
} from "@/platform/record-engine";
import type { Id } from "../../convex/_generated/dataModel";
import { todayDateOnly } from "../../shared/dateOnly";
import { legalCopyForOrganization } from "../lib/legalCopy";

type PublicationPreset = { category: string; title: string; summary: string; entityKind?: "society" | "other" };

const PUBLICATION_PRESETS: PublicationPreset[] = [
  { category: "AnnualReport", title: "Annual report", summary: "Publish the filed annual report package or registry confirmation." },
  { category: "FinancialSummary", title: "Financial summary", summary: "Publish approved financial statements, reviewer notes, or a plain-language annual summary." },
  { category: "Policy", title: "Public policy", summary: "Publish privacy, conflict, records inspection, code of conduct, or grant policies." },
  { category: "Notice", title: "AGM notice", summary: "Publish an AGM notice, member inspection instructions, or other public notice.", entityKind: "society" },
  { category: "Notice", title: "Annual meeting notice", summary: "Publish an annual meeting notice, records inspection instructions, or other public notice.", entityKind: "other" },
  { category: "Grant", title: "Grant disclosure", summary: "Publish grant recipients, funding priorities, eligibility rules, or application instructions." },
];

/**
 * Public transparency page. The top card keeps the existing public-
 * settings summary + edit flow; the publications list is now a
 * metadata-driven record table. Inline edits route to
 * `upsertPublication` which already handles the publish-guardrails
 * (status=Published requires reviewStatus=Approved).
 */
export function TransparencyPage() {
  const simple = useInterfaceMode() === "simple";
  const society = useSociety();
  const { can } = usePermissions();
  const canPublish = can("settings:write");
  const canEditSettings = can("society:write");
  const actingUserId = useCurrentUserId() ?? undefined;
  const documents = useQuery(
    api.documents.list,
    society ? { societyId: society._id } : "skip",
  );
  const publications = useQuery(
    api.transparency.listPublications,
    society ? { societyId: society._id } : "skip",
  );
  const upsertSociety = useMutation(api.society.upsert);
  const upsertPublication = useMutation(api.transparency.upsertPublication);
  const removePublication = useMutation(api.transparency.removePublication);
  const toast = useToast();
  const confirm = useConfirm();
  const publicHref = useMemo(
    () => appRouteHref(society?.publicSlug ? `/public/${society.publicSlug}` : "/public"),
    [society?.publicSlug],
  );
  const [settingsDraft, setSettingsDraft] = useState<any | null>(null);
  const [publicationDraft, setPublicationDraft] = useState<any | null>(null);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const id = params.get("review");
    if (!id || !canPublish || !publications) return;
    const post = publications.find(row => row._id === id && row.minutesCopy);
    if (post) setPublicationDraft({ ...post, id });
    setParams(previous => { const next = new URLSearchParams(previous); next.delete("review"); return next; }, { replace: true });
  }, [params, setParams, publications, canPublish]);
  const [currentViewId, setCurrentViewId] = useState<Id<"views"> | undefined>(undefined);
  const [filterOpen, setFilterOpen] = useState(false);

  const tableData = useObjectRecordTableData({
    societyId: society?._id,
    nameSingular: "publication",
    viewId: currentViewId,
  });

  const absolutePublicHref = useMemo(() => {
    if (typeof window === "undefined") return publicHref;
    return appRouteAbsoluteHref(society?.publicSlug ? `/public/${society.publicSlug}` : "/public");
  }, [publicHref, society?.publicSlug]);
  const publishedCount = (publications ?? []).filter((row: any) => row.status === "Published").length;
  const draftCount = (publications ?? []).filter((row: any) => row.status === "Draft").length;

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const records = (publications ?? []) as any[];
  const showMetadataWarning = !tableData.loading && !tableData.objectMetadata;
  // AGM, member and bylaw wording is society vocabulary.
  const entity = organizationVocabulary(society);
  const publicationPresets = PUBLICATION_PRESETS.filter((preset) => !preset.entityKind || preset.entityKind === (entity.isSociety ? "society" : "other"));
  const governingDocsLabel = entity.isSociety ? "Bylaws" : entity.governingDocumentsTitle;
  const publicPageLive = Boolean(society.publicTransparencyEnabled && society.publicSlug);
  const publicPath = society.publicSlug ? `/public/${society.publicSlug}` : null;
  const copyPublicLink = async () => {
    try {
      await navigator.clipboard.writeText(absolutePublicHref);
      toast.success("Public link copied");
    } catch {
      toast.error("Could not copy the link in this browser");
    }
  };
  const visibility: Array<{ on: boolean; onLabel: string; offLabel: string }> = [
    { on: Boolean(society.publicShowBoard), onLabel: "Board visible", offLabel: "Board hidden" },
    { on: Boolean(society.publicShowBylaws), onLabel: `${governingDocsLabel} visible`, offLabel: `${governingDocsLabel} hidden` },
    { on: Boolean(society.publicShowFinancials), onLabel: "Financials visible", offLabel: "Financials hidden" },
    { on: Boolean(society.publicVolunteerIntakeEnabled), onLabel: "Volunteer intake on", offLabel: "Volunteer intake off" },
    { on: Boolean(society.publicGrantIntakeEnabled), onLabel: "Grant intake on", offLabel: "Grant intake off" },
  ];

  return (
    <div className="page">
      <PageHeader
        title="Public transparency"
        icon={<Globe size={16} />}
        iconColor="blue"
        description={`What the public can see about your ${entity.organizationNoun}.`}
        info={
          <p>
            Publish board info, {entity.isSociety ? "bylaws" : entity.governingDocuments}, annual reports, {entity.annualMeeting} materials, and contact details without exposing the
            private workspace. Only reviewed records you publish appear on the public page.
          </p>
        }
        actions={
          <>
            <MoreActionsMenu
              items={[
                {
                  id: "edit-settings",
                  label: "Edit settings",
                  disabled: !canEditSettings,
                  icon: <Save size={14} />,
                  onSelect: () => setSettingsDraft({
                    id: society._id,
                    name: society.name,
                    incorporationNumber: society.incorporationNumber,
                    incorporationDate: society.incorporationDate,
                    fiscalYearEnd: society.fiscalYearEnd,
                    isCharity: society.isCharity,
                    isMemberFunded: society.isMemberFunded,
                    registeredOfficeAddress: society.registeredOfficeAddress,
                    mailingAddress: society.mailingAddress,
                    purposes: society.purposes,
                    privacyOfficerName: society.privacyOfficerName,
                    privacyOfficerEmail: society.privacyOfficerEmail,
                    boardCadence: society.boardCadence,
                    boardCadenceDayOfWeek: society.boardCadenceDayOfWeek,
                    boardCadenceTime: society.boardCadenceTime,
                    boardCadenceNotes: society.boardCadenceNotes,
                    publicSlug: society.publicSlug ?? society.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
                    publicSummary: society.publicSummary ?? society.purposes ?? "",
                    publicContactEmail: society.publicContactEmail ?? society.privacyOfficerEmail ?? "",
                    publicIntakePrivacyNotice: society.publicIntakePrivacyNotice ?? "",
                    publicTransparencyEnabled: society.publicTransparencyEnabled ?? true,
                    publicShowBoard: society.publicShowBoard ?? true,
                    publicShowBylaws: society.publicShowBylaws ?? true,
                    publicShowFinancials: society.publicShowFinancials ?? true,
                    publicVolunteerIntakeEnabled: society.publicVolunteerIntakeEnabled ?? false,
                    publicGrantIntakeEnabled: society.publicGrantIntakeEnabled ?? false,
                    demoMode: society.demoMode,
                  }),
                },
              ]}
            />
            <button
              className="btn-action btn-action--primary"
              disabled={!canPublish}
              onClick={() =>
                setPublicationDraft({
                  societyId: society._id,
                  title: "",
                  summary: "",
                  category: "AnnualReport",
                  documentId: "",
                  url: "",
                  status: "Draft",
                  reviewStatus: "Draft",
                  publishedAtISO: "",
                })
              }
            >
              <Plus size={12} /> New draft
            </button>
          </>
        }
      />

      <div className="card transparency-public-card">
        <div className="card__head">
          <h2 className="card__title">Public page</h2>
          <InfoPopover label="About the public page settings">
            <p>
              These are visibility settings, not published content. A category marked visible shows nothing until a
              reviewed record in that category is published below.
              {isLocalDataRuntime() ? " This workspace is local, so the link is a preview on this device only." : ""}
            </p>
          </InfoPopover>
          <span className="transparency-public-card__status">
            <Badge tone={society.publicTransparencyEnabled ? "success" : "warn"}>
              {society.publicTransparencyEnabled ? (isLocalDataRuntime() ? "Local preview only" : "Enabled") : "Draft only"}
            </Badge>
          </span>
        </div>
        <div className="card__body">
          <div className="transparency-public-card__link">
            {publicPath ? (
              <>
                <code className="transparency-public-card__path" title={absolutePublicHref}>{publicPath}</code>
                <button type="button" className="btn btn--ghost btn--sm" onClick={copyPublicLink}>
                  <Copy size={12} /> Copy link
                </button>
                {publicPageLive && (
                  <a className="btn btn--ghost btn--sm" href={publicHref} target="_blank" rel="noreferrer">
                    <ExternalLink size={12} /> {isLocalDataRuntime() ? "Preview" : "Open"}
                  </a>
                )}
              </>
            ) : (
              <span className="muted">No public address yet — set one in Edit settings.</span>
            )}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap", margin: "12px 0" }}>
            {visibility.map((item) => (
              <Badge key={item.onLabel} tone={item.on ? "success" : "warn"}>{item.on ? item.onLabel : item.offLabel}</Badge>
            ))}
          </div>
          <div className="muted" style={{ whiteSpace: "pre-wrap" }}>
            {society.publicSummary ?? "No public summary yet."}
          </div>
          <div className="transparency-public-card__meta">
            <span>{society.publicContactEmail ?? <span className="muted">No public contact email</span>}</span>
            <span className="muted">·</span>
            <span className={publishedCount === 0 ? "transparency-public-card__needed" : undefined}>
              {publishedCount === 0 ? "Nothing published yet" : `${publishedCount} published`}
            </span>
            <span className="muted">·</span>
            <span>{draftCount} {draftCount === 1 ? "draft" : "drafts"}</span>
          </div>
        </div>
      </div>

      <section className="transparency-presets" aria-labelledby="transparency-presets-heading">
        <div className="transparency-presets__head">
          <h2 className="card__title" id="transparency-presets-heading">Start a draft from a preset</h2>
          <InfoPopover label="About disclosure presets">
            <p>Page settings control the board roster. Documents require review before publication.</p>
            {simple && publicationPresets.map((preset) => (
              <p key={preset.category}><strong>{preset.title}</strong> · {preset.summary}</p>
            ))}
          </InfoPopover>
        </div>
        <div className={simple ? "transparency-presets__actions" : "transparency-builder__presets"}>
          {publicationPresets.map((preset) => (
            <button
              type="button"
              className={simple ? "transparency-builder__preset btn-action" : "transparency-builder__preset"}
              disabled={!canPublish}
              key={preset.category}
              onClick={() =>
                setPublicationDraft({
                  societyId: society._id,
                  title: preset.title,
                  summary: preset.summary,
                  category: preset.category,
                  documentId: "",
                  url: "",
                  status: "Draft",
                  reviewStatus: "Draft",
                  publishedAtISO: "",
                })
              }
            >
              {simple ? preset.title : <><strong>{preset.title}</strong><span>{preset.summary}</span></>}
            </button>
          ))}
        </div>
      </section>

      {showMetadataWarning ? (
        <RecordTableMetadataEmpty societyId={society?._id} objectLabel="publication" />
      ) : tableData.objectMetadata ? (
        <RecordTableScope
          tableId="publications"
          objectMetadata={tableData.objectMetadata}
          hydratedView={tableData.hydratedView}
          records={records}
          onUpdate={canPublish ? async ({ recordId, fieldName, value }) => {
            if (!canPublish) return;
            // Route everything back through upsertPublication so the
            // publish-guardrails stay intact. We copy the existing row
            // from the local `publications` list and override just the
            // edited field, since upsertPublication wants the full set
            // of values.
            const existing = (publications ?? []).find(
              (row: any) => row._id === recordId,
            ) as any;
            if (!existing) return;
            if (existing.minutesCopy) {
              setPublicationDraft({ ...existing, id: recordId });
              throw new Error("Review the entire minutes copy before changing publication status.");
            }
            const merged = {
              ...existing,
              [fieldName]: value,
            };
            if (merged.url && !publicationUrl(merged.url)) throw new Error("Use a valid HTTP or HTTPS public link.");
            if (merged.status === "Published") {
              merged.reviewStatus = "Approved";
              merged.approvedByUserId = merged.approvedByUserId ?? actingUserId;
              merged.approvedAtISO = merged.approvedAtISO ?? new Date().toISOString();
              merged.publishedAtISO = merged.publishedAtISO || todayDateOnly();
            }
            await upsertPublication({
              id: recordId as Id<"publications">,
              societyId: society._id,
              title: merged.title,
              summary: merged.summary || undefined,
              category: merged.category,
              documentId: merged.documentId || undefined,
              url: merged.url || undefined,
              publishedAtISO: merged.publishedAtISO || undefined,
              status: merged.status,
              reviewStatus: merged.reviewStatus,
              approvedByUserId: merged.approvedByUserId,
              approvedAtISO: merged.approvedAtISO,
              featured: merged.featured,
            });
          } : undefined}
        >
          <RecordTableViewToolbar
            societyId={society._id}
            objectMetadataId={tableData.objectMetadata._id as Id<"objectMetadata">}
            icon={<Globe size={14} />}
            label="Published items"
            views={tableData.views}
            currentViewId={currentViewId ?? tableData.views[0]?._id ?? null}
            onChangeView={(viewId) => setCurrentViewId(viewId as Id<"views">)}
            onOpenFilter={() => setFilterOpen((x) => !x)}
          />
          <RecordTableFilterPopover open={filterOpen} onClose={() => setFilterOpen(false)} />
          <RecordTableFilterChips />
          <RecordTable
            loading={tableData.loading || publications === undefined}
            renderRowActions={(row) => (
              <>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={!canPublish}
                  onClick={() =>
                    setPublicationDraft({
                      ...row,
                      id: row._id,
                      documentId: row.documentId ?? "",
                      url: row.url ?? "",
                      summary: row.summary ?? "",
                    })
                  }
                >
                  Edit
                </button>
                <button
                  className="btn btn--ghost btn--sm btn--icon"
                  aria-label={`Delete publication ${row.title}`}
                  disabled={!canPublish}
                  onClick={async () => {
                    if (!canPublish) return;
                    const ok = await confirm({
                      title: "Remove publication",
                      message: `"${row.title || "Untitled publication"}" will be removed from the internal publication list and the public page if it is live.`,
                      confirmLabel: "Remove",
                      tone: "danger",
                    });
                    if (!ok) return;
                    try { await removePublication({ id: row._id }); toast.success("Publication removed"); }
                    catch (error) { toast.error(error instanceof Error ? error.message : "Could not remove publication"); }
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </>
            )}
          />
        </RecordTableScope>
      ) : (
        <div className="record-table__loading">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="record-table__loading-row" />
          ))}
        </div>
      )}

      <Drawer
        open={!!settingsDraft}
        onClose={() => setSettingsDraft(null)}
        title="Public transparency settings"
        footer={
          <>
            <button className="btn" onClick={() => setSettingsDraft(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              disabled={!canEditSettings}
              onClick={async () => {
                if (!canEditSettings) return;
                try { await upsertSociety({
                  ...settingsDraft,
                  publicSlug: normalizePublicSlug(settingsDraft.publicSlug) || undefined,
                  publicSummary: settingsDraft.publicSummary || undefined,
                  publicContactEmail: settingsDraft.publicContactEmail || undefined,
                  publicIntakePrivacyNotice: settingsDraft.publicIntakePrivacyNotice?.trim() || undefined,
                });
                toast.success("Public settings saved");
                setSettingsDraft(null);
                } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save public settings"); }
              }}
            >
              Save
            </button>
          </>
        }
      >
        {settingsDraft && (
          <div>
            <Field label="Public slug"><input className="input" value={settingsDraft.publicSlug ?? ""} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicSlug: e.target.value })} /></Field>
            <Field label="Public summary"><MarkdownEditor rows={6} value={settingsDraft.publicSummary ?? ""} onChange={(markdown) => setSettingsDraft({ ...settingsDraft, publicSummary: markdown })} /></Field>
            <Field label="Public contact email"><input className="input" value={settingsDraft.publicContactEmail ?? ""} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicContactEmail: e.target.value })} /></Field>
            <Field label="Privacy notice on public forms" hint="Shown on the volunteer and funding forms. Leave blank to use the default notice.">
              <textarea className="textarea" rows={4} value={settingsDraft.publicIntakePrivacyNotice ?? ""} placeholder={legalCopyForOrganization(society).intakeNotice.body} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicIntakePrivacyNotice: e.target.value })} />
            </Field>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicTransparencyEnabled} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicTransparencyEnabled: e.target.checked })} /> Enable public page</label>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicShowBoard} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicShowBoard: e.target.checked })} /> Show board roster</label>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicShowBylaws} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicShowBylaws: e.target.checked })} /> Show {entity.isSociety ? "bylaws" : entity.governingDocuments} and governance records</label>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicShowFinancials} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicShowFinancials: e.target.checked })} /> Show financial publications</label>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicVolunteerIntakeEnabled} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicVolunteerIntakeEnabled: e.target.checked })} /> Allow public volunteer applications</label>
            <label className="checkbox"><input type="checkbox" checked={settingsDraft.publicGrantIntakeEnabled} onChange={(e) => setSettingsDraft({ ...settingsDraft, publicGrantIntakeEnabled: e.target.checked })} /> Allow public grant applications</label>
          </div>
        )}
      </Drawer>

      <Drawer
        open={!!publicationDraft}
        onClose={() => setPublicationDraft(null)}
        title={publicationDraft?.id ? "Edit publication" : "Publish item"}
        footer={
          <>
            <button className="btn" onClick={() => setPublicationDraft(null)}>Cancel</button>
            <button
              className="btn btn--accent"
              disabled={!canPublish}
              onClick={async () => {
                if (!canPublish) return;
                if (!publicationDraft.title?.trim()) {
                  toast.error("Add a title for this publication");
                  return;
                }
                const documentExists = !publicationDraft.documentId || (documents ?? []).some((document) => document._id === publicationDraft.documentId);
                if (!documentExists) {
                  toast.error("The linked document no longer exists", "Choose another document or add a public URL.");
                  setPublicationDraft({ ...publicationDraft, documentId: "" });
                  return;
                }
                if (publicationDraft.url && !publicationUrl(publicationDraft.url)) {
                  toast.error("Use a valid HTTP or HTTPS public link.");
                  return;
                }
                if (publicationDraft.status === "Published") {
                  if (!publicationDraft.title?.trim()) {
                    toast.error("Add a title before publishing");
                    return;
                  }
                  if (!publicationDraft.minutesCopy && !publicationDraft.documentId && !publicationDraft.url) {
                    toast.error("Attach a document or public URL before publishing");
                    return;
                  }
                  const ok = await confirm({
                    title: "Publish this item?",
                    message: `This will make "${publicationDraft.title}" visible on the public transparency page. Review the title, category, date, and attached evidence before continuing.`,
                    confirmLabel: "Publish",
                  });
                  if (!ok) return;
                }
                // Send only the publication's own fields. Spreading the stored
                // row also sent system fields such as entityId, which the
                // workspace policy resolves as a record reference and rejected
                // with "Record not found." (G-09).
                try { await upsertPublication({
                  id: publicationDraft.id || undefined,
                  title: publicationDraft.title.trim(),
                  category: publicationDraft.category,
                  status: publicationDraft.status,
                  featured: publicationDraft.featured,
                  societyId: society._id,
                  summary: publicationDraft.summary || undefined,
                  documentId: publicationDraft.documentId || undefined,
                  url: publicationDraft.url || undefined,
                  publishedAtISO:
                    publicationDraft.status === "Published"
                      ? publicationDraft.publishedAtISO || todayDateOnly()
                      : publicationDraft.publishedAtISO || undefined,
                  reviewStatus:
                    publicationDraft.status === "Published"
                      ? "Approved"
                      : publicationDraft.reviewStatus || "Draft",
                  approvedByUserId: publicationDraft.status === "Published" ? actingUserId : undefined,
                  approvedAtISO: publicationDraft.status === "Published" ? new Date().toISOString() : undefined,
                });
                toast.success(publicationDraft.status === "Published" ? "Published to the public page" : "Publication saved");
                setPublicationDraft(null);
                } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save publication"); }
              }}
            >
              Save
            </button>
          </>
        }
      >
        {publicationDraft && (
          <div>
            <Field label="Title"><input className="input" value={publicationDraft.title} onChange={(e) => setPublicationDraft({ ...publicationDraft, title: e.target.value })} /></Field>
            {publicationDraft.minutesCopy ? <>
              <p><strong>Public minutes · Revision {publicationDraft.minutesCopy.revision}</strong> · {publicationDraft.minutesCopy.layout}</p>
              <p>Review the full text below. Preparing a new copy from the meeting keeps this version intact.</p>
              <div tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "40vh", overflow: "auto", lineHeight: 1.6 }}>{publicationDraft.minutesCopy.text}</div>
            </> : <>
            <Field label="Category">
              <Select
                value={publicationDraft.category}
                onChange={(value) => setPublicationDraft({ ...publicationDraft, category: value })}
                options={Object.entries(PUBLICATION_CATEGORY_LABELS).map(([value, label]) => ({ value, label }))}
              />
            </Field>
            <Field label="Document">
              <Select
                value={publicationDraft.documentId ?? ""}
                onChange={(value) => setPublicationDraft({ ...publicationDraft, documentId: value })}
                options={[
                  { value: "", label: "None" },
                  ...(documents ?? []).map((document) => ({ value: document._id, label: document.title })),
                ]}
              />
            </Field>
            <Field label="External URL"><input className="input" value={publicationDraft.url ?? ""} onChange={(e) => setPublicationDraft({ ...publicationDraft, url: e.target.value })} /></Field>
            </>}
            <Field label="Published on"><DatePicker value={publicationDraft.publishedAtISO ?? ""} onChange={(value) => setPublicationDraft({ ...publicationDraft, publishedAtISO: value })} /></Field>
            <Field label="Status">
              <Select
                value={publicationDraft.status}
                onChange={(value) => setPublicationDraft({ ...publicationDraft, status: value })}
                options={[
                  { value: "Draft", label: "Draft" },
                  { value: "Published", label: "Published" },
                  { value: "Archived", label: "Archived" },
                ]}
              />
            </Field>
            <Field label="Summary"><MarkdownEditor rows={5} value={publicationDraft.summary ?? ""} onChange={(markdown) => setPublicationDraft({ ...publicationDraft, summary: markdown })} /></Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}


function normalizePublicSlug(value?: string) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
