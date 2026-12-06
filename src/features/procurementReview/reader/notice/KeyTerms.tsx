/**
 * The notice's key terms: what Zoer's AI read from the tender documents and
 * resolved into one value per field (`procurement_field_view`), read-only.
 *
 * Values still open in Zoer come first under "To check in Zoer", each with
 * the statements behind it and where each came from, so a reader knows not to
 * rely on it yet. Settled values follow by category. Fields the AI proposed
 * itself fold under "More from the documents". Each row says its value once,
 * with a note, any qualified variants, and its source; the quote opens on
 * request. On a narrow page a row stacks its label above its value and only
 * the first category starts open.
 */
import { Badge } from "../../../../components/ui";
import { ExpandableText } from "../../../../components/ExpandableText";
import type { Tone } from "../../lib/notice";
import { fieldGroupLabel, type FieldSource, type FieldStatement, type ReviewField } from "../../lib/review";

/** What a reader should know about a value, as one badge; null for a plain value. */
export function fieldChip(field: ReviewField, portal: string): { text: string; tone: Tone } | null {
  if (field.review === "accepted") return { text: "Checked", tone: "success" };
  if (field.review === "corrected") return { text: "Corrected", tone: "success" };
  if (field.problem === "conflict") return { text: "Sources disagree", tone: "danger" };
  if (field.problem === "listing") return { text: `Differs from ${portal}`, tone: "warn" };
  if (field.problem === "option") return { text: "Unclear wording", tone: "warn" };
  if (field.state === "superseded_resolved") return { text: "Updated by a later document", tone: "info" };
  return null;
}

/** "Addendum 2, page 3", "BC Bid listing", or null when Zoer recorded no source. */
export function sourceText(source: Pick<FieldSource, "kind" | "title" | "page"> | null, portal: string): string | null {
  if (!source) return null;
  const name = source.kind === "notice" ? `${portal} listing` : source.title;
  if (!name) return null;
  return source.page != null ? `${name}, page ${source.page}` : name;
}

const QUESTION: Record<NonNullable<ReviewField["problem"]>, (field: ReviewField, portal: string) => string> = {
  conflict: () => "The documents disagree. Until someone picks the right statement in Zoer, check the documents before relying on it.",
  listing: (field, portal) => field.source?.kind === "notice"
    ? `The documents say something other than the ${portal} listing. The listing is shown because ${portal} records every amendment.`
    : `The documents say something other than the ${portal} listing.`,
  option: () => "The AI kept wording that is not one of this field's usual options.",
};

/** The quote behind a value, folded under its source so the row stays one line until asked. */
function Source({ source, portal, prefix = "From" }: { source: FieldSource | null; portal: string; prefix?: string }) {
  const where = sourceText(source, portal);
  if (!where) return null;
  if (!source?.quote) return <small className="muted procurement-terms__source">{prefix} {where}</small>;
  return (
    <details className="procurement-terms__source">
      <summary><span className="muted">{prefix} {where}</span></summary>
      <blockquote>{source.quote}</blockquote>
    </details>
  );
}

function Statements({ statements, portal, label }: { statements: FieldStatement[]; portal: string; label: string }) {
  return (
    <ul className="procurement-terms__statements" aria-label={label}>
      {statements.map((statement, index) => (
        <li key={index}>
          <span className="procurement-terms__statement">
            <span>{statement.text}</span>
            {statement.chosen && <Badge tone="neutral">Shown</Badge>}
            {statement.replaced && <Badge tone="neutral">Replaced</Badge>}
          </span>
          <Source source={statement} portal={portal} prefix="" />
        </li>
      ))}
    </ul>
  );
}

function FieldRow({ field, portal }: { field: ReviewField; portal: string }) {
  const chip = fieldChip(field, portal);
  const replaced = field.problem ? [] : field.statements.filter((statement) => statement.replaced);
  return (
    <div className="procurement-terms__row" data-state={field.state} data-problem={field.problem ?? undefined}>
      <dt>
        {field.label}
        {(field.qualifier || field.lot) && <small className="muted">{[field.qualifier, field.lot && `lot ${field.lot}`].filter(Boolean).join(" · ")}</small>}
      </dt>
      <dd>
        <span className="procurement-terms__value" data-muted={field.muted || undefined}>
          <ExpandableText lines={4} phoneLines={3} label={field.label}>{field.text}</ExpandableText>
          {chip && chip.text !== field.text && <Badge tone={chip.tone}>{chip.text}</Badge>}
        </span>
        {field.note && <ExpandableText className="muted procurement-terms__note" lines={2} label={`${field.label} note`}>{field.note}</ExpandableText>}
        {field.problem === "listing" && field.source?.kind !== "notice" && field.listing && <small className="muted procurement-terms__note">{portal} listing: {field.listing}</small>}
        {field.variants.length > 0 && (
          <ul className="procurement-terms__variants">
            {field.variants.map((variant, index) => (
              <li key={index}>
                <ExpandableText lines={2} label={variant.qualifier ?? field.label}>{variant.qualifier ? `${variant.qualifier}: ${variant.text}` : variant.text}</ExpandableText>
              </li>
            ))}
          </ul>
        )}
        {field.alsoFiledAs.length > 0 && <small className="muted procurement-terms__note">Also read as {field.alsoFiledAs.join(", ")}</small>}
        {field.problem ? (
          <div className="procurement-terms__open">
            <p className="procurement-terms__question">{QUESTION[field.problem](field, portal)}</p>
            {field.statements.length > 0 && <Statements statements={field.statements} portal={portal} label={`Statements for ${field.label}`} />}
            {!field.statements.length && <Source source={field.source} portal={portal} />}
          </div>
        ) : (
          <>
            <Source source={field.source} portal={portal} />
            {replaced.length > 0 && (
              <details className="procurement-terms__earlier">
                <summary><span className="muted">Replaced {replaced.length === 1 ? "an earlier statement" : `${replaced.length} earlier statements`}</span></summary>
                <Statements statements={replaced} portal={portal} label={`Earlier statements for ${field.label}`} />
              </details>
            )}
          </>
        )}
      </dd>
    </div>
  );
}

function groupsOf(fields: ReviewField[]): { group: string; fields: ReviewField[] }[] {
  const groups = new Map<string, ReviewField[]>();
  for (const field of fields) groups.set(field.group, [...(groups.get(field.group) ?? []), field]);
  return [...groups].map(([group, list]) => ({ group, fields: list }));
}

function Group({ title, fields, portal, open }: { title: string; fields: ReviewField[]; portal: string; open: boolean }) {
  return (
    <details className="procurement-terms__group" open={open}>
      <summary>
        <h3 className="procurement-review-card__label">{title}</h3>
        <span className="muted">{fields.length}</span>
      </summary>
      <dl className="procurement-terms__list">
        {fields.map((field) => <FieldRow key={`${field.key}|${field.lot}`} field={field} portal={portal} />)}
      </dl>
    </details>
  );
}

/** One line for the decision panel: "2 values to check · 34 key terms". */
export function keyTermsLine(fields: ReviewField[]): string {
  if (!fields.length) return "";
  const open = fields.filter((field) => field.problem).length;
  return [open ? `${open} ${open === 1 ? "value" : "values"} to check` : "", `${fields.length} key terms`].filter(Boolean).join(" · ");
}

export function KeyTerms({ fields, portal, narrow, id }: { fields: ReviewField[]; portal: string; narrow: boolean; id: string }) {
  if (!fields.length) return null;
  const open = fields.filter((field) => field.problem);
  const settled = fields.filter((field) => !field.problem);
  const registered = groupsOf(settled.filter((field) => field.registered));
  const proposed = settled.filter((field) => !field.registered);
  return (
    <section className="card procurement-terms" id={id} aria-labelledby={`${id}-title`}>
      <div className="card__head">
        <h2 className="card__title" id={`${id}-title`}>Key terms</h2>
        <span className="muted procurement-terms__summary">{keyTermsLine(fields)}</span>
      </div>
      <div className="card__body procurement-terms__body">
        <p className="muted procurement-terms__intro">Read from the tender documents by Zoer's AI, one value per term. The latest addendum wins; check the documents before you rely on a value.</p>
        {open.length > 0 && (
          <div className="procurement-terms__check" role="group" aria-labelledby={`${id}-check`}>
            <h3 className="procurement-review-card__label" id={`${id}-check`}>To check in Zoer · {open.length}</h3>
            <dl className="procurement-terms__list">
              {open.map((field) => <FieldRow key={`${field.key}|${field.lot}`} field={field} portal={portal} />)}
            </dl>
          </div>
        )}
        {registered.map(({ group, fields: list }, index) => (
          <Group key={group} title={fieldGroupLabel(group)} fields={list} portal={portal} open={!narrow || index === 0} />
        ))}
        {proposed.length > 0 && <Group title="More from the documents" fields={proposed} portal={portal} open={false} />}
      </div>
    </section>
  );
}

/**
 * A note for the listing's closing date when the tender documents give another
 * one: "Documents: 2027-03-31 14:00 (Addendum #2)". Null when they agree, when
 * a person confirmed the listing's date in Zoer, or when nothing was compared.
 */
export function closingDateNote(fields: ReviewField[]): string | null {
  const field = fields.find((item) => item.key === "closing_date" && !item.lot);
  if (!field || field.discrepancy !== "differs") return null;
  if (field.source?.kind === "document") return `Documents: ${field.text}${field.source.title ? ` (${field.source.title})` : ""}`;
  if (field.review === "accepted" || field.review === "corrected") return null;
  const latest = field.statements.filter((statement) => statement.kind === "document").sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1))[0];
  return latest ? `Documents: ${latest.text}${latest.title ? ` (${latest.title})` : ""}` : null;
}
