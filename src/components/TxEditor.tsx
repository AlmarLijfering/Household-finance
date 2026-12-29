import { useMemo, useState } from 'react';
import { commit } from '../lib/db';
import type { Split, Transaction, ID } from '../lib/types';
import { useModel } from '../lib/useModel';
import { nowIso, today, uid, fmtMoney, sum, addDays, fmtDate, daysBetween } from '../lib/util';
import { AmountInput, Field, Icon, Modal, Seg, useToast, Money } from './ui';
import { categoryAllowed, categoryActiveOn, hasRate, kindOf, moveTarget, otherAccount, rateFor, type Model } from '../lib/calc/model';
import { CategoryForm } from './CategoryForm';
import { prepareBooking, budgetMonthOf, draftFor, isRecurringActive, signedAmount } from '../lib/calc/recurring';
import { BudgetDatePicker } from './BudgetDatePicker';
import { lastBookableMonth, monthOfDate } from '../lib/calc/period';
import { isClosedMonth } from '../lib/calc/yearclose';
import { monthLabel, shiftMonth } from '../lib/util';

export interface TxDraft {
  id?: ID; // edit existing
  accountId?: ID;
  kind?: 'expense' | 'income' | 'transfer';
  date?: string;
  amount?: number;
  categoryId?: ID | null;
  payee?: string;
  memo?: string;
  toAccountId?: ID;
  recurringId?: ID; // posting a bill/income: the schedule advances when saved
  pickBill?: boolean; // open on the list of due bills
  dueDate?: string; // which due date of the bill this pays (default: its next date)
  budgetMonth?: string; // count it for this budget month
}

/** Whether a category of this group kind can be chosen for money out, money in or a transfer. */
export function fitsType(type: 'expense' | 'income' | 'transfer', groupKind: string | null): boolean {
  if (type === 'income') return groupKind === 'income' || groupKind === 'opening';
  if (type === 'transfer') return groupKind === 'reservation' || groupKind === 'transfer';
  return groupKind !== 'income' && groupKind !== 'opening';
}

/**
 * Categories for a dropdown, split the way the budget is: per group, and within a group per
 * budget section (Planned costs · Bucharest, Planned costs · Floresti…) when it has several.
 */
export function categoryBlocks(m: Model, keep: (c: Model['categories'][number]) => boolean) {
  const out: Array<{ key: string; label: string; groupId: string; section: string | null; cats: Model['categories'] }> = [];
  for (const g of m.groups) {
    const cats = m.categories.filter((c) => c.groupId === g.id && keep(c));
    if (!cats.length) continue;
    const sections = Array.from(new Set(cats.map((c) => c.section ?? '')));
    if (sections.length <= 1) {
      out.push({ key: g.id, label: g.name, groupId: g.id, section: null, cats });
      continue;
    }
    for (const sec of sections)
      out.push({ key: `${g.id}:${sec}`, label: sec ? `${g.name} · ${sec}` : g.name, groupId: g.id, section: sec, cats: cats.filter((c) => (c.section ?? '') === sec) });
  }
  return out;
}

export function CategorySelect({ value, onChange, m, filter, allowEmpty = true, id, ariaLabel, accountId, allowNew = true, date, showEnded, emptyLabel, exclude }: { exclude?: Set<string>; emptyLabel?: string; value: ID | null; onChange: (v: ID | null) => void; m: Model; filter?: (kind: string) => boolean; allowEmpty?: boolean; id?: string; ariaLabel?: string; accountId?: ID; allowNew?: boolean; date?: string; showEnded?: boolean }) {
  const [creating, setCreating] = useState(false);
  const account = accountId ? m.accountById.get(accountId) : undefined;
  const on = date ?? today();
  // ended categories are only offered for dates up to their end (filters can show them all)
  // the chosen category is always listed, so the form never shows "No category" while it holds one
  const visible = (c: Model['categories'][number]) =>
    c.id === value ||
    (!c.archived && !exclude?.has(c.id) && categoryAllowed(c, account) && (showEnded || categoryActiveOn(c, on)) && (!filter || filter(m.groupById.get(c.groupId)?.kind ?? '')));
  const firstGroup = m.groups.find((g) => !filter || filter(g.kind));
  return (
    <>
    <select
      id={id}
      aria-label={ariaLabel}
      className="input"
      value={value ?? ''}
      onChange={(e) => (e.target.value === '__new' ? setCreating(true) : onChange(e.target.value || null))}
    >
      {allowEmpty ? <option value="">{emptyLabel ?? '— No category —'}</option> : null}
      {categoryBlocks(m, visible).map((b) => (
        <optgroup key={b.key} label={b.label}>
          {b.cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.archived ? ' (archived)' : ''}
              {!categoryActiveOn(c, on) ? ` (ended ${c.activeUntil})` : ''}
            </option>
          ))}
        </optgroup>
      ))}
      {allowNew ? <option value="__new">+ New category…</option> : null}
    </select>
    {creating ? <CategoryForm defaultGroupCode={firstGroup?.code} onClose={() => setCreating(false)} onSaved={(c) => onChange(c.id)} /> : null}
    </>
  );
}

export function AccountSelect({ value, onChange, m, exclude, ariaLabel }: { value: ID; onChange: (v: ID) => void; m: Model; exclude?: ID; ariaLabel?: string }) {
  const groups: Array<[string, (t: string) => boolean]> = [
    ['Everyday', (t) => t === 'current' || t === 'cash'],
    ['Reserves & savings', (t) => t === 'reserve' || t === 'savings']
  ];
  const listed = (a: Model['accounts'][number]) => (!a.archived || a.id === value) && a.id !== exclude;
  // Never show an account the form doesn't actually hold: a browser shows the first option when the
  // value isn't in the list, which looks chosen while the form still has nothing (or the excluded one).
  const known = !!value && m.accounts.some((a) => a.id === value && listed(a));
  return (
    <select className="input" aria-label={ariaLabel} value={known ? value : ''} onChange={(e) => e.target.value && onChange(e.target.value)}>
      {!known ? (
        <option value="" disabled>
          Choose an account…
        </option>
      ) : null}
      {groups.map(([label, f]) => (
        <optgroup key={label} label={label}>
          {m.accounts
            .filter((a) => listed(a) && f(a.type))
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.currency !== m.settings.baseCurrency ? ` (${a.currency})` : ''}
                {a.archived ? ' (archived)' : ''}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Bills and subscriptions that are overdue or due within the next days, soonest first. */
export function billsDue(m: Model, on: string, days = 10) {
  const until = addDays(on, days);
  return m.recurring
    .filter((r) => (r.kind === 'bill' || r.kind === 'subscription') && !r.scenarioId && isRecurringActive(r, on) && r.nextDate <= until)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name));
}

function BillPicker({ m, onPick }: { m: Model; onPick: (d: TxDraft) => void }) {
  const now = today();
  const bills = useMemo(() => billsDue(m, now), [m, now]);
  if (!bills.length) return <div className="empty small" style={{ padding: '24px 12px' }}>No bills or subscriptions are overdue or due in the next 10 days.</div>;
  return (
    <div className="bill-pick-list">
      <div className="bill-pick-head">Overdue or due in the next 10 days. Pick one to fill in the payment.</div>
      {bills.map((r) => {
        const late = daysBetween(r.nextDate, now);
        return (
          <button key={r.id} type="button" className="bill-pick-item" onClick={() => onPick(draftFor(r, now))}>
            <span className="bill-pick-name">
              {r.name}
              <span className="bill-pick-acc">{m.accountById.get(r.accountId)?.name}</span>
            </span>
            <span className={late > 0 ? 'bill-pick-when late' : 'bill-pick-when'}>
              {late > 0 ? `${late} day${late === 1 ? '' : 's'} late` : late === 0 ? 'due today' : `due ${fmtDate(r.nextDate)}`}
            </span>
            <Money v={signedAmount(r)} />
          </button>
        );
      })}
    </div>
  );
}

export function TxEditor({ draft, onClose, onReplace }: { draft: TxDraft; onClose: () => void; onReplace?: (d: TxDraft) => void }) {
  const m = useModel();
  const toast = useToast();
  const existing = draft.id ? m.transactions.find((t) => t.id === draft.id) : undefined;
  const pair = existing?.transferId ? m.transactions.find((t) => t.transferId === existing.transferId && t.id !== existing.id) : undefined;
  const outSide = existing && pair ? (existing.amount < 0 ? existing : pair) : undefined;
  const inSide = existing && pair ? (existing.amount < 0 ? pair : existing) : undefined;

  const defaultAcc = draft.accountId ?? m.settings.defaultAccountId ?? m.accounts.find((a) => !a.archived && a.type === 'current')?.id ?? m.accounts[0]?.id ?? '';
  // a new booking on a reservation/savings category that moves money starts as a transfer to that account
  const draftTarget = !existing && (draft.kind ?? 'expense') === 'expense' ? moveTarget(m, draft.categoryId) : undefined;
  const [kind, setKind] = useState<'expense' | 'income' | 'transfer'>(existing ? (pair ? 'transfer' : existing.amount >= 0 ? 'income' : 'expense') : draftTarget ? 'transfer' : draft.kind ?? 'expense');
  const [accountId, setAccountId] = useState<ID>(outSide?.accountId ?? existing?.accountId ?? defaultAcc);
  const [toAccountId, setToAccountId] = useState<ID>(inSide?.accountId ?? draft.toAccountId ?? draftTarget?.id ?? m.accounts.find((a) => a.id !== defaultAcc && !a.archived)?.id ?? '');
  const [autoTransfer, setAutoTransfer] = useState<string | null>(draftTarget ? draftTarget.name : null);
  const rec = draft.recurringId ? m.recurring.find((r) => r.id === draft.recurringId) : undefined;
  const canPickBill = !existing && !!onReplace;
  const [billMode, setBillMode] = useState(canPickBill && !!draft.pickBill);
  const [date, setDate] = useState(existing?.date ?? draft.date ?? today());
  const [amount, setAmount] = useState(Math.abs(existing?.amount ?? draft.amount ?? 0));
  const [payee, setPayee] = useState(existing?.payee ?? draft.payee ?? '');
  const [memo, setMemo] = useState(existing?.memo ?? draft.memo ?? '');
  // bills/income meant for next month (e.g. a salary advance) start out counted for the next budget month
  const [budgetMonth, setBudgetMonth] = useState<string>(
    (outSide ?? existing)?.budgetMonth ?? draft.budgetMonth ?? (!existing && rec?.countsFor === 'next' ? budgetMonthOf(m, rec, draft.dueDate ?? rec.nextDate) : '')
  );
  const [monthTouched, setMonthTouched] = useState(false);
  const [categoryId, setCategoryId] = useState<ID | null>((outSide ?? existing)?.categoryId ?? draft.categoryId ?? null);
  const [allSplits, setSplits] = useState<Split[]>(existing?.splits?.map((s) => ({ ...s, amount: Math.abs(s.amount) })) ?? []);
  const splits = kind === 'transfer' ? [] : allSplits; // a transfer has one category, never split lines
  // Clearing and reconciliation are not used: the status is kept only for older data.
  const cleared = existing ? existing.status !== 'uncleared' : true;
  const reconciled = false;

  const payees = useMemo(() => {
    const map = new Map<string, ID | null>();
    for (const t of [...m.transactions].sort((a, b) => a.date.localeCompare(b.date))) if (t.payee && !t.transferId) map.set(t.payee, t.categoryId);
    return map;
  }, [m.transactions]);

  // the To account actually used: never the From account (picking the To account as From swaps them)
  const toId = otherAccount(m, accountId, toAccountId, inSide?.accountId);
  function pickFrom(v: ID) {
    if (v === toId) setToAccountId(accountId);
    setAccountId(v);
  }

  const splitTotal = sum(splits.map((s) => s.amount));
  const splitLeft = amount - splitTotal;
  const acc = m.accountById.get(accountId);
  const dateMonth = monthOfDate(m, date);
  const effMonth = budgetMonth || dateMonth;
  const maxMonth = lastBookableMonth(m);
  const tooEarly = effMonth > maxMonth;
  const inClosed = isClosedMonth(m, effMonth);
  const monthOptions = [shiftMonth(dateMonth, -1), dateMonth, shiftMonth(dateMonth, 1)].filter((x) => x <= maxMonth && !isClosedMonth(m, x));
  const endedCats = (splits.length ? splits.map((s) => s.categoryId) : [categoryId])
    .map((id) => (id ? m.categoryById.get(id) : undefined))
    .filter((c) => c && !categoryActiveOn(c, date)) as Array<{ name: string; activeUntil?: string }>;
  // the receiving amount is stored when saving, so without a rate it would be wrong for good
  const toCur = kind === 'transfer' ? m.accountById.get(toId)?.currency : undefined;
  const noRate = acc && toCur && toCur !== acc.currency ? [acc.currency, toCur].filter((c) => !hasRate(m, c)) : [];
  const valid = !noRate.length && !endedCats.length && !tooEarly && !inClosed && amount > 0 && accountId && (kind !== 'transfer' || (toId && toId !== accountId)) && (!splits.length || splitLeft === 0);

  /** Another type: categories that do not fit it are cleared, not kept out of sight. */
  function pickKind(k: 'expense' | 'income' | 'transfer') {
    setAutoTransfer(null);
    if (k === kind) return;
    setKind(k);
    if (categoryId && !fitsType(k, kindOf(m, categoryId))) setCategoryId(null);
    if (k !== 'transfer') setSplits(allSplits.map((s) => (s.categoryId && !fitsType(k, kindOf(m, s.categoryId)) ? { ...s, categoryId: null } : s)));
  }
  function pickCategory(id: ID | null) {
    setCategoryId(id);
    const target = moveTarget(m, id);
    if (target && target.id !== accountId && (kind === 'expense' || kind === 'transfer')) {
      setKind('transfer');
      setToAccountId(target.id);
      setAutoTransfer(target.name);
    } else if (autoTransfer && kind === 'transfer' && !target) {
      // moved away from a category that made this a transfer: back to money out
      setKind('expense');
      setAutoTransfer(null);
    }
  }
  const splitMoves = kind !== 'transfer' ? splits.map((x) => moveTarget(m, x.categoryId) && m.categoryById.get(x.categoryId!)?.name).filter(Boolean) as string[] : [];

  async function save() {
    const at = nowIso();
    const sign = kind === 'income' ? 1 : -1;
    const status = reconciled ? 'reconciled' : cleared ? 'cleared' : 'uncleared';
    const changes: any[] = [];
    if (kind === 'transfer') {
      const transferId = existing?.transferId ?? uid();
      const base = { date, payee: payee || undefined, memo: memo || undefined, status, transferId, createdAt: existing?.createdAt ?? at, updatedAt: at } as const;
      const out: Transaction = { ...(outSide ?? ({} as Transaction)), ...base, id: outSide?.id ?? existing?.id ?? uid(), accountId, amount: -amount, categoryId, splits: undefined, transferAccountId: toId };
      const toAcc = m.accountById.get(toId);
      const inAmount = toAcc && acc && toAcc.currency !== acc.currency ? Math.round((amount * rateFor(m, acc.currency, date)) / rateFor(m, toAcc.currency, date)) : amount;
      const inn: Transaction = { ...(inSide ?? ({} as Transaction)), ...base, id: inSide?.id ?? uid(), accountId: toId, amount: inAmount, categoryId: null, splits: undefined, transferAccountId: accountId };
      // an ordinary transaction turned into a transfer keeps its id on the outgoing side
      changes.push({ table: 'transactions', put: out }, { table: 'transactions', put: inn });
    } else {
      if (pair) changes.push({ table: 'transactions', del: pair.id });
      const t: Transaction = {
        ...(existing ?? ({} as Transaction)),
        id: existing?.id ?? uid(),
        accountId,
        date,
        amount: sign * amount,
        payee: payee || undefined,
        memo: memo || undefined,
        categoryId: splits.length ? null : categoryId,
        splits: splits.length ? splits.map((s) => ({ ...s, amount: sign * s.amount })) : undefined,
        transferId: undefined,
        transferAccountId: undefined,
        status,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at
      };
      changes.push({ table: 'transactions', put: t });
    }
    if (rec)
      for (const c of changes)
        if (c.put && c.put.accountId === accountId) {
          c.put.recurringId = rec.id;
          c.put.billDue = draft.dueDate ?? rec.nextDate;
        }
    const updated = prepareBooking(m, changes.flatMap(c=>c.table==='transactions' && c.put ? [c.put] : []),
      budgetMonth, monthTouched, existing ? undefined : rec, draft.dueDate);
    if (updated) changes.push({table:'recurring',put:updated});
    await commit(changes, existing ? 'Edit transaction' : rec ? `Paid ${rec.name}` : 'Add transaction');
    toast(existing ? 'Transaction saved' : rec ? (updated ? `${rec.name} recorded — next due ${fmtDate(updated.nextDate)}` : `${rec.name} recorded`) : 'Transaction added');
    onClose();
  }

  async function remove() {
    const ids = [existing!.id, ...(pair ? [pair.id] : [])];
    const before = [existing!, ...(pair ? [pair] : [])];
    await commit(ids.map((id) => ({ table: 'transactions' as const, del: id })), 'Delete transaction');
    toast({ text: 'Transaction deleted', action: { label: 'Undo', run: () => commit(before.map((t) => ({ table: 'transactions' as const, put: t })), 'Undo delete') } });
    onClose();
  }

  const catFilter = (k: string) => fitsType(kind, k);

  return (
    <Modal
      title={existing ? 'Edit transaction' : rec ? `${rec.kind === 'income' ? 'Receive' : 'Pay'} ${rec.name}` : 'New transaction'}
      onClose={onClose}
      footer={
        <>
          {existing ? (
            <button className="btn danger" onClick={remove} disabled={reconciled}>
              <Icon name="trash" size={16} /> Delete
            </button>
          ) : null}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!valid || billMode} onClick={()=>save().catch(e=>toast(String(e)))}>
            {existing ? 'Save changes' : rec ? (rec.kind === 'income' ? 'Record income' : 'Record payment') : 'Add transaction'}
          </button>
        </>
      }
    >
      <div className="stack">
        <Seg
          ariaLabel="Type"
          value={billMode ? 'bill' : kind}
          onChange={(k) => {
            if (k === 'bill') return setBillMode(true);
            setBillMode(false);
            pickKind(k);
          }}
          options={[
            ['expense', 'Money out'],
            ['income', 'Money in'],
            ['transfer', 'Transfer'],
            ...(canPickBill ? ([['bill', 'Bill']] as Array<['bill', string]>) : [])
          ]}
        />
        {billMode ? <BillPicker m={m} onPick={onReplace!} /> : <>
        {rec ? <div className="notice info small">Check the amount and date before saving — this {rec.kind === 'income' ? 'income' : 'payment'} was due {fmtDate(draft.dueDate ?? rec.nextDate)}. {(draft.dueDate ?? rec.nextDate) >= rec.nextDate ? 'Saving records it and moves the schedule to the next date.' : 'Saving records it; the schedule stays as it is.'}{onReplace ? <> <button type="button" className="link-btn" onClick={() => onReplace({ pickBill: true })}>Pick another bill</button></> : null}</div> : null}
        {reconciled ? <div className="notice info">This transaction is part of a completed reconciliation. Amount and account are locked; you can still change the description and category.</div> : null}
        <div className="form-grid">
          <Field label={kind === 'transfer' ? 'From account' : 'Account'}>
            <AccountSelect m={m} value={accountId} onChange={pickFrom} />
          </Field>
          {kind === 'transfer' ? (
            <Field label="To account">
              <AccountSelect m={m} value={toId} onChange={setToAccountId} exclude={accountId} />
            </Field>
          ) : (
            <Field label="Date">
              <BudgetDatePicker m={m} value={date} onChange={setDate} />
            </Field>
          )}
          <Field label={`Amount${acc && acc.currency !== m.settings.baseCurrency ? ` (${acc.currency})` : ''}`}>
            <AmountInput live value={amount} onChange={setAmount} autoFocus={!existing} />
          </Field>
          {kind === 'transfer' ? (
            <Field label="Date">
              <BudgetDatePicker m={m} value={date} onChange={setDate} />
            </Field>
          ) : (
            <Field label={kind === 'income' ? 'From' : 'Payee'}>
              <input
                className="input"
                list="payees"
                value={payee}
                onChange={(e) => {
                  setPayee(e.target.value);
                  const c = payees.get(e.target.value);
                  if (c && !categoryId && fitsType(kind, kindOf(m, c))) setCategoryId(c);
                }}
                placeholder={kind === 'income' ? 'Employer, client…' : 'Shop, person…'}
              />
              <datalist id="payees">
                {[...payees.keys()].slice(-300).map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </Field>
          )}
          {!splits.length ? (
            <Field label={kind === 'transfer' ? 'Budget category (optional)' : 'Category'} className="full" help={kind === 'transfer' ? 'Use a reservation category when this transfer sets money aside, so it counts in the budget.' : undefined}>
              <CategorySelect m={m} value={categoryId} onChange={pickCategory} filter={catFilter} accountId={accountId} date={date} />
            </Field>
          ) : null}
        </div>
        {autoTransfer && kind === 'transfer' ? (
          <div className="notice info small">
            Saved as a transfer to <b>{autoTransfer}</b>: the money counts once as set aside, and {autoTransfer}’s balance goes up by the same amount.
          </div>
        ) : null}
        {splitMoves.length ? (
          <div className="notice small">
            Split lines stay one booking, so {splitMoves.join(', ')} will not move money to a reserve account. Book {splitMoves.length === 1 ? 'it' : 'them'} separately to move the money.
          </div>
        ) : null}

        {kind !== 'transfer' ? (
          <div className="panel" style={{ background: 'var(--paper)' }}>
            <div className="row">
              <Icon name="split" size={18} />
              <b>Split across categories</b>
              <span className="spacer" />
              <button
                className="btn sm"
                type="button"
                onClick={() =>
                  setSplits(splits.length ? [...splits, { id: uid(), categoryId: null, amount: Math.max(0, splitLeft) }] : [{ id: uid(), categoryId, amount }, { id: uid(), categoryId: null, amount: 0 }])
                }
              >
                <Icon name="plus" size={14} /> {splits.length ? 'Add line' : 'Split'}
              </button>
            </div>
            {splits.length ? (
              <div className="stack" style={{ marginTop: 12 }}>
                {splits.map((s, i) => (
                  <div className="split-row" key={s.id}>
                    <CategorySelect ariaLabel={`Split ${i + 1} category`} m={m} value={s.categoryId} onChange={(v) => setSplits(splits.map((x) => (x.id === s.id ? { ...x, categoryId: v } : x)))} filter={catFilter} accountId={accountId} date={date} />
                    <AmountInput live ariaLabel={`Split ${i + 1} amount`} value={s.amount} onChange={(v) => setSplits(splits.map((x) => (x.id === s.id ? { ...x, amount: v } : x)))} />
                    <button className="icon-btn" aria-label="Remove split line" onClick={() => setSplits(splits.filter((x) => x.id !== s.id))}>
                      <Icon name="x" size={16} />
                    </button>
                  </div>
                ))}
                <div className={splitLeft === 0 ? 'muted small' : 'small'} style={{ color: splitLeft === 0 ? undefined : 'var(--plum)' }}>
                  {splitLeft === 0 ? 'Splits add up to the total.' : `${fmtMoney(Math.abs(splitLeft))} ${splitLeft > 0 ? 'still to assign' : 'more than the total'}.`}
                </div>
              </div>
            ) : (
              <p className="muted small" style={{ marginTop: 4 }}>
                One payment covering several categories, e.g. a supermarket receipt with food and household items.
              </p>
            )}
          </div>
        ) : null}

        <div className="form-grid">
          <Field label="Counts for budget month" help={budgetMonth && budgetMonth !== dateMonth ? `Booked on ${date} but counted in ${monthLabel(budgetMonth)}: not in ${monthLabel(dateMonth)}'s budget or balance.` : 'Change this for money meant for another month, e.g. the salary advance for next month.'}>
            <select className="input" aria-label="Counts for budget month" value={budgetMonth && budgetMonth !== dateMonth ? budgetMonth : ''} onChange={(e) => { setBudgetMonth(e.target.value); setMonthTouched(true); }}>
              <option value="">{monthLabel(dateMonth)} (from the date)</option>
              {monthOptions.filter((x) => x !== dateMonth).map((x) => (
                <option key={x} value={x}>
                  {monthLabel(x)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Memo">
            <input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Optional note" />
          </Field>
        </div>

        {endedCats.length ? (
          <div className="notice bad small">
            {endedCats.map((c) => `“${c.name}” ended on ${c.activeUntil}`).join(', ')} — pick another category or an earlier date.
          </div>
        ) : null}
        {inClosed ? (
          <div className="notice bad small">
            {monthLabel(effMonth)} belongs to the closed year {effMonth.slice(0, 4)}. Pick a later date or budget month, or reopen the year under Years &amp; archive.
          </div>
        ) : null}
        {tooEarly ? (
          <div className="notice bad small">
            {monthLabel(effMonth)} is not open for booking yet. You can book up to {monthLabel(maxMonth)}; plan later months in the budget or the forecast instead.
          </div>
        ) : null}
        {noRate.length ? (
          <div className="notice bad small">
            There is no exchange rate for {noRate.join(' and ')} yet, so the receiving amount cannot be worked out. Add the rate under Settings → Household &amp; currency first.
          </div>
        ) : null}
        {kind === 'transfer' && acc && !noRate.length && m.accountById.get(toId)?.currency !== acc.currency ? (
          <div className="notice info small">
            Different currencies: the receiving side is converted at the rate for {date}. <Money v={amount} cur={acc.currency} />
          </div>
        ) : null}
        </>}
      </div>
    </Modal>
  );
}
