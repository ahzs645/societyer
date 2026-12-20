import { useRecycleRecords } from "@/hooks/useRecycleRecords";
import { recordSaveShortcut } from "@/lib/dialogForm";
import { MotionTagField, withMotionTag } from "@/features/motions/MotionTagField";
import { useRegisterDraft } from "@/features/governance/useRegisterDraft";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import type { Id } from "../../convex/_generated/dataModel";
import { usePermissions } from "../hooks/usePermissions";
import { useConfirm } from "../components/Modal";
import { useSociety } from "../hooks/useSociety";
import { PageHeader, PageLoading, SeedPrompt } from "./_helpers";
import { BookOpen, Pencil, Sparkles, Trash2 } from "lucide-react";
import { useToast } from "../components/Toast";
import { Drawer, Field } from "../components/ui";
import { Select } from "../components/Select";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { Checkbox } from "../components/Controls";
import { Tooltip } from "../components/Tooltip";

type FormState = {
  title: string;
  body: string;
  tags: string[];
  tagDraft: string;
  editingId?: Id<"motionTemplates">;
  requiresSpecialResolution: boolean;
  notes: string;
};

const EMPTY_FORM: FormState = {
  title: "",
  body: "",
  tags: [],
  tagDraft: "",
  requiresSpecialResolution: false,
  notes: "",
};

// Back-compat: read a template's tags, falling back to its legacy single
// `category` for rows written before the tag system.
function templateTags(t: any): string[] {
  if (Array.isArray(t.tags) && t.tags.length) return t.tags.map((x: string) => String(x));
  return t.category ? [String(t.category)] : [];
}

export function MotionLibraryPage({ embedded = false }: { embedded?: boolean } = {}) {
  const society = useSociety();
  const toast = useToast();
  const confirm = useConfirm();
  const { loaded, can } = usePermissions();
  const canManage = loaded && can("motions:write");
  const editor = useRegisterDraft<FormState>("motion template");
  const { begin, setSelected: setForm, saving, setSaving, cancel } = editor;
  const form = editor.selected ?? EMPTY_FORM;
  const { editingId } = form;
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  // Editing changes begin's identity before the router can clear the intent.
  // Consume it once so typing never tries to open a second draft.
  const addIntentHandled = useRef(false);
  useEffect(() => {
    if (searchParams.get("intent") !== "add") {
      addIntentHandled.current = false;
      return;
    }
    if (!canManage || addIntentHandled.current) return;
    addIntentHandled.current = true;
    void begin(EMPTY_FORM);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("intent");
      return next;
    }, { replace: true });
  }, [canManage, searchParams, setSearchParams, begin]);

  const templates = useQuery(
    api.motionTemplates.list,
    society ? { societyId: society._id } : "skip",
  );
  const create = useMutation(api.motionTemplates.create);
  const update = useMutation(api.motionTemplates.update);
  const { moved } = useRecycleRecords();
  const remove = useMutation(api.motionTemplates.remove);
  const seed = useMutation(api.motionTemplates.seedDefaults);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    (templates ?? []).forEach((t: any) => templateTags(t).forEach((tag) => set.add(tag)));
    return Array.from(set).sort();
  }, [templates]);

  if (society === undefined) return <PageLoading />;
  if (society === null) return <SeedPrompt />;

  const save = async () => {
    if (!canManage || saving) return;
    if (!form.title.trim() || !form.body.trim()) {
      toast.info("Title and body are required.");
      return;
    }
    setSaving(true);
    const values = {
      title: form.title.trim(), body: form.body.trim(), tags: withMotionTag(form.tags, form.tagDraft),
      requiresSpecialResolution: form.requiresSpecialResolution, notes: form.notes,
    };
    try {
      if (editingId) {
        await update({ templateId: editingId, ...values });
        toast.success("Template updated");
      } else {
        await create({ societyId: society._id, ...values });
        toast.success("Template added");
      }
      editor.finish();
    } catch (error) {
      toast.error("Template could not be saved", error instanceof Error ? error.message : "Please try again.");
    } finally { setSaving(false); }
  };

  const edit = (t: any) => {
    void begin({
      editingId: t._id,
      tagDraft: "",
      title: t.title,
      body: t.body,
      tags: templateTags(t),
      requiresSpecialResolution: t.requiresSpecialResolution ?? false,
      notes: t.notes ?? "",
    });
  };

  const filtered = (templates ?? []).filter((t: any) => {
    const tags = templateTags(t);
    const matchesTag = filter === "all" || tags.includes(filter);
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      [t.title, t.body, ...tags, t.notes ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q);
    return matchesTag && matchesQuery;
  });

  return (
    <div className={embedded ? "motion-library" : "page motion-library"}>
      {!embedded && (
        <PageHeader
          title="Motion library"
          icon={<BookOpen size={16} />}
          iconColor="purple"
          description="Reusable motion templates for agenda building."
          actions={
            (templates?.length ?? 0) === 0 && (
              <button
                className="btn-action"
                disabled={!canManage}
                onClick={async () => {
                  const res = await seed({ societyId: society._id });
                  toast.success(`Added ${res.inserted} starter motions`);
                }}
              >
                <Sparkles size={12} /> Seed starter motions
              </button>
            )
          }
        />
      )}

      <Drawer
        open={!!editor.selected}
        onClose={cancel}
        title={editingId ? "Edit template" : "New template"}
        footer={
          <>
            <button type="button" className="btn" onClick={cancel} disabled={saving}>Cancel</button>
            <button type="button" className="btn btn--accent" onClick={save} {...recordSaveShortcut}
              disabled={!canManage || saving || !form.title.trim() || !form.body.trim()}>
              {saving ? "Saving…" : editingId ? "Save changes" : "Add template"}
            </button>
          </>
        }
      >
        <fieldset className="motion-form" disabled={!canManage || saving}>
          <Field label="Title" required>
            <input
              className="input"
              placeholder="Approve minutes of previous meeting"
              value={form.title}
              onChange={(e) =>
                setForm({ ...form, title: e.target.value })
              }
            />
          </Field>
          <Field label="Motion text" required>
            <MarkdownEditor
              placeholder="BE IT RESOLVED THAT..."
              rows={5}
              readOnly={!canManage || saving}
              value={form.body}
              onChange={(markdown) =>
                setForm({ ...form, body: markdown })
              }
            />
          </Field>
          <MotionTagField kind="tag" value={form} onChange={changes => setForm({ ...form, ...changes })} suggestions={allTags} />
          <div className="motion-library__checkbox">
            <Checkbox
              checked={form.requiresSpecialResolution}
              onChange={(checked) =>
                setForm({ ...form, requiresSpecialResolution: checked })
              }
              label="Special resolution"
            />
          </div>
          <Field label="Notes">
            <input
              className="input"
              placeholder="Filing deadline, threshold, or source note"
              value={form.notes}
              onChange={(e) =>
                setForm({ ...form, notes: e.target.value })
              }
            />
          </Field>
        </fieldset>
      </Drawer>

      <div className="motion-library__layout" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
        <div className="card motion-library__templates">
          <div className="card__head motion-library__templates-head">
            <div>
              <h2 className="card__title">Reusable templates</h2>
              {(templates ?? []).length > 0 && (
                <div className="card__subtitle">
                  {filtered.length} of {(templates ?? []).length} shown
                </div>
              )}
            </div>
          </div>
          <div className="card__body motion-library__templates-body">
            {(templates ?? []).length > 0 && <div className="motion-library__toolbar">
              <input
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search templates"
              />
              <Select
                value={filter}
                onChange={(value) => setFilter(value)}
                options={[
                  { value: "all", label: "All tags" },
                  ...allTags.map((c) => ({ value: c, label: c })),
                ]}
              />
            </div>}

            {(templates ?? []).length === 0 ? (
              <div className="motion-library__empty">
                <BookOpen size={18} aria-hidden="true" />
                <strong>No reusable templates yet.</strong>
                <button
                  className="btn"
                  disabled={!canManage}
                  onClick={async () => {
                    const res = await seed({ societyId: society._id });
                    toast.success(`Added ${res.inserted} starter motions`);
                  }}
                >
                  <Sparkles size={14} /> Seed starter motions
                </button>
              </div>
            ) : filtered.length === 0 ? (
              <div className="motion-library__empty">
                <strong>No templates match these filters.</strong>
              </div>
            ) : (
              <div className="motion-library__list">
                {filtered.map((t: any) => (
                  <article key={t._id} className="motion-library__template">
                    <div className="motion-library__template-main">
                      <div className="motion-library__template-head">
                        <strong>{t.title}</strong>
                        <div className="motion-library__meta">
                          {templateTags(t).map((tag: string) => (
                            <span key={tag} className="pill pill--sm">
                              {tag}
                            </span>
                          ))}
                          {t.requiresSpecialResolution && (
                            <span className="pill pill--sm pill--warn">
                              Special
                            </span>
                          )}
                          {t.usageCount > 0 && (
                            <span className="pill pill--sm">
                              Used {t.usageCount}x
                            </span>
                          )}
                        </div>
                      </div>
                      <p>{t.body}</p>
                      {t.notes && (
                        <div className="motion-library__notes">
                          Notes: {t.notes}
                        </div>
                      )}
                    </div>
                    <div className="motion-library__template-actions">
                      <Tooltip content="Edit template">
                        <button
                          className="btn-action btn-action--icon"
                          onClick={() => edit(t)}
                          disabled={!canManage}
                          aria-label={`Edit ${t.title}`}
                        >
                          <Pencil size={12} />
                        </button>
                      </Tooltip>
                      <Tooltip content="Move to Recycle Bin">
                        <button
                          className="btn-action btn-action--icon"
                          onClick={async () => {
                            const ok = await confirm({ title: "Move motion template to Recycle Bin?", message: `You can restore “${t.title}” to the reusable library later.`, confirmLabel: "Move to Recycle Bin", tone: "danger" });
                            if (!ok) return;
                            try { await moved(await remove({ templateId: t._id })); }
                            catch (error) { toast.error("Template could not be moved", error instanceof Error ? error.message : "Please try again."); }
                          }}
                          disabled={!canManage}
                          aria-label={`Move ${t.title} to Recycle Bin`}
                        >
                          <Trash2 size={12} />
                        </button>
                      </Tooltip>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
