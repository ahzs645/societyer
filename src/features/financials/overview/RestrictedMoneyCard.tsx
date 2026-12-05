import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { InfoPopover } from "../../../components/InfoPopover";
import { Money } from "../../../components/Money";
import { restrictedFundNetAssets } from "../../../../shared/boardReport";
import type { AccountingBasis } from "../../../../shared/booksReports";
import type { CompleteBooks } from "../reports/useCompleteBooks";
import type { FundOption } from "../reports/types";

/** A row of `api.treasury.restrictedFunds`: a restricted grant, received less spent to date. */
export type RestrictedGrantRow = {
  grantId: string;
  title: string;
  funder?: string;
  purpose?: string;
  inflowCents: number;
  outflowCents: number;
  balanceCents: number;
};

export type RestrictedBankAccount = { name: string; purpose?: string; balanceCents: number };

type Item = { key: string; name: string; cents: number };

const SHOWN = 3;

function Figure({ title, basis, total, items, empty, link, linkLabel, info, loading, currency }: {
  title: string;
  basis: string;
  total: number | undefined;
  items: Item[];
  empty: string;
  link: string;
  linkLabel: string;
  info: ReactNode;
  loading: boolean;
  currency?: string;
}) {
  return (
    <div className="restricted-card__figure" role="group" aria-label={title}>
      <div className="restricted-card__label">
        <span>{title}</span>
        <InfoPopover label={`About ${title.toLowerCase()}`}>{info}</InfoPopover>
      </div>
      <div className="restricted-card__value">
        {loading || total === undefined ? <span className="skeleton skeleton--text stat-tile__skeleton" aria-label="Loading" /> : <Money variant="hero" cents={total} currency={currency} trimWholeCents negativeStyle="parentheses" />}
      </div>
      <div className="restricted-card__basis muted">{basis}</div>
      {!loading && (items.length ? (
        <ul className="restricted-card__items">
          {items.slice(0, SHOWN).map((item) => (
            <li key={item.key}><span className="restricted-card__name">{item.name}</span><Money cents={item.cents} currency={currency} trimWholeCents negativeStyle="parentheses" /></li>
          ))}
          {items.length > SHOWN && <li className="muted">and {items.length - SHOWN} more</li>}
        </ul>
      ) : <p className="restricted-card__empty muted">{empty}</p>)}
      <Link className="restricted-card__link" to={link}>{linkLabel}</Link>
    </div>
  );
}

/**
 * Restricted money, counted three ways side by side, each named for what it
 * counts: bank accounts flagged as restricted (today's balance), restricted
 * grants (received less spent, to date) and the net assets of restricted
 * funds in the books (posted lines tagged to each fund). They answer
 * different questions and need not agree; each links to the screen that
 * explains it.
 */
export function RestrictedMoneyCard({ societyId, bankAccounts, bankLoading, books, basis, currency, today }: {
  societyId: string;
  bankAccounts: readonly RestrictedBankAccount[] | undefined;
  bankLoading: boolean;
  books: CompleteBooks | undefined;
  basis: AccountingBasis;
  currency: string;
  today: string;
}) {
  const grants = useQuery(api.treasury.restrictedFunds, { societyId }) as RestrictedGrantRow[] | undefined;
  const funds = useQuery(api.accounting.fundRestrictions, { societyId }) as FundOption[] | undefined;
  const fundBalances = useMemo(
    () => (books && funds ? restrictedFundNetAssets({ accounts: books.accounts, entries: books.entries, lines: books.lines, basis, currency, asOf: today, funds }) : undefined),
    [books, funds, basis, currency, today],
  );
  const bankTotal = bankAccounts?.reduce((sum, account) => sum + account.balanceCents, 0);
  const grantTotal = grants?.reduce((sum, grant) => sum + grant.balanceCents, 0);
  return (
    <section className="card overview-card restricted-card" aria-labelledby="restricted-card-title">
      <div className="card__head">
        <div>
          <h2 className="card__title" id="restricted-card-title">Restricted money</h2>
          <span className="card__subtitle">Money set aside for a purpose, counted three ways. They need not agree.</span>
        </div>
      </div>
      <div className="card__body restricted-card__grid">
        <Figure
          title="Restricted bank accounts"
          basis="Today's balance of bank accounts flagged as restricted"
          total={bankTotal}
          loading={bankLoading}
          items={(bankAccounts ?? []).map((account, index) => ({ key: `${account.name}:${index}`, name: account.name, cents: account.balanceCents }))}
          empty="No bank account is flagged as restricted."
          link="/app/financials/accounts"
          linkLabel="Bank accounts"
          info={<p>The balance today of the bank accounts flagged as restricted on the Accounts page. Money kept in an ordinary account for a purpose is not counted here.</p>}
        />
        <Figure
          title="Restricted grants"
          basis="Received less spent to date, on awarded and active grants"
          total={grantTotal}
          loading={grants === undefined}
          items={(grants ?? []).map((grant) => ({ key: grant.grantId, name: grant.title, cents: grant.balanceCents }))}
          empty="No awarded or active grant has a restricted purpose."
          link="/app/grants"
          linkLabel="Grants"
          info={<p>For each awarded or active grant with a restricted purpose: the money received less the money spent, from the transactions linked to the grant, since the grant began.</p>}
        />
        <Figure
          title="Restricted funds in the books"
          basis={`Net assets of each fund today, from posted entries (${basis} basis)`}
          total={fundBalances?.totalCents}
          loading={!fundBalances}
          currency={currency}
          items={(fundBalances?.rows ?? []).map((row) => ({ key: row.fundId, name: row.name, cents: row.netAssetsCents }))}
          empty="Nothing is posted to a restricted fund."
          link="/app/financials/reports/funds"
          linkLabel="Statements by fund"
          info={<p>Revenue less expenses and net-asset balances on journal lines tagged to each restricted fund, as at today. This is the figure the statements by fund and the year-end statements use.</p>}
        />
      </div>
    </section>
  );
}
