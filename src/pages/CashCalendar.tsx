import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useModel } from '../lib/useModel';
import { cashCalendar } from '../lib/calc/planning';
import { AmountInput, Field, Money, Seg, useToast } from '../components/ui';
import { BalanceChart } from '../components/charts';
import { put, ARCHIVE_YEAR } from '../lib/db';
import { fmtDate, parseISO, today, MONTHS } from '../lib/util';
import { excludedInMonth, isSpendable } from '../lib/calc/model';
import { currentBudgetMonth } from '../lib/calc/period';
import type { Account } from '../lib/types';

function Threshold({ account }: { account: Account }) {
  const toast = useToast();
  const [minimum, setMinimum] = useState(account.minimumBalance ?? 0);
  return <div className="hf-threshold">
    <Field label={`Minimum balance · ${account.currency}`}>
      <AmountInput value={minimum} onChange={setMinimum} />
    </Field>
    <button className="btn" disabled={minimum === (account.minimumBalance ?? 0)} onClick={async () => {
      await put('accounts',{...account,minimumBalance:minimum},'Change daily balance warning');
      toast('Minimum saved');
    }}>Save minimum</button>
  </div>;
}

export default function CashCalendar() {
  const m = useModel();
  const loc = useLocation();
  const [accountId, setAccount] = useState<string>(loc.state?.accountId ?? '');
  const [picked, setPicked] = useState('');
  const [view, setView] = useState<'calendar'|'graph'|'list'>(()=>{
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem('pfm.cashView'); return v==='graph'||v==='list' ? v : 'calendar';
  });
  const pickView = (v: 'calendar'|'graph'|'list') => { setView(v); localStorage.setItem('pfm.cashView',v); };
  const start = today();
  const c = useMemo(()=>cashCalendar(m,accountId,start),[m,accountId,start]);
  const account = m.accountById.get(accountId);
  const selected = c.rows.find(d=>d.date===picked) ?? c.firstShort ?? c.rows.find(d=>d.items.length) ?? c.rows[0];
  const base = m.settings.baseCurrency;
  const excluded = excludedInMonth(m, a => accountId ? a.id===accountId : isSpendable(a), currentBudgetMonth(m));
  const offset = (parseISO(start).getDay()+6)%7;
  const warnings = useMemo(()=>m.accounts.filter(a=>isSpendable(a) && !a.archived)
    .map(a=>({a, first:cashCalendar(m,a.id,start).firstShort})).filter(x=>x.first),[m,start]);
  return <div className="hf-page">
    <div className="page-head"><div><h1>Daily cash flow</h1>
      <p className="sub">35 days · {fmtDate(start)} – {fmtDate(c.rows[34].date,true)} · balances in {base}</p></div>
      <div className="actions"><Link to="/" className="btn ghost">Everyday</Link>
        <Seg ariaLabel="View" value={view} onChange={pickView} options={[['calendar','Calendar'],['graph','Graph'],['list','Daily list']]}/>
      </div>
    </div>
    <div className="hf-flex">
      <Field label="Account">
        <select className="input" value={accountId} onChange={e=>{setAccount(e.target.value); setPicked('')}}>
          <option value="">All current accounts and cash</option>
          {m.accounts.filter(a=>!a.archived).map(a=><option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}
        </select>
      </Field>
      {account && !ARCHIVE_YEAR ? <Threshold key={account.id+account.updatedAt} account={account}/> :
        <span className="small muted">Select one account to set its warning threshold.</span>}
    </div>
    <div className="hf-stats">
      <div><small>Today’s balance</small><strong><Money v={c.opening}/></strong>Includes today’s bookings{excluded ? <> · without <Money v={excluded}/> left out of budgeting</> : null}</div>
      <div><small>Lowest in 35 days</small><strong><Money v={c.low35.balance}/></strong>
        on {fmtDate(c.low35.date)} · {c.payday ? <>before income on {fmtDate(c.payday)} <Money v={c.low.balance}/></> : 'no income scheduled'}</div>
      <div><small>End of 35 days</small><strong><Money v={c.rows[34].balance}/></strong>Minimum <Money v={c.buffer}/></div>
    </div>
    {!account && warnings.map(({a,first})=><button key={a.id} className="hf-notice" onClick={()=>{setAccount(a.id);setPicked(first!.date)}}>
      {a.name} falls below its minimum on {fmtDate(first!.date)} · View account →</button>)}
    {c.firstShort && <button className="hf-notice" onClick={()=>setPicked(c.firstShort!.date)}>
      First shortfall on {fmtDate(c.firstShort.date)} · <Money v={c.buffer-c.firstShort.balance}/> below the minimum</button>}
    <div className="hf-split">
      <div>
        {view==='graph' ? <div className="panel"><BalanceChart rows={c.rows} buffer={c.buffer} low={c.low35.date} selected={selected.date} onPick={setPicked}/></div> :
          view==='list' ? <div className="table-wrap panel flush"><table className="t"><thead><tr><th>Date</th><th className="r">In</th><th className="r">Out</th><th className="r">Balance</th></tr></thead>
          <tbody>{c.rows.map(d=><tr key={d.date} className={d.below?'hf-over':''}>
            <td><button className="btn sm" aria-pressed={d===selected} onClick={()=>setPicked(d.date)}>{fmtDate(d.date)}</button></td>
            <td className="r"><Money v={d.incoming}/></td><td className="r"><Money v={d.outgoing}/></td><td className="r"><Money v={d.balance}/></td>
          </tr>)}</tbody></table></div> :
          <div className="hf-calendar">
            {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><b className="small muted" key={d}>{d}</b>)}
            {c.rows.map((d,i)=><button key={d.date} style={i===0?{gridColumnStart:offset+1}:undefined} className={d.below?'hf-over':''}
              aria-pressed={d===selected} aria-label={`${fmtDate(d.date)} · ${d.balance/100} ${base} · ${d.items.length} items${d.below?', below minimum':''}`} onClick={()=>setPicked(d.date)}>
              <span>{Number(d.date.slice(8))}{!i || d.date.endsWith('-01') ? ' '+MONTHS[Number(d.date.slice(5,7))-1]:''}</span>
              <strong><Money v={d.balance} compact/></strong>
              <span className="hf-dots">{d.incoming>0 && <i/>}{d.outgoing>0 && <i className="out"/>}{d.below && <b>!</b>}</span>
            </button>)}
          </div>}
        <p className="small muted">{view==='graph' ? 'Click the graph to see a day. The plum dot marks the lowest balance; the dashed plum line is your minimum.' : <>Select a date for exact amounts. Green dots mark money in, plum dots mark money out. Shaded dates with ! fall below your minimum.</>}</p>
      </div>
      <section className="panel hf-day" aria-live="polite">
        <h2>{fmtDate(selected.date,true)}</h2>
        <div className="hf-row"><span>Opening</span><Money v={selected.balance-selected.incoming+selected.outgoing}/></div>
        {selected.items.map((e,i)=><Link className="hf-row" key={i} to={e.link}>
          <div>{e.label}<small>{e.category ? e.category+' · ' : ''}{m.accountById.get(e.accountId)?.name} · {e.kind}</small></div><Money sign tone v={e.amount}/>
        </Link>)}
        {!selected.items.length && <p className="small muted">No dated movements.</p>}
        <div className="hf-row"><b>Closing balance</b><strong><Money v={selected.balance}/></strong></div>
      </section>
    </div>
    <p className="small muted">Uses bank dates for bookings, future plans, scheduled payments and annual items assigned to a fund. Undated budget allowances, past-due bills and hypothetical scenarios are excluded. Transfers appear on both participating accounts. The low point includes the opening balance and daily closes before the next income.</p>
  </div>;
}
