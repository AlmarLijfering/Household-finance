import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { accountBalance, buildModel, DEFAULT_SETTINGS, totalBase, withExcluded } from '../src/lib/calc/model';
import { computeMonth } from '../src/lib/calc/budget';
import { forecast } from '../src/lib/calc/forecast';
import { cashCalendar, fundingPlan, reviewMonth } from '../src/lib/calc/planning';
import { yearlyPlan } from '../src/lib/calc/yearly';
import { balanceHistory } from '../src/lib/calc/reports';
import { ModelCtx } from '../src/lib/useModel';
import { ToastProvider } from '../src/components/ui';
import { DrillProvider } from '../src/components/DrillDown';
import Accounts, { AccountForm } from '../src/pages/Accounts';
import Budget from '../src/pages/Budget';
import CashCalendar from '../src/pages/CashCalendar';
import Dashboard from '../src/pages/Dashboard';
import Forecast from '../src/pages/Forecast';
import { BankBalanceForm } from '../src/pages/Register';

const NOW = '2026-11';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-10T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

const plain: any = { id: 'a', code: 'CUR001', name: 'Example', currency: 'RON', type: 'current', openingBalance: 1200000, openingDate: '2026-01-01', sort: 0, updatedAt: '' };
const acc = withExcluded(plain, 800000, NOW); // 12,000 in the account, 4,000 counts
const model = (accounts: any[], extra: any = {}) => buildModel({
  settings: { ...DEFAULT_SETTINGS, budgetPeriods: 'calendar' }, accounts,
  groups: [{ id: 'g', code: 'PC', name: 'Costs', kind: 'expense', sort: 0, updatedAt: '' }],
  categories: [{ id: 'c', code: 'PC001', name: 'Cost', groupId: 'g', sort: 0, updatedAt: '' }],
  budgetLines: [{ id: 'b', month: NOW, categoryId: 'c', baseline: 100000, estimate: 100000, closed: false, sort: 0, updatedAt: '' }],
  transactions: [], recurring: [], planned: [], scenarios: [], yearlyItems: [], yearlyFunds: [], fxRates: [], reconciliations: [], importBatches: [], ...extra
});

it('only the counted part is used for budget, next month, forecast and cash flow', () => {
  const m = model([acc]);
  const mb = computeMonth(m, NOW);
  expect(mb.runway.available).toBe(400000);
  expect(mb.runway.free).toBe(300000);
  expect(computeMonth(m, '2026-12').start.carry).toBe(300000); // taken off once, not again next month
  expect(forecast(m, { months: 2, scope: 'spendable' }, null).points[0].balance).toBe(300000);
  expect(cashCalendar(m).opening).toBe(400000);
});

it('the real balance, totals and balance history stay complete', () => {
  const m = model([acc]);
  expect(accountBalance(m, 'a')).toBe(1200000);
  expect(totalBase(m, () => true, '2026-11-10')).toBe(1200000);
  expect(balanceHistory(m, { from: NOW, to: NOW })[0].total).toBe(1200000);
});

it('months before it was set keep their figures, and changing the amount keeps the start', () => {
  expect(computeMonth(model([acc]), '2026-10').start.balance).toBe(1200000);
  const later = withExcluded(acc, 500000, '2026-12');
  expect(later.excludedFrom).toBe(NOW);
  const off = withExcluded(later, 0, '2026-12');
  expect([off.excludedAmount, off.excludedFrom]).toEqual([undefined, undefined]);
});

it('a yearly fund counts only the part that is not left out', () => {
  const fund = { ...acc, type: 'reserve' };
  const m = model([fund], { yearlyFunds: [{ id: '2026', year: 2026, accountId: 'a', monthlyContribution: 0, updatedAt: '' }] });
  expect(yearlyPlan(m, 2026, '2026-11-10').fundBalance).toBe(400000);
  expect(fundingPlan(m, 2026).opening).toBe(400000);
});

it('converts foreign currency and skips accounts that are not open yet', () => {
  const fxRates = [{ id: 'EUR:1', date: '2026-01-01', currency: 'EUR', rate: 5, updatedAt: '' }];
  expect(computeMonth(model([{ ...acc, currency: 'EUR' }], { fxRates }), NOW).runway.available).toBe(2000000);
  const future = model([{ ...acc, openingDate: '2026-11-20' }]);
  expect(cashCalendar(future).opening).toBe(0);
  expect(cashCalendar(future).rows.find((r) => r.date === '2026-11-20')?.balance).toBe(400000);
});

it('the household review names the change', () => {
  const review = reviewMonth(model([plain]), NOW).approve('Reviewer');
  const r = reviewMonth(model([acc], { monthPlans: [{ id: NOW, review, updatedAt: '' }] }), NOW);
  expect(r.changes.map((c) => [c.key, c.delta])).toEqual([['excluded/a', -800000]]);
});

it.each([
  ['accounts', <Accounts />, '4,000.00</span> counts in budgeting'],
  ['account form', <AccountForm initial={acc} onClose={() => {}} />, 'Left out from'],
  ['bank balance form', <BankBalanceForm account={acc} onClose={() => {}} />, 'Not counted in budgeting'],
  ['budget', <Budget />, 'left out of budgeting'],
  ['dashboard', <Dashboard />, 'left out'],
  ['cash flow', <CashCalendar />, 'left out of budgeting'],
  ['forecast', <Forecast />, 'left out of budgeting']
] as const)('%s shows it', (_n, page, text) => {
  const html = renderToStaticMarkup(<StaticRouter location="/"><ToastProvider><ModelCtx.Provider value={model([acc])}><DrillProvider>{page}</DrillProvider></ModelCtx.Provider></ToastProvider></StaticRouter>);
  expect(html).toContain(text);
});
