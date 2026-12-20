import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { formatShortcut } from "../../../../lib/shortcutsRegistry";
import { useNavigate } from "react-router-dom";
import {
  CalendarClock,
  Clock3,
  ExternalLink,
  Home,
  Pencil,
  StickyNote,
} from "lucide-react";
import { ErrorBoundary } from "../../../../components/ErrorBoundary";
import { EntityChip } from "../../../../components/HoverCard/EntityChip";
import { EntityPreviewBody } from "../../../../components/HoverCard/EntityPreview";
import { PanelStackContext } from "../../../../components/HoverCard/panelStackContext";
import { useEntityPreview } from "../../../../components/HoverCard/useEntityPreview";
import {
  ENTITY_KIND_LABEL,
  entityHref,
  entityKey,
  entityKindForObject,
  fieldEntityRef,
  linkedEntitiesForRecord,
} from "../../../../components/HoverCard/entityRefs";
import { useIsMobile } from "../../../../lib/useIsMobile";
import { FieldDisplay } from "../../record-field/components/FieldDisplay";
import { FieldInput, isFieldEditable } from "../../record-field/components/FieldInput";
import { resolveFieldIcon } from "../../record-field/fieldIcons";
import type { FieldMetadata, ObjectMetadata } from "../../types";
import type { RecordTableContextValue } from "../contexts/RecordTableContext";
import { useRecordTableState } from "../state/recordTableStore";
import { recordPersonName, recordTitleText } from "../utils/recordTitle";
import { RecordTableFloatingCellEditor } from "./RecordTableCell";
import {
  RecordPanelActionBar,
  RecordPanelDock,
  RecordPanelOptionsMenu,
  RecordPanelShell,
  RecordPanelStackBar,
  useStackArrowKeys,
  type RecordPanelStack,
  type StackCardSummary,
} from "./RecordTableSidePanelStack";
import { Tooltip } from "../../../../components/Tooltip";
import { Tabs } from "../../../../components/primitives";
import { useInterfaceMode } from "../../../../hooks/useInterfaceMode";
import { RecordPanelSteps } from "../../record-panel/RecordPanelSteps";
import { useRecordTableUpdate } from "../hooks/useRecordTableUpdate";

type PanelTab = "home" | "timeline" | "notes";

/**
 * The record preview panel. Related records opened from it (linked records,
 * relation and person chips) stack on top as cards; the panel can be
 * minimised to a dock chip or expanded to full screen.
 */
export function RecordTableSidePanel({
  record,
  objectMetadata,
  onClose,
  onOpenRecord,
  onUpdate,
  details,
  stack,
}: {
  record: any;
  objectMetadata: ObjectMetadata;
  /** Closes the whole panel (every stacked card). */
  onClose: () => void;
  /** Omitted when the record has no fuller surface to open. */
  onOpenRecord?: () => void;
  onUpdate?: RecordTableContextValue["onUpdate"];
  details?: ReactNode;
  /** Card stack state; RecordTableScope owns it so the URL can follow it. */
  stack: RecordPanelStack;
}) {
  const { t } = useTranslation();
  const mode = useInterfaceMode();
  const [tab, setActiveTab] = useState<PanelTab>("home");
  const hasNotes = Boolean(String(record?.notes ?? "").trim());
  const hasTimeline = Boolean(record?.scheduledAt || record?.createdAt || record?._creationTime);
  const activeTab = (tab === "notes" && !hasNotes) || (tab === "timeline" && !hasTimeline) ? "home" : tab;
  const navigate = useNavigate();
  const columns = useRecordTableState((state) => state.columns);
  const labelIdentifierFieldName = objectMetadata.labelIdentifierFieldName ?? "name";
  const visibleFields = useMemo(
    () =>
      columns
        .filter((column) => column.isVisible)
        .filter((column) => column.field.name !== labelIdentifierFieldName),
    [columns, labelIdentifierFieldName],
  );
  // People records keep their name in first/last name fields; without them
  // the panel and its minimised dock read only "Member" (or just "Ada").
  const personName = recordPersonName(record);
  const title = String(
    recordTitleText(record, labelIdentifierFieldName) ??
      record?.[labelIdentifierFieldName] ??
      record?.name ??
      record?.title ??
      record?.displayName ??
      record?.fullName ??
      personName ??
      objectMetadata.labelSingular,
  );
  const initial = title.trim().charAt(0).toUpperCase() || objectMetadata.labelSingular.charAt(0);
  const recordId = String(record?._id ?? "");
  const selfKind = entityKindForObject(objectMetadata.nameSingular);
  const visibleFieldNames = useMemo(
    () => new Set(visibleFields.map((column) => column.field.name)),
    [visibleFields],
  );
  const linkedRecords = useMemo(
    () => linkedEntitiesForRecord(record, { selfKind, skipFields: visibleFieldNames }),
    [record, selfKind, visibleFieldNames],
  );

  const activeEntity = stack.activeEntity;
  const entityPreview = useEntityPreview(activeEntity);
  const entityData = entityPreview.data;
  const entityTitle = activeEntity
    ? entityData?.title ?? activeEntity.name ?? ENTITY_KIND_LABEL[activeEntity.kind]
    : null;
  const entityPage = activeEntity ? entityData?.href ?? entityHref(activeEntity) : null;
  const openEntityPage = useMemo(
    () => (entityPage ? () => navigate(entityPage) : undefined),
    [entityPage, navigate],
  );
  const openActive = activeEntity ? openEntityPage : onOpenRecord;
  const kind = activeEntity ? ENTITY_KIND_LABEL[activeEntity.kind] : objectMetadata.labelSingular;
  const noun = kind.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase());
  const openLabel = t("recordTable.openRecord", { kind: noun });

  // Keep meaningful zeroes, unchecked boxes, linked labels and missing
  // required values with the populated fields. Only fold optional blanks.
  const isEmpty = ({ field }: typeof visibleFields[number]) => {
    const value = record?.[field.name];
    if (!field.isNullable || record?.[`${field.name}Label`]) return false;
    return value == null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length);
  };
  const empty = visibleFields.filter(isEmpty);
  const foldEmpty = empty.length > 0 && empty.length < visibleFields.length;
  const primary = foldEmpty ? visibleFields.filter((column) => !isEmpty(column)) : visibleFields;
  const fieldRow = (column: typeof visibleFields[number]) => (
    <SidePanelField key={column.viewFieldId} field={column.field} record={record} recordId={recordId} onUpdate={onUpdate} />
  );

  // Cards opened from a link carry no name; keep the resolved title so the
  // breadcrumb and the dock can show it once the card is out of view.
  const { nameActiveCard } = stack;
  const resolvedTitle = entityPreview.status === "ready" ? entityData?.title : undefined;
  useEffect(() => {
    // Only id cards: a name-only card's name is what it looks up.
    if (activeEntity?.id && resolvedTitle && activeEntity.name !== resolvedTitle) nameActiveCard(resolvedTitle);
  }, [activeEntity, resolvedTitle, nameActiveCard]);

  useEffect(() => {
    setActiveTab("home");
  }, [recordId]);

  useStackArrowKeys(!stack.minimised && stack.depth > 1, stack.back, stack.forward);

  const { closeActive, reset } = stack;
  const closeVisibleCard = useCallback(() => {
    if (!closeActive()) onClose();
  }, [closeActive, onClose]);
  const closeAll = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  const panelStackContext = useMemo(() => ({ openRelated: stack.openRelated }), [stack.openRelated]);

  const cards: StackCardSummary[] = [
    { key: `base:${recordId}`, title, kindLabel: objectMetadata.labelSingular },
    ...stack.stack.map((ref, index) => ({
      key: `${index}:${entityKey(ref)}`,
      title:
        index === stack.active - 1 && entityTitle
          ? entityTitle
          : ref.name ?? ENTITY_KIND_LABEL[ref.kind],
      kindLabel: ENTITY_KIND_LABEL[ref.kind],
    })),
  ];
  const visibleTitle = cards[stack.active]?.title ?? title;

  if (stack.minimised) {
    return (
      <RecordPanelDock
        title={visibleTitle}
        initial={visibleTitle.trim().charAt(0).toUpperCase() || initial}
        depth={stack.depth}
        onRestore={() => stack.setMinimised(false)}
        onClose={closeAll}
      />
    );
  }

  const optionsMenu = (
    <RecordPanelOptionsMenu
      recordId={activeEntity ? null : recordId}
      canCloseCard={stack.active > 0}
      depth={stack.depth}
      onCloseCard={closeVisibleCard}
      onCloseAll={closeAll}
    />
  );

  const header = activeEntity ? (
    <div className="record-side-panel__identity">
      <span className="record-side-panel__avatar record-side-panel__avatar--entity" aria-hidden="true">
        {entityData?.initials ?? (entityTitle ?? "?").charAt(0).toUpperCase()}
      </span>
      <span className="record-side-panel__identity-copy">
        <strong>{entityTitle}</strong>
        <small>{entityHeaderSubtitle(ENTITY_KIND_LABEL[activeEntity.kind], entityData?.subtitle)}</small>
      </span>
    </div>
  ) : (
    <div className="record-side-panel__identity">
      <span className="record-side-panel__avatar" aria-hidden="true">{initial}</span>
      <span className="record-side-panel__identity-copy">
        <strong>{title}</strong>
        <small>{recordSubtitle(record, objectMetadata.labelSingular)}</small>
      </span>
    </div>
  );

  return (
    <RecordPanelShell
      onEscape={closeVisibleCard}
      onOpen={openActive}
      header={header}
      cardKey={cards[stack.active]?.key ?? recordId}
      peekCount={stack.active}
      fullscreen={stack.fullscreen}
      stackBar={<RecordPanelStackBar cards={cards} active={stack.active} onGoTo={stack.goTo} />}
      actions={
        <RecordPanelActionBar
          fullscreen={stack.fullscreen}
          onMinimise={() => stack.setMinimised(true)}
          onToggleFullscreen={() => stack.setFullscreen(!stack.fullscreen)}
          onClose={closeVisibleCard}
          closeLabel={stack.active > 0 ? "Close card" : "Close"}
        />
      }
      footer={
        <>
          {!activeEntity && <RecordPanelSteps recordId={recordId} noun={noun} />}
          {optionsMenu}
          {openActive && (
            <button
              type="button"
              className="btn btn--accent record-side-panel__open"
              onClick={openActive}
              aria-keyshortcuts="Meta+Enter Control+Enter"
            >
              <ExternalLink size={14} />
              <span>{openLabel}</span>
              <kbd aria-hidden="true">{formatShortcut({ keys: ["Mod", "Enter"] })}</kbd>
            </button>
          )}
        </>
      }
    >
      <PanelStackContext.Provider value={panelStackContext}>
        {activeEntity ? (
          <section
            className="record-side-panel__widget record-side-panel__widget--entity"
            aria-label={`${ENTITY_KIND_LABEL[activeEntity.kind]} details`}
          >
            <ErrorBoundary
              label="record-panel-entity"
              resetKey={entityKey(activeEntity)}
              fallback={<div className="entity-preview entity-preview--panel entity-preview--empty">This record can't be shown here.</div>}
            >
              <EntityPreviewBody entity={activeEntity} state={entityPreview} variant="panel" />
            </ErrorBoundary>
          </section>
        ) : (
          <>
            {(hasTimeline || hasNotes) && (
              <div className="record-side-panel__tabs">
                <Tabs<PanelTab>
                  tabRoles
                  ariaLabel="Record sidebar tabs"
                  value={activeTab}
                  onChange={setActiveTab}
                  items={[
                    { id: "home", icon: <Home size={15} />, label: "Home" },
                    ...(hasTimeline ? [{ id: "timeline" as const, icon: <Clock3 size={15} />, label: "Timeline" }] : []),
                    ...(hasNotes ? [{ id: "notes" as const, icon: <StickyNote size={15} />, label: "Notes" }] : []),
                  ]}
                />
              </div>
            )}

            {activeTab === "home" && details}

            {activeTab === "home" && visibleFields.length > 0 && (
              <section className="record-side-panel__widget" aria-labelledby="record-side-panel-fields">
                <h3 id="record-side-panel-fields">Fields</h3>
                <div className="record-side-panel__fields">{primary.map(fieldRow)}</div>
                {foldEmpty && (
                  <details key={recordId} open={mode === "advanced"} className="record-side-panel__empty-fields">
                    <summary>{t("recordTable.emptyFields", { count: empty.length })}</summary>
                    <div className="record-side-panel__fields">{empty.map(fieldRow)}</div>
                  </details>
                )}
              </section>
            )}

            {activeTab === "home" && linkedRecords.length > 0 && (
              <section className="record-side-panel__widget" aria-labelledby="record-side-panel-linked">
                <h3 id="record-side-panel-linked">Linked records</h3>
                <ul className="record-side-panel__linked">
                  {linkedRecords.map((item) => (
                    <li key={`${item.fieldName}:${entityKey(item.ref)}`}>
                      <span className="record-side-panel__linked-label">{item.label}</span>
                      <EntityChip entity={item.ref} label={item.ref.name} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {activeTab === "timeline" && (
              <section className="record-side-panel__widget" aria-labelledby="record-side-panel-timeline">
                <h3 id="record-side-panel-timeline">Timeline</h3>
                <div className="record-side-panel__timeline">
                  <TimelineItem
                    icon={<CalendarClock size={15} />}
                    label={timelineLabel(record)}
                  />
                  {record?.scheduledAt && (record?.createdAt || record?._creationTime) && (
                    <TimelineItem icon={<Clock3 size={15} />} label={`Created ${formatPanelDate(record.createdAt ?? record._creationTime)}`} />
                  )}
                </div>
              </section>
            )}

            {activeTab === "notes" && (
              <section className="record-side-panel__widget" aria-labelledby="record-side-panel-notes">
                <h3 id="record-side-panel-notes">Notes</h3>
                <div className="record-side-panel__notes">
                  {String(record.notes)}
                </div>
              </section>
            )}
          </>
        )}
      </PanelStackContext.Provider>
    </RecordPanelShell>
  );
}

/** "Meeting · AGM", or just the subtitle when it already names the kind. */
function entityHeaderSubtitle(kindLabel: string, subtitle?: string) {
  if (!subtitle) return kindLabel;
  return subtitle.toLowerCase().includes(kindLabel.toLowerCase()) ? subtitle : `${kindLabel} · ${subtitle}`;
}

function SidePanelField({
  field,
  record,
  recordId,
  onUpdate,
}: {
  field: FieldMetadata;
  record: any;
  recordId: string;
  onUpdate?: RecordTableContextValue["onUpdate"];
}) {
  const [isEditing, setIsEditing] = useState(false);
  const save = useRecordTableUpdate();
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const valueAnchorRef = useRef<HTMLSpanElement>(null);
  const FieldIcon = resolveFieldIcon(field);
  const isMobile = useIsMobile();
  const canEdit = isFieldEditable(field) && !!onUpdate;
  const value = record?.[field.name];
  const entityRef = useMemo(
    () => fieldEntityRef(field, record?.[field.name], record?.[`${field.name}Label`]),
    [field, record],
  );

  useEffect(() => {
    if (isEditing || !returnFocus.current) return;
    returnFocus.current = false;
    // A click on another control can also commit via blur. Leave that focus alone.
    if (document.activeElement === document.body) editButton.current?.focus({ preventScroll: true });
  }, [isEditing]);

  const startEdit = () => {
    if (canEdit) setIsEditing(true);
  };

  const finishEdit = () => {
    returnFocus.current = true;
    setIsEditing(false);
  };

  const commitEdit = async (nextValue: unknown) => {
    finishEdit();
    if (!canEdit || Object.is(nextValue, value)) return;
    await save({ recordId, fieldName: field.name, value: nextValue }, { fieldLabel: field.label, commit: onUpdate });
  };

  // On phones the floating editor (fixed-position, anchored via
  // getBoundingClientRect) drifts away from the row when the on-screen
  // keyboard pans the viewport. Render the editor inline in the value slot
  // instead, so it always sits exactly where the value is displayed.
  if (isMobile && isEditing && canEdit) {
    return (
      <div className="record-side-panel__field record-side-panel__field--editing">
        <span className="record-side-panel__field-icon" aria-hidden="true">
          <FieldIcon size={16} />
        </span>
        <span className="record-side-panel__field-label">{field.label}</span>
        <span
          className="record-side-panel__field-value record-side-panel__field-value--editing"
          data-record-cell-editor-anchor
        >
          <FieldInput
            value={value}
            field={field}
            onCommit={commitEdit}
            onCancel={finishEdit}
          />
        </span>
      </div>
    );
  }

  return (
    <div
      className={`record-side-panel__field${canEdit ? " record-side-panel__field--editable" : ""}`}
      onDoubleClick={startEdit}
    >
      <span className="record-side-panel__field-icon" aria-hidden="true">
        <FieldIcon size={16} />
      </span>
      <span className="record-side-panel__field-label">{field.label}</span>
      <span
        ref={valueAnchorRef}
        className="record-side-panel__field-value"
        tabIndex={canEdit && !entityRef ? 0 : undefined}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !canEdit || event.target !== event.currentTarget) return;
          event.preventDefault();
          startEdit();
        }}
      >
        {entityRef ? (
          <EntityChip entity={entityRef} label={entityRef.name} />
        ) : (
          <FieldDisplay value={value} record={record} field={field} />
        )}
      </span>
      {canEdit ? (
        <Tooltip content={`Edit ${field.label}`}>
          <button
            type="button"
            ref={editButton}
            className="record-side-panel__field-edit"
            aria-label={`Edit ${field.label}`}
            onClick={startEdit}
          >
            <Pencil size={12} />
          </button>
        </Tooltip>
      ) : (
        <span aria-hidden="true" />
      )}
      {isEditing && canEdit ? (
        <RecordTableFloatingCellEditor
          anchorRef={valueAnchorRef}
          value={value}
          field={field}
          onCommit={commitEdit}
          onCancel={finishEdit}
        />
      ) : null}
    </div>
  );
}

function TimelineItem({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <div className="record-side-panel__timeline-item">
      <span aria-hidden="true">{icon}</span>
      <span>{label}</span>
    </div>
  );
}

function recordSubtitle(record: any, fallback: string) {
  if (record?.scheduledAt) return `Scheduled ${formatPanelDate(record.scheduledAt)}`;
  if (record?.createdAt || record?._creationTime) {
    return `Created ${formatPanelDate(record.createdAt ?? record._creationTime)}`;
  }
  return `${fallback} record`;
}

function timelineLabel(record: any) {
  if (record?.scheduledAt) return `Scheduled for ${formatPanelDate(record.scheduledAt)}`;
  if (record?.createdAt || record?._creationTime) {
    return `Created ${formatPanelDate(record.createdAt ?? record._creationTime)}`;
  }
  return "Record available in this view";
}

function formatPanelDate(value: unknown) {
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return String(value ?? "");
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
