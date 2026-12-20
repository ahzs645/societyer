import { Field } from "./ui";
import { OptionSetName, normalizeOptionChoice, optionChoices, withoutDuplicateLabels } from "../lib/orgHubOptions";
import { Select } from "./Select";

type OptionSelectProps = {
  label: string;
  setName: OptionSetName;
  value?: string | null;
  onChange: (value: string | undefined) => void;
  emptyLabel?: string;
};

export function OptionSelect({ label, setName, value, onChange, emptyLabel }: OptionSelectProps) {
  const normalized = value ? normalizeOptionChoice(setName, value) : "";
  const options = withoutDuplicateLabels(optionChoices(setName, normalized ? [normalized] : []), normalized ? [normalized] : []);
  return (
    <Field label={label}>
      <Select
        value={normalized}
        onChange={(next) => onChange(next || undefined)}
        options={options}
        placeholder={emptyLabel ?? "Select…"}
        searchable
        clearable={!!emptyLabel}
        clearLabel={emptyLabel}
      />
    </Field>
  );
}

type OptionMultiSelectProps = {
  label: string;
  setName: OptionSetName;
  values?: string[];
  onChange: (values: string[]) => void;
  rows?: number;
  /** Option values to hide unless already selected (e.g. internal codes that
   *  duplicate a human option, such as "CA-BC" beside "British Columbia"). */
  hideValues?: string[];
};

export function OptionMultiSelect({ label, setName, values = [], onChange, rows = 5, hideValues = [] }: OptionMultiSelectProps) {
  // Older records can store a display label instead of its code. Show its
  // checkmark while retaining the original values of untouched choices.
  const selected = values.map(value => normalizeOptionChoice(setName, value));
  const visible = optionChoices(setName, selected).filter(option =>
    selected.includes(option.value) || !hideValues.includes(option.value));
  const labels = visible.filter(option => selected.includes(option.value)).map(option => option.label);
  const options = withoutDuplicateLabels(visible, selected).filter(option =>
    selected.includes(option.value) || !labels.includes(option.label));
  return (
    <Field label={label} hint={labels.length > 1 ? labels.join(", ") : undefined}>
      <Select
        value=""
        options={options}
        multiple={{ values: selected, rows: Math.min(Math.max(rows, 3), 8) }}
        triggerLabel={labels.length > 1 ? `${labels.length} selected` : labels[0]}
        menuMinWidth={260}
        searchable={options.length > 6}
        onChange={value => onChange(selected.includes(value)
          ? values.filter((_, i) => selected[i] !== value)
          : [...values, value])}
      />
    </Field>
  );
}
