import type { ID, MonthKey, Scenario } from '../types';
import { annualSchedule } from './yearly';
import { computeMonth } from './budget';
import { isReserve, isSpendable, kindOf, toBase, monthBalance, bookedInMonth, categoryActiveOn, type Model } from './model';
import { occurrences, signedAmount } from './recurring';
import { shiftMonth, sum, today } from '../util';
import { currentBudgetMonth, monthOfDate, periodEnd, periodStart } from './period';

export interface ForecastPoint {
  month: MonthKey;
  balance: number;
  income: number;
  costs: number;
  planned: number;
}
export interface ForecastSeries {
  scenarioId: ID | null;
  name: string;
  color: string;
  points: ForecastPoint[];
}

export interface ForecastOptions {
  months: number;
  scope: 'spendable' | 'all'; // current+cash only, or every account incl. reserves
}

/**
 * Month-by-month projected balance.
 * - Months with budget lines use their remaining estimates; later months repeat the
 *   most recent budget as a template.
 * - Recurring items are added only when their category is not already budgeted, so a
 *   rent bill and a rent budget line are never counted twice.
 * - Reservations move money into reserve accounts: they reduce spendable money but are
 *   neutral for the all-accounts total. Yearly-fund items are paid from reserves on
 *   their due date.
 */
export function forecast(m: Model, opts: ForecastOptions, scenario: Scenario | null): ForecastSeries {
  const start = currentBudgetMonth(m);
  // money booked for later months (e.g. an advance meant for next month) is counted in that month, not in the start
  const startBal = monthBalance(m, opts.scope === 'spendable' ? isSpendable : (a) => isSpendable(a) || isReserve(a), start);
  const budgetMonths = Array.from(new Set(m.budgetLines.map((b) => b.month))).sort();
  const incomeF = 1 + (scenario?.incomeChangePct ?? 0) / 100;
  const spendF = 1 + (scenario?.spendChangePct ?? 0) / 100;
  const inScope = (accountId: ID) => {
    const a = m.accountById.get(accountId);
    if (!a) return false;
    return opts.scope === 'spendable' ? isSpendable(a) : isSpendable(a) || isReserve(a);
  };

  const annual = opts.scope === 'all' ? annualSchedule(m,today()) : undefined;
  const posted = new Set(m.transactions.filter(t=>t.recurringId && t.billDue).map(t=>t.recurringId+'|'+t.billDue));
  let bal = startBal;
  const points: ForecastPoint[] = [];
  for (let i = 0; i < opts.months; i++) {
    const month = shiftMonth(start, i);
    const template = budgetMonths.includes(month) ? month : [...budgetMonths].reverse().find((x) => x <= month);
    let income = 0,
      costs = 0,
      planned = i ? bookedInMonth(m, a => inScope(a.id), month) : 0;
    const budgeted = new Set<ID>();
    if (template) {
      const mb = computeMonth(m, template);
      const booked = new Map(computeMonth(m, month).unbudgeted.map(u => [u.categoryId, u.actual]));
      for (const r of mb.lines) {
        // a repeated template month must not bring back a category that has ended by now
        if (!categoryActiveOn(m.categoryById.get(r.line.categoryId), periodStart(m, month))) continue;
        budgeted.add(r.line.categoryId);
        const category = m.categoryById.get(r.line.categoryId);
        if (opts.scope === 'spendable' && category && m.groupById.get(category.groupId)?.code === 'DIV') continue;
        const used = Math.max(0, booked.get(r.line.categoryId) ?? 0);
        const amount = template === month ? r.remaining : Math.max(0, r.available - used);
        booked.set(r.line.categoryId, Math.max(0, used - r.available));
        if (r.kind === 'income') income += amount;
        else if (r.kind === 'reservation') {
          if (opts.scope === 'spendable') costs += amount;
        } else costs += amount;
      }
    }
    // Recurring items not covered by the budget
    const from = i === 0 ? today() : periodStart(m, month);
    for (const rec of m.recurring) {
      if (!rec.active) continue;
      if (rec.scenarioId && rec.scenarioId !== scenario?.id) continue;
      if (rec.categoryId && budgeted.has(rec.categoryId) && !rec.scenarioId) continue;
      const occ = occurrences(rec, from, periodEnd(m, month));
      if (!occ.length) continue;
      const acc = m.accountById.get(rec.accountId);
      for (const d of occ) {
        if (posted.has(rec.id+'|'+d) || annual?.covered.has(rec.id+'|'+d)) continue;
        const v = toBase(m, signedAmount(rec), acc?.currency ?? 'RON', d);
        if (rec.kind === 'transfer') {
          const fromIn = inScope(rec.accountId);
          const toIn = rec.toAccountId ? inScope(rec.toAccountId) : false;
          if (fromIn && !toIn) costs += -v;
          if (!fromIn && toIn) income += -v;
        } else if (inScope(rec.accountId)) {
          if (v > 0) income += v;
          else costs += -v;
        }
      }
    }
    // Planned entries (imported future plans, one-off scenario items)
    for (const p of m.planned) {
      if (monthOfDate(m, p.date) !== month) continue;
      if (i === 0 && p.date < today()) continue;
      if (p.scenarioId && p.scenarioId !== scenario?.id) continue;
      if (!inScope(p.accountId)) continue;
      if (p.categoryId && budgeted.has(p.categoryId) && !p.scenarioId) continue;
      const acc = m.accountById.get(p.accountId);
      planned += toBase(m, p.amount, acc?.currency ?? 'RON', p.date);
    }
    // Yearly-fund items due this month are paid out of reserves
    if (annual) {
      for (const {item: y, amount} of annual.dues) {
        if (monthOfDate(m, y.dueDate) !== month) continue;
        if (y.categoryId && budgeted.has(y.categoryId)) continue;
        costs += amount;
      }
    }
    income = Math.round(income * incomeF);
    costs = Math.round(costs * spendF);
    bal += income - costs + planned;
    points.push({ month, balance: bal, income, costs, planned });
  }
  return { scenarioId: scenario?.id ?? null, name: scenario?.name ?? 'Base plan', color: scenario?.color ?? '#2D8A5F', points };
}

export function lowestPoint(s: ForecastSeries) {
  return s.points.reduce((a, b) => (b.balance < a.balance ? b : a), s.points[0]);
}

export function _debugKinds(m: Model) {
  return sum(m.transactions.map((t) => (kindOf(m, t.categoryId) ? 1 : 0)));
}
