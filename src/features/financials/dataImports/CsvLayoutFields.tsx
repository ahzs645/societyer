import { Field } from "../../../components/ui";
import type { BankCsvDetection, BankCsvMapping } from "../../../../shared/financeImport/bankCsv";

export function CsvLayoutFields({ csv, mapping, onChange }: {
  csv: BankCsvDetection & { rows: string[][] };
  mapping: BankCsvMapping;
  onChange: (mapping: BankCsvMapping) => void;
}) {
  const set = (patch: Partial<BankCsvMapping>) => onChange({ ...mapping, ...patch });
  const header = mapping.hasHeaderRow ? csv.rows[mapping.skipRows] : undefined;
  const sample = csv.rows[mapping.skipRows + Number(mapping.hasHeaderRow)];
  const options = Array.from({ length: csv.columnCount }, (_, index) => {
    const value = header?.[index] || sample?.[index];
    return { index, label: value ? `${index + 1} · ${value.slice(0, 45)}` : `Column ${index + 1}` };
  });
  const column = (label: string, selected: number | undefined, change: (index: number | undefined) => void, required = false) => (
    <Field label={label} required={required}>
      <select className="input" value={selected === undefined || selected < 0 ? "" : selected} onChange={(event) => change(event.target.value ? Number(event.target.value) : undefined)}>
        <option value="">{required ? "Choose a column" : "None"}</option>
        {options.map(({ index, label }) => <option key={index} value={index}>{label}</option>)}
      </select>
    </Field>
  );
  const descriptions = mapping.descriptionColumns;
  const changeDescription = (position: number, index: number | undefined) => {
    const updated = [...descriptions];
    if (index === undefined) updated.splice(position, 1);
    else updated[position] = index;
    set({ descriptionColumns: updated });
  };
  return (
    <div className="finance-import__stack">
      <div className="finance-import__grid">
        <Field label="Rows to skip">
          <input className="input" type="number" min={0} max={50} value={mapping.skipRows} onChange={(event) => set({ skipRows: Number(event.target.value) })} />
        </Field>
        <label className="finance-import__check">
          <input type="checkbox" checked={mapping.hasHeaderRow} onChange={(event) => set({ hasHeaderRow: event.target.checked })} />
          First remaining row contains headers
        </label>
        {column("Date column", mapping.dateColumn, (dateColumn) => set({ dateColumn: dateColumn ?? -1 }), true)}
        <Field label="Date order">
          <select className="input" value={mapping.dateOrder} onChange={(event) => set({ dateOrder: event.target.value as BankCsvMapping["dateOrder"] })}>
            <option value="auto">Detect automatically</option>
            <option value="ymd">Year / Month / Day</option>
            <option value="mdy">Month / Day / Year</option>
            <option value="dmy">Day / Month / Year</option>
          </select>
        </Field>
        {column("Description column", descriptions[0], (index) => changeDescription(0, index))}
        {descriptions.slice(0, 3).map((_, index) => (
          <div key={index}>{column(`Additional description ${index + 1}`, descriptions[index + 1], (next) => changeDescription(index + 1, next))}</div>
        ))}
        <Field label="Amount layout">
          <select className="input" value={mapping.amountMode} onChange={(event) => set({ amountMode: event.target.value as BankCsvMapping["amountMode"] })}>
            <option value="signed">One signed amount column</option>
            <option value="split">Separate money out and money in columns</option>
            <option value="typed">Amount plus debit or credit label</option>
          </select>
        </Field>
        {mapping.amountMode === "split" ? (
          <>
            {column("Money out column", mapping.debitColumn, (debitColumn) => set({ debitColumn }))}
            {column("Money in column", mapping.creditColumn, (creditColumn) => set({ creditColumn }))}
          </>
        ) : (
          <>
            {column("Amount column", mapping.amountColumn, (amountColumn) => set({ amountColumn }), true)}
            {column("Alternate amount column", mapping.fallbackAmountColumn, (fallbackAmountColumn) => set({ fallbackAmountColumn }))}
            {mapping.amountMode === "typed" && column("Debit or credit label column", mapping.typeColumn, (typeColumn) => set({ typeColumn }), true)}
          </>
        )}
        {column("Reference column", mapping.referenceColumn, (referenceColumn) => set({ referenceColumn }))}
      </div>
      <label className="finance-import__check">
        <input type="checkbox" checked={Boolean(mapping.invertSign)} onChange={(event) => set({ invertSign: event.target.checked })} />
        Reverse amount signs
      </label>
    </div>
  );
}
