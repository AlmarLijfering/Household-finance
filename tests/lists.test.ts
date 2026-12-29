import { describe, it, expect } from 'vitest';
import { accountBalance, buildModel, DEFAULT_SETTINGS, missingRates, otherAccount } from '../src/lib/calc/model';
import { yearlyPlan, yearlyView } from '../src/lib/calc/yearly';
import { parseAmount } from '../src/lib/util';
import { fitsType } from '../src/components/TxEditor';

const base = (over: any = {}) =>
  buildModel({ settings: DEFAULT_SETTINGS, accounts: [], groups: [], categories: [], transactions: [], budgetLines: [], recurring: [], planned: [], scenarios: [], yearlyItems: [], yearlyFunds: [], fxRates: [], reconciliations: [], importBatches: [], ...over });
const acc = (id: string, sort: number, over: any = {}) => ({ id, code: id, name: id, type: 'current', currency: 'RON', openingBalance: 0, openingDate: '2026-01-01', sort, updatedAt: '', ...over });

describe('transfer accounts', () => {
  const m = base({ accounts: [acc('brd', 0), acc('cash', 1), acc('old', 2, { archived: true }), acc('yearly', 3, { type: 'reserve' })] });
  it('keeps the chosen To account when it differs from the From account', () => {
    expect(otherAccount(m, 'yearly', 'brd')).toBe('brd');
  });
  it('never returns the From account, so the form can always be saved', () => {
    // From changed to the account that was in To: falls back to another open account
    expect(otherAccount(m, 'brd', 'brd')).toBe('cash');
    expect(otherAccount(m, 'brd', undefined)).toBe('cash');
    expect(otherAccount(m, 'brd', 'gone')).toBe('cash');
  });
  it('skips archived accounts unless the transfer already goes there', () => {
    expect(otherAccount(m, 'brd', 'old')).toBe('cash');
    expect(otherAccount(m, 'brd', 'old', 'old')).toBe('old');
  });
});

describe('account balance today', () => {
  it('leaves out bookings dated after today', () => {
    const tx = (id: string, date: string, amount: number) => ({ id, accountId: 'y', date, amount, categoryId: null, status: 'cleared', createdAt: date, updatedAt: '' });
    const m = base({ accounts: [acc('y', 0, { type: 'reserve', openingBalance: 349900 })], transactions: [tx('a', '2026-11-30', -113000), tx('b', '2026-12-01', 15000), tx('c', '2026-12-05', -25400)] });
    expect(accountBalance(m, 'y', '2026-12-01')).toBe(251900);
    expect(accountBalance(m, 'y')).toBe(226500); // everything, the later Vignet included
  });
});

describe('yearly expenses list', () => {
  const g = { id: 'ye', code: 'YE', name: 'Yearly expenses', kind: 'expense', sort: 5, updatedAt: '' };
  const cat = (id: string, name: string, section?: string) => ({ id, code: id.toUpperCase(), name, groupId: 'ye', section, sort: 1, updatedAt: '' });
  const item = (id: string, name: string, categoryId: string, dueDate: string, paid = false) => ({ id, year: 2026, name, categoryId, estimated: 10000, dueDate, paid, updatedAt: '' });
  const withSubs = base({
    groups: [g],
    categories: [cat('vig', 'Ro Vignet', 'Car'), cat('itp', 'ITP', 'Car'), cat('xm', 'Xmass', 'Presents'), cat('smug', 'SmugMug')],
    yearlyItems: [item('1', 'Ro Vignet', 'vig', '2026-12-05'), item('2', 'ITP', 'itp', '2026-03-10', true), item('3', 'Xmass', 'xm', '2026-12-20'), item('4', 'SmugMug', 'smug', '2026-11-30')]
  });
  const rows = yearlyPlan(withSubs, 2026, '2026-12-01').rows;
  const names = (v: ReturnType<typeof yearlyView>) => v.map((g) => [g.sub, g.rows.map((r) => r.item.name)]);

  it('sorts by due date in one list', () => {
    expect(names(yearlyView(withSubs, rows, { sort: 'date', openOnly: false }))).toEqual([[null, ['ITP', 'SmugMug', 'Ro Vignet', 'Xmass']]]);
  });
  it('sorts by sub category, then by due date, items without one last', () => {
    expect(names(yearlyView(withSubs, rows, { sort: 'category', openOnly: false }))).toEqual([
      ['Car', ['ITP', 'Ro Vignet']],
      ['Presents', ['Xmass']],
      ['', ['SmugMug']]
    ]);
  });
  it('can put the newest due date first, also inside each sub category', () => {
    expect(names(yearlyView(withSubs, rows, { sort: 'date', openOnly: false, dir: 'desc' }))).toEqual([[null, ['Xmass', 'Ro Vignet', 'SmugMug', 'ITP']]]);
    expect(names(yearlyView(withSubs, rows, { sort: 'category', openOnly: false, dir: 'desc' }))).toEqual([
      ['Car', ['Ro Vignet', 'ITP']],
      ['Presents', ['Xmass']],
      ['', ['SmugMug']]
    ]);
  });
  it('shows only what is still open or overdue', () => {
    expect(names(yearlyView(withSubs, rows, { sort: 'category', openOnly: true }))).toEqual([
      ['Car', ['Ro Vignet']],
      ['Presents', ['Xmass']],
      ['', ['SmugMug']]
    ]);
    const open = yearlyView(withSubs, rows, { sort: 'date', openOnly: true })[0].rows;
    expect(open.map((r) => [r.item.name, r.status])).toEqual([
      ['SmugMug', 'overdue'],
      ['Ro Vignet', 'due-soon'],
      ['Xmass', 'due-soon']
    ]);
  });
  it('without sub categories, sorts by category name then date', () => {
    const plain = base({ groups: [g], categories: [cat('b', 'Bike service'), cat('a', 'Anniversary')], yearlyItems: [item('1', 'Bike service', 'b', '2026-02-01'), item('2', 'Anniversary', 'a', '2026-09-01')] });
    const r = yearlyPlan(plain, 2026, '2026-12-01').rows;
    expect(names(yearlyView(plain, r, { sort: 'category', openOnly: false }))).toEqual([[null, ['Anniversary', 'Bike service']]]);
  });
});

describe('typed amounts', () => {
  it('reads thousands separators in both notations', () => {
    expect(parseAmount('1,500')).toBe(150000);
    expect(parseAmount('1.500')).toBe(150000);
    expect(parseAmount('-2.000 lei')).toBe(-200000);
    expect(parseAmount('1,234,567')).toBe(123456700);
    expect(parseAmount('1.234.567')).toBe(123456700);
    expect(parseAmount('1.234.567,89')).toBe(123456789);
  });
  it('still reads decimals', () => {
    expect(parseAmount('1,5')).toBe(150);
    expect(parseAmount('12.50')).toBe(1250);
    expect(parseAmount('0.500')).toBe(50);
    expect(parseAmount('1500.00')).toBe(150000);
  });
  it('refuses text that is not an amount', () => {
    for (const s of ['abc', '-', '1,23,4', '1.2.3']) expect(parseAmount(s)).toBeNull();
  });
});

describe('categories per transaction type', () => {
  it('keeps cost categories out of money in and income out of money out', () => {
    expect(fitsType('income', 'expense')).toBe(false);
    expect(fitsType('income', 'income')).toBe(true);
    expect(fitsType('expense', 'income')).toBe(false);
    expect(fitsType('expense', 'reservation')).toBe(true);
    expect(fitsType('transfer', 'expense')).toBe(false);
    expect(fitsType('transfer', 'reservation')).toBe(true);
  });
});

describe('missing exchange rates', () => {
  const eur = acc('eur', 1, { currency: 'EUR' });
  const rate = { id: 'EUR:2026-01-01', currency: 'EUR', date: '2026-01-01', rate: 5, updatedAt: '' };
  it('names currencies in use without a rate', () => {
    expect(missingRates(base({ accounts: [acc('brd', 0), eur] }))).toEqual(['EUR']);
    expect(missingRates(base({ accounts: [acc('brd', 0), eur], fxRates: [rate] }))).toEqual([]);
    expect(missingRates(base({ accounts: [acc('brd', 0), { ...eur, archived: true }] }))).toEqual([]);
  });
});
