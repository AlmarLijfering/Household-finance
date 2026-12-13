import type { YearlyItem, Transaction } from '../types';
import { accountBalance, lines, toBase, type Model, type Line } from './model';
import { sum } from '../util';
import { occurrences } from './recurring';

export interface YearlyRow {
  item: YearlyItem;
  /** transactions in the item's category in this year */
  linked: Line[];
  /** where the actual comes from */
  source: 'transactions' | 'entered' | 'none';
  actual: number;
  remainder: number;
  status: 'paid' | 'overdue' | 'due-soon' | 'planned';
  /** All items on this line: more than one when they share a category. */
  items: YearlyItem[];
  estimated: number; // of all items on the line
  paid: boolean; // all items on the line paid
}

/** Mirrors the "Budget Yearly Expenses" sheet: account + contributions still to come − remaining costs. */
export function yearlyPlan(m: Model, year: number, todayIso: string) {
  const items = m.yearlyItems.filter((y) => y.year === year).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const fund = m.yearlyFunds.find((f) => f.year === year);
  const ls = lines(m).filter((l) => l.month.startsWith(String(year)));
  // The category is what counts: its transactions this year are the actual. Items that share a
  // category are shown as one line, so the same money is never counted twice.
  const groups: YearlyItem[][] = [];
  for (const item of items) {
    const g = item.categoryId ? groups.find((x) => x[0].categoryId === item.categoryId) : undefined;
    if (g) g.push(item);
    else groups.push([item]);
  }
  const rows: YearlyRow[] = groups.map((group) => {
    const item = group[0];
    const linked = item.categoryId ? ls.filter((l) => l.categoryId === item.categoryId) : [];
    const typed = group.some((g) => g.actualOverride != null) ? sum(group.map((g) => g.actualOverride ?? 0)) : null;
    const source: YearlyRow['source'] = linked.length ? 'transactions' : typed != null ? 'entered' : 'none';
    const actual = linked.length ? -sum(linked.map((l) => l.amount)) : typed ?? 0;
    const estimated = sum(group.map((g) => g.estimated));
    const paid = group.every((g) => g.paid);
    const remainder = sum(allocateYearly(group, linked.length ? actual : null).map(d => d.amount));
    const soon = new Date(todayIso);
    soon.setDate(soon.getDate() + 30);
    const status: YearlyRow['status'] = paid
      ? 'paid'
      : item.dueDate < todayIso
        ? 'overdue'
        : item.dueDate <= soon.toISOString().slice(0, 10)
          ? 'due-soon'
          : 'planned';
    return { item, items: group, estimated, paid, linked, source, actual, remainder, status };
  });
  const acc = fund?.accountId ? m.accountById.get(fund.accountId) : undefined;
  const fundBalance = acc ? toBase(m, accountBalance(m, acc.id, todayIso), acc.currency, todayIso) : 0;
  const cm = todayIso.slice(0, 7);
  const monthsLeft = cm.startsWith(String(year)) ? 12 - Number(cm.slice(5, 7)) : cm < `${year}-01` ? 12 : 0;
  const contributions = (fund?.monthlyContribution ?? 0) * monthsLeft;
  const totalRemaining = sum(rows.map((r) => r.remainder));
  return {
    rows,
    fund,
    account: acc,
    fundBalance,
    monthsLeft,
    contributions,
    totalEstimated: sum(rows.map((r) => r.estimated)),
    totalRemaining,
    balance: fundBalance + contributions - totalRemaining
  };
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9ăâîșțşţ]+/).filter((w) => w.length >= 3);

/**
 * Transactions that could belong to a yearly item: money out in the item's year, not yet in its
 * category, paid from the yearly fund, booked as "Yearly expenses (paid)", or naming the item.
 */
/**
 * Transactions that may belong to a yearly item. Only ones without a real category are offered:
 * uncategorised, or still on the general "Yearly expenses (paid)" category waiting to be assigned.
 * Anything with another category is fixed on the Transactions page instead.
 */
export function yearlyCandidates(m: Model, item: YearlyItem, fundAccountId: string | null | undefined, opts: { includeCategorised?: boolean } = {}): Transaction[] {
  const paidCat = m.categories.find((c) => c.code === 'DIV001')?.id;
  const ws = words(item.name);
  return m.transactions
    .filter((t) => {
      if (t.amount >= 0 || (t.transferId && !t.categoryId)) return false;
      if (!opts.includeCategorised && t.categoryId && t.categoryId !== paidCat) return false;
      if (!t.date.startsWith(String(item.year))) return false;
      if (item.categoryId && t.categoryId === item.categoryId) return false;
      if (t.splits?.length) return false;
      const text = `${t.payee ?? ''} ${t.memo ?? ''}`.toLowerCase();
      const named = ws.some((w) => text.includes(w));
      const fromFund = fundAccountId ? t.accountId === fundAccountId : false;
      const paidYearly = paidCat ? t.categoryId === paidCat : false;
      return named || fromFund || paidYearly;
    })
    .sort((a, b) => {
      // name matches and dates close to the due date first
      // 1) from the fund or booked as yearly expense, 2) naming the item, 3) closest to the due date
      const named = (t: Transaction) => words(`${t.payee ?? ''} ${t.memo ?? ''}`).some((w) => ws.includes(w));
      const reserve = (t: Transaction) => (fundAccountId && t.accountId === fundAccountId) || (paidCat && t.categoryId === paidCat);
      const score = (t: Transaction) => (reserve(t) ? 0 : 2e12) + (named(t) ? 0 : 1e12) + Math.abs(Date.parse(t.date) - Date.parse(item.dueDate));
      return score(a) - score(b);
    });
}

/** Sub category of a yearly item: the budget section of its category ('' when it has none yet). */
export function yearlySub(m: Model, it: Pick<YearlyItem, 'categoryId'>): string {
  const sec = it.categoryId ? m.categoryById.get(it.categoryId)?.section : undefined;
  return sec && sec !== 'Yearly expenses' ? sec : '';
}

/**
 * The rows of the yearly page as shown: by due date, or by category with the due date inside it,
 * oldest or newest due date first (`dir`, default oldest first),
 * optionally only those still open (not marked paid, overdue included).
 * With sub categories in use, "by category" groups by sub category; without them it orders by
 * the item's category name. A group's `sub` is null when no group headers are shown.
 */
export function yearlyView(m: Model, rows: YearlyRow[], opts: { sort: 'date' | 'category'; openOnly: boolean; dir?: 'asc' | 'desc' }): Array<{ sub: string | null; rows: YearlyRow[] }> {
  const d = opts.dir === 'desc' ? -1 : 1;
  const byDate = (a: YearlyRow, b: YearlyRow) => d * a.item.dueDate.localeCompare(b.item.dueDate) || a.item.name.localeCompare(b.item.name);
  const shown = rows.filter((r) => !opts.openOnly || !r.paid);
  if (opts.sort === 'date') return [{ sub: null, rows: [...shown].sort(byDate) }];
  const subsUsed = rows.some((r) => yearlySub(m, r.item));
  if (!subsUsed) {
    const name = (r: YearlyRow) => (r.item.categoryId ? m.categoryById.get(r.item.categoryId)?.name ?? r.item.name : r.item.name).toLowerCase();
    return [{ sub: null, rows: [...shown].sort((a, b) => name(a).localeCompare(name(b)) || byDate(a, b)) }];
  }
  const subs = Array.from(new Set(shown.map((r) => yearlySub(m, r.item)))).sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  return subs.map((sub) => ({ sub, rows: shown.filter((r) => yearlySub(m, r.item) === sub).sort(byDate) }));
}


// An explicit paid flag settles that item. Linked category payments cover
// settled items first, then the earliest open due dates. Never spend a payment twice.
function allocateYearly(group: YearlyItem[], actual: number | null) {
  let credit = (actual ?? 0) - sum(group.filter(y => y.paid).map(y => y.estimated));
  return group.filter(y => !y.paid).map(item => {
    const paid = actual == null ? item.actualOverride ?? 0 : Math.max(0, Math.min(credit, item.estimated));
    credit -= paid;
    return { item, amount: Math.max(0, item.estimated - paid) };
  });
}
export function annualDues(m: Model, year: number, asOf: string) {
  const plan = yearlyPlan(m, year, asOf);
  return plan.rows.flatMap(row => allocateYearly(row.items, row.linked.length ? row.actual : null))
    .filter(x => x.amount > 0).sort((a,b) => a.item.dueDate.localeCompare(b.item.dueDate));
}

const scheduleCache = new WeakMap<Model, { asOf:string; dues:ReturnType<typeof annualDues>; covered:Set<string> }>();

/** One liability may appear as both an annual estimate and a scheduled bill.
 * A matching fund, date, category and amount (or name) identify the same charge.
 * The annual row carries the outstanding portion, even after a partial payment.
 */
export function annualSchedule(m:Model,asOf:string) {
  const cached = scheduleCache.get(m);
  if (cached?.asOf===asOf) return cached;
  const covered = new Set<string>();
  const dues = [...new Set(m.yearlyItems.map(y=>y.year))].flatMap(year=>annualDues(m,year,asOf));
  for (const item of m.yearlyItems) {
    if (!item.categoryId) continue;
    const accountId=m.yearlyFunds.find(f=>f.year===item.year)?.accountId;
    if (!accountId) continue;
    const account=m.accountById.get(accountId);
    const match=m.recurring.find(r=>r.active && !r.scenarioId && r.accountId===accountId &&
      r.categoryId===item.categoryId && (r.kind==='bill'||r.kind==='subscription') &&
      !covered.has(r.id+'|'+item.dueDate) &&
      (r.name===item.name || toBase(m,r.amount,account?.currency ?? m.settings.baseCurrency,item.dueDate)===item.estimated) &&
      occurrences(r,item.dueDate,item.dueDate).length>0);
    if (match) covered.add(match.id+'|'+item.dueDate);
  }
  const result={asOf,dues,covered};
  scheduleCache.set(m,result);
  return result;
}
