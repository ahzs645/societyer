import { Money } from "../../../components/Money";

/** The s.36 Societies Act remuneration disclosure from the latest recorded statement (BC societies only). */
export function RemunerationDisclosureCard({ fiscalYear, rows }: { fiscalYear: string; rows: ReadonlyArray<{ role: string; amountCents: number }> }) {
  return (
    <>
      <div className="spacer-6" />
      <div className="card">
        <div className="card__head">
          <h2 className="card__title">Remuneration disclosure — FY {fiscalYear}</h2>
          <span className="card__subtitle">Top employees/contractors paid ≥ $75,000 (s.36 Societies Act).</span>
        </div>
        <table className="table table--report">
          <thead>
            <tr><th>Position</th><th className="num">Total compensation</th></tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td>{row.role}</td>
                <td className="num"><Money cents={row.amountCents} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
