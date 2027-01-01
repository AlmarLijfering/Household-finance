import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useModel } from '../lib/useModel';
import { balancesByAccount, excludedInMonth, isReserve, isSpendable, toBase } from '../lib/calc/model';
import { balanceHistory, cashFlow, spendingByCategory } from '../lib/calc/reports';
import { upcoming, draftFor } from '../lib/calc/recurring';
import { useTxEditor } from '../App';
import { useDrill, DrillMoney } from '../components/DrillDown';
import { addDays, fmtDate, monthLabel, shiftMonth, today, sum, MONTHS, daysBetween } from '../lib/util';
import { currentBudgetMonth, period as budgetPeriod } from '../lib/calc/period';
import { CashFlowChart, HBars, TrendChart, SERIES } from '../components/charts';
import { Icon, Money, Seg } from '../components/ui';
import { ARCHIVE_YEAR } from '../lib/db';
import { cashCalendar, reviewMonth, subscriptionWatch } from '../lib/calc/planning';
import { txOrder, totalBase } from '../lib/calc/model';
import { MissingRates } from '../components/MissingRates';
import { txCategoryText } from '../components/TxTable';

type Period = '3' | '6' | '12' | 'ytd';

export default function Dashboard({planning = false}: {planning?: boolean}) {
  const m = useModel();

  const [period, setPeriod] = useState<Period>('6');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const month = currentBudgetMonth(m);
  const per = budgetPeriod(m, month);
  const review = useMemo(()=>reviewMonth(m,month),[m,month]);
  const flagged = review.earmarks.length;
  const mb = review.budget;
  const day = today();
  const excluded = excludedInMonth(m, isSpendable, month);
  const calendar = useMemo(()=>cashCalendar(m,'',day),[m,day]);
  const bank = totalBase(m,a=>a.type==='current',day);
  const recent = useMemo(()=>m.transactions.filter(t=>t.date<=day && !(t.transferId && t.amount>0))
    .sort((a,b)=>txOrder(b,a)).slice(0,7),[m,day]);
  const subscriptions = useMemo(()=>subscriptionWatch(m,day).filter(s=>s.change || s.soon),[m,day]);
  const exceptions = review.unclassified.length+review.earmarks.length+review.over.length+review.missing.length+review.differences.length+review.unpaid.length;
  const bufferAlerts = useMemo(()=>m.accounts.filter(a=>isSpendable(a) && !a.archived)
    .map(a=>({a,first:cashCalendar(m,a.id,day).firstShort})).filter(x=>x.first),[m,day]);
  const from = period === 'ytd' ? `${month.slice(0, 4)}-01` : shiftMonth(month, -(Number(period) - 1));
  const accountIds = accountFilter === 'all' ? undefined : accountFilter === 'everyday' ? m.accounts.filter(isSpendable).map((a) => a.id) : [accountFilter];
  const flow = useMemo(() => cashFlow(m, { from, to: month, accountIds }), [m, from, month, accountFilter]);
  const hist = useMemo(() => balanceHistory(m, { from, to: month }), [m, from, month]);
  const spend = useMemo(() => spendingByCategory(m, { from: month, to: month, accountIds }), [m, month, accountFilter]);
  const upcomingItems = useMemo(() => upcoming(m, today(), addDays(today(), 21)), [m]);
  const next = upcomingItems.slice(0, 8);
  const bal = balancesByAccount(m, today());
  const reserves = m.accounts.filter((a) => isReserve(a) && !a.archived);
  const thisMonth = flow[flow.length - 1];
  const budgetLeft = sum(mb.lines.filter((l) => l.kind === 'expense').map((l) => l.remaining));
  const budgetTotal = sum(mb.lines.filter((l) => l.kind === 'expense').map((l) => l.available));
  const reservesTotal = sum(reserves.map((a) => toBase(m, bal.get(a.id) ?? 0, a.currency, today())));
  const due = upcomingItems.filter(u => !u.overdue && u.date <= addDays(today(), 7) && u.amount < 0 && u.rec.kind !== 'transfer');
  const dueSoon = sum(due.map(u => toBase(m, -u.amount, m.accountById.get(u.rec.accountId)?.currency ?? m.settings.baseCurrency, u.date)));

  const openTx = useTxEditor();
  const drill = useDrill();
  const markPaid = (u: (typeof next)[number]) => openTx({...draftFor(u.rec, today()), dueDate:u.date, date:u.date<day?day:u.date});

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>{monthLabel(month)}</h1>
          <p className="sub">
            Day {daysBetween(per.start, today()) + 1} of {per.days} ({fmtDate(per.start)} – {fmtDate(per.end)}) · {mb.lines.length ? `${mb.lines.filter((l) => l.line.closed).length} of ${mb.lines.length} budget lines closed` : 'no budget for this month yet'}
          </p>
        </div>
        <nav className="hf-modes" aria-label="Overview mode">
          <Link to="/" aria-current={!planning?'page':undefined}>Everyday</Link>
          <Link to="/planning" aria-current={planning?'page':undefined}>Planning</Link>
        </nav>
      </div>

      <MissingRates m={m} />
      <section className="hf-hero">
        <div><span className="hf-label">Projected balance at month end</span>
          <div className="hf-figure"><Money v={mb.runway.free}/> <small>{m.settings.baseCurrency}</small></div>
          <Link to="/review">Explain balance changes →</Link></div>
        <div className="hf-math">
          <div><span>Available for this budget month{excluded ? <> · <Money v={excluded}/> left out</> : null}</span><Money v={mb.runway.available}/></div>
          <div><span>Income still expected</span><Money sign v={mb.runway.incomeToCome}/></div>
          <div><span>Still to pay or set aside</span><Money v={-mb.runway.costsToPay}/></div>
        </div>
      </section>
      {!mb.lines.length && <div className="notice">No budget yet. This projection includes bookings only. <Link to="/budget">Set up this month</Link></div>}
      <div className="hf-stats">
        <Link to="/accounts"><small>In the bank today</small><strong><Money v={bank}/></strong>Current accounts · excludes cash</Link>
        <Link to="/calendar"><small>Lowest cash in 35 days</small><strong><Money v={calendar.low35.balance}/></strong>
          on {fmtDate(calendar.low35.date)} · {calendar.payday ? <>before next income <Money v={calendar.low.balance}/></> : 'no income scheduled'}</Link>
        <Link to="/recurring" state={{due:true}}><small>Due in the next 7 days</small><strong><Money v={dueSoon}/></strong>{due.length} payments · bills and subscriptions</Link>
      </div>
      <nav className="hf-shortcuts" aria-label="Quick actions">
        {planning ? <><Link className="btn primary" to="/budget">Edit budget</Link>
          <Link className="btn" to="/forecast">Forecast scenarios</Link>
          <Link className="btn" to="/funding">Reserve planner</Link>
          <Link className="btn" to="/reports">Reports</Link></> :
          <>{!ARCHIVE_YEAR && <button className="btn primary" onClick={()=>openTx()}><Icon name="plus" size={16}/> Add transaction</button>}
            <Link className="btn" to="/calendar">Daily cash flow</Link>
            <Link className="btn" to="/subscriptions">Subscriptions</Link></>}
        <Link className="btn" to="/review">Household review</Link>
      </nav>
      {(exceptions>0 || bufferAlerts.length>0 || subscriptions.length>0 || (review.prior && !review.approved && (review.signed || review.changes.length>0))) &&
        <section className="hf-attention"><h3>Needs attention</h3>
          {bufferAlerts.map(({a,first})=><Link className="hf-row" key={a.id} to="/calendar" state={{accountId:a.id}}>
            <span>{a.name} · below minimum on {fmtDate(first!.date)}</span><b>View day →</b></Link>)}
          {!!exceptions && <Link className="hf-row" to="/review"><span>{exceptions} review items
            {flagged>0 ? ` · ${flagged} possible month changes`:''}{review.differences.length?` · ${review.differences.length} bank differences`:''}</span><b>Review →</b></Link>}
          {!!subscriptions.length && <Link className="hf-row" to="/subscriptions"><span>{subscriptions.length} subscriptions with a price change or deadline</span><b>Compare →</b></Link>}
          {review.prior && !review.approved && (review.signed || review.changes.length>0) && <Link className="hf-row" to="/review"><span>{review.signed?'Updated since sign-off':'Projection changed'} · <Money sign v={mb.runway.free-review.prior.projection}/></span><b>See changes →</b></Link>}
        </section>}

      {!planning ? <div className="hf-two">
        <div className="stack">
          <div className="section-head">
            <h2>Coming up</h2>
            <Link to="/recurring" className="small">
              All bills & income
            </Link>
          </div>
          {next.length ? (
            <div className="list">
              {next.map((u) => (
                <div className="list-row" key={u.rec.id + u.date}>
                  <div className="date-chip">
                    <b>{Number(u.date.slice(8, 10))}</b>
                    <span>{MONTHS[Number(u.date.slice(5, 7)) - 1]}</span>
                  </div>
                  <div className="grow">
                    <div className="title">{u.rec.name}</div>
                    <div className="meta">
                      {u.overdue ? <span className="badge bad">Overdue</span> : null} {m.accountById.get(u.rec.accountId)?.name}
                      {u.rec.kind === 'transfer' ? ` → ${m.accountById.get(u.rec.toAccountId!)?.name}` : ''}
                    </div>
                  </div>
                  <Money v={u.amount} tone={u.amount > 0} cur={m.accountById.get(u.rec.accountId)?.currency} />
                  <button className="btn sm" onClick={() => markPaid(u)} title={`Record ${u.rec.name} as ${u.rec.kind === 'income' ? 'received' : 'paid'}`}>
                    <Icon name="check" size={14} /> {u.rec.kind === 'income' ? 'Received' : 'Paid'}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty">
              <h3>Nothing due in the next three weeks</h3>
              <p>Add rent, subscriptions and salary under Bills & income to see them here before they happen.</p>
            </div>
          )}

        </div>
        <div className="stack">
          <div className="section-head"><h2>Recent transactions</h2><Link className="small" to="/transactions">View all</Link></div>
          <div className="list">
            {recent.map(t=><button type="button" className="hf-row hf-entry" key={t.id} onClick={()=>openTx({id:t.id})}>
              <div>{t.payee || t.memo || (t.transferId?'Transfer':'Transaction')}
                <small>{txCategoryText(m,t)} · {fmtDate(t.date)} · {m.accountById.get(t.accountId)?.name}{t.budgetMonth?' · for '+monthLabel(t.budgetMonth):''}</small>
              </div><Money v={t.amount} sign tone cur={m.accountById.get(t.accountId)?.currency}/>
            </button>)}
            {!recent.length && <p className="empty">No transactions recorded yet.</p>}
          </div>
        </div>
      </div> : <>
      <div className="hf-flex"><h2>Spending and trends</h2>
        <div className="actions">
          <select className="input" style={{ width: 'auto' }} value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} aria-label="Filter by account">
            <option value="all">All accounts</option>
            <option value="everyday">Everyday accounts</option>
            {m.accounts.filter((a) => !a.archived).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <Seg ariaLabel="Period" value={period} onChange={setPeriod} options={[['3', '3 mo'], ['6', '6 mo'], ['12', '12 mo'], ['ytd', 'This year']]} />
        </div>
      </div>
      <p className="small muted">Account selection applies to net cash flow, cash flow history and top spending. The date range applies to both history charts.</p>
      <div className="kpis section" style={{ marginTop: 'var(--s5)' }}>
        <div>
          <div className="k-label">Net cash flow so far</div>
          <div className="k-val">
            <Money v={thisMonth?.net ?? 0} sign />
          </div>
          <div className="small muted">
            in <DrillMoney v={thisMonth?.income ?? 0} f={{ title: `Income · ${monthLabel(month)}`, from: month, type: 'income', accountIds }} /> · set aside{' '}
            <DrillMoney v={thisMonth?.reserved ?? 0} f={{ title: `Reservations & savings · ${monthLabel(month)}`, from: month, type: 'reserved', accountIds }} /> · spent{' '}
            <DrillMoney v={thisMonth?.spending ?? 0} f={{ title: `Spending · ${monthLabel(month)}`, from: month, type: 'spending', accountIds }} />
          </div>
        </div>
        <div>
          <div className="k-label">Budget left to spend</div>
          <div className="k-val">
            <Money v={budgetLeft} />
          </div>
          <div className="small muted">of <Money v={budgetTotal} /> planned costs</div>
        </div>
        <div>
          <div className="k-label">Reserve funds</div>
          <div className="k-val">
            <Money v={reservesTotal} />
          </div>
          <div className="small muted">{reserves.length} envelopes</div>
        </div>
        <div><div className="k-label">Open budget lines</div>
          <div className="k-val">{mb.lines.filter(l=>!l.line.closed).length}</div>
          <Link className="small" to="/budget">Check estimates →</Link>
        </div>
      </div>

      <div className="grid-2 section">
        <div className="stack">
          <div className="section-head">
            <h2>Cash flow</h2>
            <span className="hint">Income against reservations &amp; savings plus spending</span>
          </div>
          <div className="panel">
            <CashFlowChart data={flow} onPick={(month, type) => drill({ title: `${type === 'income' ? 'Income' : type === 'reserved' ? 'Reservations & savings' : 'Spending'} · ${monthLabel(month)}`, from: month, type, accountIds })} />
            <p className="small muted" style={{ marginTop: 6 }}>When the stacked bar is taller than income, more went out than came in. Costs paid from reserves are left out: they were counted when the money was set aside. Click a bar to see its transactions.</p>
          </div>
          <div className="section-head" style={{ marginTop: 'var(--s5)' }}>
            <h2>Savings trend</h2>
            <span className="hint">Month-end balances</span>
          </div>
          <div className="panel">
            <TrendChart
              data={hist}
              series={[
                { key: 'reserves', name: 'Reserves & savings', color: SERIES[0] },
                { key: 'spendable', name: 'Current & cash', color: SERIES[3] }
              ]}
            />
          </div>
        </div>
        <div className="stack">
          <div className="section-head" style={{ marginTop: 'var(--s5)' }}>
            <h2>Reserve funds</h2>
            <Link to="/accounts" className="small">
              Accounts
            </Link>
          </div>
          <div className="envelopes">
            {reserves.map((a) => {
              const v = bal.get(a.id) ?? 0;
              const target = a.targetAmount ?? Math.max(v, 1);
              return (
                <Link key={a.id} to={`/accounts/${a.id}`} className="envelope">
                  <div className="name">{a.name}</div>
                  <div className="amt">
                    <Money v={v} cur={a.currency} />
                  </div>
                  {a.targetAmount ? (
                    <>
                      <div className="fill">
                        <div style={{ width: `${Math.min(100, (v / target) * 100)}%` }} />
                      </div>
                      <div className="small muted" style={{ marginTop: 4 }}>
                        of <Money v={a.targetAmount} /> goal
                      </div>
                    </>
                  ) : (
                    <div className="small muted" style={{ marginTop: 4 }}>{a.purpose ?? (a.type === 'savings' ? 'Savings' : 'Reserve fund')}</div>
                  )}
                </Link>
              );
            })}
          </div>

          <div className="section-head" style={{ marginTop: 'var(--s5)' }}>
            <h2>Top spending this month</h2>
          </div>
          <div className="panel">
            {spend.rows.length ? (
              <HBars
                rows={spend.rows.slice(0, 6).map((r) => ({ label: r.categoryId === 'none' ? 'Uncategorised' : m.categoryById.get(r.categoryId as string)?.name ?? '?', sub: r.categoryId === 'none' ? undefined : m.categoryById.get(r.categoryId as string)?.section, value: r.total, id: r.categoryId as string }))}
                onPick={(row) => drill({ title: `${row.label} · ${monthLabel(month)}`, from: month, categoryIds: row.id === 'none' ? undefined : [row.id!], type: row.id === 'none' ? 'spending' : 'all', accountIds })}
              />
            ) : (
              <p className="muted">No spending recorded yet this month.</p>
            )}
          </div>
        </div>
      </div>
      </>}
    </div>
  );
}
