import { useId } from "react";
import { Plus, X } from "lucide-react";
import { Field } from "@/components/ui";

/** Include a tag still in the input when the author presses Save. */
export function withMotionTag(tags: string[], raw: string) {
  const tag = raw.trim().toLowerCase();
  return !tag || tags.includes(tag) ? tags : [...tags, tag];
}

export function MotionTagField({
  value: { tags, tagDraft: draft }, onChange, suggestions, kind, display = tag => tag,
}: {
  value: { tags: string[]; tagDraft: string };
  onChange: (value: { tags: string[]; tagDraft: string }) => void;
  display?: (tag: string) => string;
  suggestions?: string[];
  kind: "tag" | "label";
}) {
  const optionsId = useId();
  const commit = () => {
    onChange({ tags: withMotionTag(tags, draft), tagDraft: "" });
  };
  return (
    <Field label={kind === "tag" ? "Tags" : "Labels"}>
      <div className="motion-tag-field">
        <div className="motion-tag-field__add">
          <input
            className="input"
            value={draft}
            onChange={event => onChange({ tags, tagDraft: event.target.value })}
            onKeyDown={event => {
              if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              commit();
            }}
            list={suggestions ? optionsId : undefined}
            placeholder={`Add ${kind}`}
            aria-label={`Add ${kind}`}
            enterKeyHint="done"
          />
          <button type="button" className="btn btn--icon" onClick={commit} disabled={!draft.trim()} aria-label={`Add ${kind}`}>
            <Plus size={15} aria-hidden="true" />
          </button>
          {suggestions && <datalist id={optionsId}>
            {suggestions.map(tag => <option key={tag} value={tag} />)}
          </datalist>}
        </div>
        {tags.map(tag => (
          <button key={tag} type="button" className="btn" aria-label={`Remove ${kind} ${display(tag)}`}
            onClick={() => onChange({ tags: tags.filter(value => value !== tag), tagDraft: draft })}>
            <span>{display(tag)}</span>
            <X size={14} aria-hidden="true" />
          </button>
        ))}
      </div>
    </Field>
  );
}
