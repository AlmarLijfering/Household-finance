import type { Account, ReviewSnapshot } from '../types';
import { addDays, addMonths, fmtDate, nowIso, sum, today } from '../util';
import { categoryLabel, countedBalance, excludedFor, isSpendable, toBase, txBase, type Model } from './model';
import { computeMonth } from './budget';
import { historyFor, isRecurringActive, upcoming } from './recurring';
import { annualDues, annualSchedule } from './yearly';
import { balanceOnBankDate } from './yearclose';
import { earmarkHints } from './earmark';
import { periodEnd, periodStart, txMonth } from './period';

export interface CashEvent {
  date: string;
  accountId: string;
  label: string;
  amount: number; // base currency
  kind: 'booking' | 'schedule' | 'plan' | 'annual';
  transfer: boolean;
  link: string;
  category?: string; // category name, or transfer/split description
}

export function cashCalendar(m: Model, accountId = '', start = today(), days = 35) {
  const end = addDays(start, days - 1);
  const accounts = m.accounts.filter(a => !a.archived && (accountId ? a.id === accountId : isSpendable(a)));
  const ids = new Set(accounts.map(a => a.id));
  const events: CashEvent[] = [];
  function add(event: CashEvent) {
    if (ids.has(event.accountId) && event.date >= start && event.date <= end) events.push(event);
  }
  const native = (a: Account, amount: number, date: string) => toBase(m, amount, a.currency, date);
  const opening = sum(accounts.map(a => native(a, countedBalance(m, a.id, start), start)));
  const buffer = sum(accounts.map(a => native(a, a.minimumBalance ?? 0, start)));
  for (const a of accounts) if (a.openingDate > start)
    add({date:a.openingDate, accountId:a.id, amount:native(a,a.openingBalance-(a.excludedAmount ?? 0),a.openingDate), kind:'booking', label:'Opening balance', transfer:true, link:'/accounts/'+a.id});
  for (const t of m.transactions) {
    if (t.date <= start) continue; // today's entries are already in the opening balance
    add({ date:t.date, accountId:t.accountId, amount:txBase(m,t), kind:'booking',
      label:t.payee || t.memo || (t.transferId ? 'Transfer' : 'Booked transaction'), transfer:!!t.transferId, link:'/accounts/'+t.accountId,
      category:t.splits?.length ? `Split · ${t.splits.length} categories` : t.transferId && !t.categoryId ? 'Transfer' : categoryLabel(m,t.categoryId) });
  }
  const annual=annualSchedule(m,start);
  for (const u of upcoming(m, start, end, false)) {
    if (annual.covered.has(u.rec.id+'|'+u.date)) continue;
    const r = u.rec;
    const a = m.accountById.get(r.accountId);
    if (!a || a.archived) continue;
    const amount = native(a, u.amount, u.date);
    const transfer = r.kind === 'transfer';
    const common = { date:u.date, kind:'schedule' as const, transfer, link:'/recurring',
      category:transfer && !r.categoryId ? 'Transfer' : categoryLabel(m,r.categoryId) };
    const dest = r.toAccountId ? m.accountById.get(r.toAccountId) : undefined;
    add({...common, accountId:a.id, amount, label:transfer ? `${r.name} → ${dest?.name ?? 'Transfer'}` : r.name});
    if (transfer && dest) add({...common, accountId:dest.id, amount:-amount, label:`${r.name} ← ${a.name}`});
  }
  for (const p of m.planned) {
    const a = m.accountById.get(p.accountId);
    if (p.scenarioId || !a) continue;
    add({date:p.date, accountId:a.id, amount:native(a,p.amount,p.date), kind:'plan', label:p.memo || 'Planned item', transfer:false, link:'/forecast', category:categoryLabel(m,p.categoryId)});
  }
  for (const fund of m.yearlyFunds) {
    if (!fund.accountId || !ids.has(fund.accountId)) continue;
    for (const {item,amount} of annual.dues) {
      if (item.year !== fund.year) continue;
      add({date:item.dueDate, accountId:fund.accountId, amount:-amount, kind:'annual', label:item.name, transfer:false, link:'/yearly', category:categoryLabel(m,item.categoryId)});
    }
  }
  let balance = opening;
  const rows = Array.from({length:days},(_,i) => {
    const date = addDays(start,i);
    const items = events.filter(e=>e.date === date);
    const incoming = sum(items.filter(e=>e.amount>0).map(e=>e.amount));
    const outgoing = -sum(items.filter(e=>e.amount<0).map(e=>e.amount));
    balance += incoming - outgoing;
    return { date, items, incoming, outgoing, balance, below:balance < buffer };
  });
  const payday = rows.find(row=>row.items.some(e=>!e.transfer && e.amount>0));
  const low = rows.filter(row=>!payday || row.date < payday.date)
    .reduce((a,b)=>b.balance<a.balance ? b : a, {date:start,balance:opening});
  // Lowest close over the whole window, whatever income comes in between.
  const low35 = rows.reduce((a,b)=>b.balance<a.balance ? b : a, {date:start,balance:opening});
  return { rows, opening, buffer, low, low35, payday:payday?.date, firstShort:rows.find(r=>r.below) };
}

/** Funding on the first day of each future month. This month's balance is already in hand. */
export function fundingPlan(m: Model, year: number, asOf = today(), override?: number, extraNow = 0) {
  const fund = m.yearlyFunds.find(f=>f.year===year);
  const account = fund?.accountId ? m.accountById.get(fund.accountId) : undefined;
  const opening = account ? toBase(m,countedBalance(m,account.id,asOf),account.currency,asOf) : 0;
  const configured = fund?.monthlyContribution ?? 0;
  const monthly = override ?? configured;
  const first = addMonths(asOf.slice(0,7)+'-01',1);
  const dates = Array.from({length:12},(_,i)=>`${year}-${String(i+1).padStart(2,'0')}-01`).filter(d=>d>=first);
  let cost = 0, required = 0, immediate = 0;
  const rows = annualDues(m,year,asOf).map(({item,amount})=>{
    cost += amount;
    const months = dates.filter(d=>d<=item.dueDate).length;
    const gap = Math.max(0,cost-opening-extraNow);
    if (!months) immediate = Math.max(immediate,gap);
    else required = Math.max(required, Math.ceil((gap-immediate)/months));
    return {item,amount,months,balance: opening + extraNow + months*monthly - cost};
  });
  return {account, opening, configured, monthly, required, immediate, rows,
    firstShort:rows.find(r=>r.balance<0), end:opening+extraNow+monthly*dates.length-cost, months:dates.length};
}

export function subscriptionWatch(m: Model, asOf=today()) {
  return m.recurring.filter(r=>r.kind==='subscription' && !r.scenarioId && isRecurringActive(r,asOf)).map(rec=>{
    const payments = historyFor(m.transactions,rec).filter(t=>t.amount<0 && !t.transferId && t.accountId===rec.accountId && t.date<=asOf &&
      (t.recurringId || (!rec.categoryId || rec.categoryId===t.categoryId)));
    const last = payments[0];
    const actual = last ? -last.amount : undefined;
    const difference = actual == null ? 0 : actual - rec.amount;
    const delta = Math.round(difference * ({weekly:52,monthly:12,quarterly:4,yearly:1}[rec.frequency]) / Math.max(1,rec.interval || 1));
    const change = !!last && !!difference && rec.ignoredPriceTx !== last.id;
    const deadline = [rec.cancelBy, rec.renewalDate].filter((d): d is string=>!!d).sort()[0];
    const soon = !!deadline && deadline<=addDays(asOf,30);
    return {rec,last,actual,change,delta,deadline,soon};
  }).sort((a,b)=>Number(b.change||b.soon)-Number(a.change||a.soon) || (a.deadline ?? 'z').localeCompare(b.deadline ?? 'z'));
}

export function reviewMonth(m:Model,month:string,asOf=today()) {
  const budget = computeMonth(m,month);
  const transactions = m.transactions.filter(t=>txMonth(m,t)===month);
  const hints = earmarkHints(m);
  const unclassified = transactions.filter(t=>!t.transferId && !t.categoryId && !t.splits?.length);
  const earmarks = transactions.filter(t=>hints.has(t.id));
  const differences = m.accounts.filter(a=>!a.archived && a.statementBalance!=null).map(a=>({
    account:a, difference:(balanceOnBankDate(m,a,a.statementDate ?? asOf) ?? a.statementBalance!)-a.statementBalance!
  })).filter(d=>d.difference!==0);
  const end = periodEnd(m,month);
  const unpaid = upcoming(m,periodStart(m,month),end,false).filter(u=>u.date<=asOf && u.rec.kind!=='income');
  const over = budget.lines.filter(r=>r.kind!=='income' && r.over>0);
  const missing = budget.unbudgeted.filter(u=>u.everyday && u.kind!=='income');
  const components: ReviewSnapshot['components'] = {};
  const add = (key:string,name:string,value:number,to:string) => {
    if (value) components[key]={name,value,to};
  };
  // Show both the posted payment and the released commitment, which can cancel out.
  const current = budget.start.when==='current' || budget.start.when==='past';
  if (current) {
    for (const a of m.accounts.filter(a=>isSpendable(a) && !a.archived && a.openingDate<=end)) {
      add('opening/'+a.id, a.name+' · opening amount',toBase(m,a.openingBalance,a.currency,end),'/accounts/'+a.id);
      add('excluded/'+a.id, a.name+' · left out of budgeting',-excludedFor(m,a,month),'/accounts/'+a.id);
    }
    for(const t of m.transactions) {
      const a=m.accountById.get(t.accountId);
      if(!a || a.archived || !isSpendable(a) || txMonth(m,t)>month) continue;
      const key = txMonth(m,t)===month ? 'tx/'+t.id : 'prior/'+a.id;
      const label = txMonth(m,t)===month ? (t.payee || t.memo || 'Booking')+' · '+fmtDate(t.date) : a.name+' · prior months';
      const value = (components[key]?.value ?? 0)+txBase(m,t);
      if(value) add(key,label,value,'/accounts/'+a.id);
      else delete components[key];
    }
  } else add('start','Starting amount',budget.start.balance,'/budget');
  for(const row of budget.lines) {
    const cat=m.categoryById.get(row.line.categoryId);
    if (cat && m.groupById.get(cat.groupId)?.code==='DIV') continue;
    add('line/'+row.line.id,(row.line.label || cat?.name || 'Budget')+' · remaining',row.remaining*(row.kind==='income'?1:-1),'/budget');
  }
  const residual=budget.runway.free-sum(Object.values(components).map(c=>c.value));
  add('other','Other balance adjustments',residual,'/budget');
  const plan=m.monthPlans.find(p=>p.id===month);
  const prior=plan?.review ?? plan?.comparison;
  const changes=[...new Set([...Object.keys(components),...Object.keys(prior?.components ?? {})])].map(key=>{
    const before=prior?.components[key], after=components[key];
    return {key,...(after || before!),delta:(after?.value ?? 0)-(before?.value ?? 0)};
  }).filter(c=>c.delta!==0).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  const inputs = [
    periodStart(m,month),end,budget.runway.free,
    ...transactions.map(t=>[t.id,t.updatedAt,t.amount,t.categoryId,t.budgetMonth]),
    ...budget.lines.map(r=>[r.line.id,r.line.updatedAt,r.actual,r.available,r.remaining]),
    ...differences.map(d=>[d.account.id,d.difference]),
    ...unpaid.map(u=>[u.rec.id,u.date,u.amount]),
    ...earmarks.map(t=>t.id)
  ];
  const signature=JSON.stringify(inputs.map(v=>JSON.stringify(v)).sort());
  const approved=!!plan?.review && plan.review.signature===signature && !changes.length;
  const approve=(by:string):ReviewSnapshot=>({by,approvedAt:nowIso(),projection:budget.runway.free,components,signature});
  return {budget,changes,approved,prior,signed:!!plan?.review,approve,differences,unclassified,earmarks,unpaid,over,missing};
}
