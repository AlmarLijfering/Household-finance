import { useEffect, useState } from 'react';
import { useModel } from '../lib/useModel';
import { useSyncStatus } from '../lib/useSync';
import { closeConflicts, conflictGroup, dismissConflict, keepTheirs, sameRecord, type Conflict } from '../lib/sync/sync';
import type { Model } from '../lib/calc/model';
import { fmtDate, fmtMoney, monthLabel } from '../lib/util';
import { Modal, useToast } from './ui';

const TABLE_LABEL: Record<string, string> = {
  transactions: 'Transaction',
  budgetLines: 'Budget line',
  accounts: 'Account',
  groups: 'Category group',
  categories: 'Category',
  recurring: 'Recurring item',
  yearlyItems: 'Yearly item',
  yearlyFunds: 'Yearly fund',
  planned: 'Planned entry',
  scenarios: 'Scenario',
  monthPlans: 'Budget month',
  fxRates: 'Exchange rate',
  settings: 'Household settings'
};

const FIELD_LABEL: Record<string, string> = {
  accountId: 'account', toAccountId: 'to account', categoryId: 'category', budgetMonth: 'budget month', splits: 'split lines', memo: 'memo',
  payee: 'payee', amount: 'amount', date: 'date', name: 'name', note: 'note', estimate: 'estimate', baseline: 'baseline', closed: 'closed',
  estimated: 'estimate', actualOverride: 'actual', dueDate: 'due date', nextDate: 'next date', endDate: 'end date', paid: 'paid', active: 'active',
  statementBalance: 'bank balance', statementDate: 'bank date', openingBalance: 'opening balance', excludedAmount: 'amount left out of budgeting', excludedFrom: 'left out from month', archived: 'archived', monthlyContribution: 'monthly contribution',
  startDate: 'start date', startBaseline: 'starting baseline', startEstimate: 'starting estimate', review: 'review', comparison: 'saved projection', rate: 'rate', status: 'status', sort: 'position in the list'
};
const HIDDEN = new Set(['id', 'updatedAt', 'createdAt', 'transferId', 'transferAccountId']);

function describe(m: Model, table: string, rec: any): string {
  if (!rec) return 'deleted';
  const amount = [rec.amount, rec.estimate, rec.estimated].find((x) => typeof x === 'number');
  const name = rec.name ?? rec.payee ?? rec.label ?? rec.memo ?? (table === 'budgetLines' ? m.categoryById.get(rec.categoryId)?.name : table === 'monthPlans' ? monthLabel(rec.id) : table === 'fxRates' ? rec.currency : undefined);
  return [rec.date ? fmtDate(rec.date, true) : table === 'budgetLines' ? monthLabel(rec.month) : '', name, amount != null ? fmtMoney(amount) : ''].filter(Boolean).join(' · ') || 'changed';
}

/** What differs between the two versions, in words: "category (yours: Food, other: Clothes), memo". */
function differences(m: Model, mine: any, theirs: any): string[] {
  if (!mine || !theirs) return [];
  const show = (k: string, v: any) =>
    k === 'categoryId' ? (v ? m.categoryById.get(v)?.name : 'none') : k === 'accountId' || k === 'toAccountId' ? m.accountById.get(v)?.name : k === 'budgetMonth' ? (v ? monthLabel(v) : 'from the date') : k === 'status' ? v : typeof v === 'boolean' ? (v ? 'yes' : 'no') : undefined;
  return Array.from(new Set([...Object.keys(mine), ...Object.keys(theirs)]))
    .filter((k) => !HIDDEN.has(k) && !sameRecord({ v: mine[k] }, { v: theirs[k] }))
    .map((k) => {
      const a = show(k, mine[k]);
      const b = show(k, theirs[k]);
      return (FIELD_LABEL[k] ?? 'other details') + (a && b ? ` (yours: ${a}, other: ${b})` : '');
    });
}

const OPEN = 'pfm.review-conflicts';
export const openConflictReview = () => window.dispatchEvent(new Event(OPEN));

/** Records changed here and on another device: someone decides which version stays. */
export function ConflictReview() {
  const s = useSyncStatus();
  const m = useModel();
  const toast = useToast();
  const [later, setLater] = useState(false);
  const n = s.conflicts.length;
  useEffect(() => setLater(false), [n]); // something new (or decided): show the list again
  useEffect(() => {
    const h = () => setLater(false);
    window.addEventListener(OPEN, h);
    return () => window.removeEventListener(OPEN, h);
  }, []);
  if (!n || later) return null;
  const run = (f: () => Promise<void>) => f().catch((e) => toast(String(e?.message ?? e)));
  // a transfer is one decision: show its outgoing side
  const amount = (c: Conflict) => (c.op.record as any)?.amount ?? (c.remote as any)?.amount ?? 0;
  const rows = s.conflicts.filter((c) => {
    const g = [...conflictGroup(c, s.conflicts)].sort((a, b) => amount(a) - amount(b));
    return g[0] === c;
  });
  return (
    <Modal
      title="Review overlapping changes"
      onClose={() => setLater(true)}
      wide
      footer={
        <>
          <button className="btn" onClick={() => setLater(true)}>Decide later</button>
          <span className="spacer" />
          <button className="btn primary" onClick={() => run(() => closeConflicts(s.conflicts))}>Keep all my changes</button>
        </>
      }
    >
      <p className="muted" style={{ marginBottom: 12 }}>
        These records were changed here and on another device. Your version is in use for now. Choose which one to keep.
      </p>
      <div className="list">
        {rows.map((c) => {
          const mine = c.op.kind === 'delete' ? null : c.op.record;
          const diff = Array.from(new Set(conflictGroup(c, s.conflicts).flatMap((x) => differences(m, x.op.kind === 'delete' ? null : x.op.record, x.remote)))).join(', ');
          return (
            <div className="list-row" key={c.op.table + c.op.key}>
              <div className="grow">
                <div className="title">{c.transferId ? 'Transfer' : TABLE_LABEL[c.op.table] ?? 'Record'}</div>
                <div className="meta">Yours: {describe(m, c.op.table, mine)}</div>
                <div className="meta">Other device: {describe(m, c.op.table, c.remote)}</div>
                {diff ? <div className="meta">Different: {diff}</div> : null}
              </div>
              <button className="btn sm" onClick={() => run(() => dismissConflict(c))}>Keep mine</button>
              <button className="btn sm" onClick={() => run(() => keepTheirs(c))}>Keep theirs</button>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
