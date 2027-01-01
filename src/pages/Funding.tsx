import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useModel } from '../lib/useModel';
import { fundingPlan } from '../lib/calc/planning';
import { AmountInput, Field, Money } from '../components/ui';
import { fmtDate, today } from '../lib/util';
import { computeMonth } from '../lib/calc/budget';
import { currentBudgetMonth } from '../lib/calc/period';

export default function Funding() {
  const m = useModel();
  const loc = useLocation();
  const [year,setYear] = useState<number>(loc.state?.year ?? Number(today().slice(0,4)));
  const [monthly,setMonthly] = useState<number>();
  const [now,setNow] = useState(0);
  const plan = fundingPlan(m, year, today(), monthly, now);
  const suggested = fundingPlan(m, year);
  const free = computeMonth(m,currentBudgetMonth(m)).runway.free;
  const reset = () => {setMonthly(undefined); setNow(0)};
  return <div className="hf-page">
    <div className="page-head"><div><h1>Reserve funding planner</h1>
      <p className="sub">Check each due date against your yearly fund · {m.settings.baseCurrency}</p></div>
      <Link to="/yearly" state={{year}} className="btn">Yearly expenses</Link></div>
    <div className="hf-flex"><div className="row">
      <button className="btn" aria-label="Previous year" onClick={()=>{reset();setYear(year-1)}}>‹</button><h2>{year}</h2>
      <button className="btn" aria-label="Next year" onClick={()=>{reset();setYear(year+1)}}>›</button></div>
      <span className="muted">{plan.account?.name ?? 'No fund linked'} · {plan.months} contributions left</span></div>
    {!plan.account && <p className="notice">The starting balance is zero. <Link to="/yearly" state={{year}}>Link a fund in Yearly expenses</Link> to use its balance.</p>}
    <div className="hf-stats">
      <div><small>In the fund now</small><strong><Money v={plan.opening}/></strong>Monthly plan <Money v={plan.configured}/>{plan.account?.excludedAmount ? <> · <Money v={plan.account.excludedAmount} cur={plan.account.currency}/> left out</> : null}</div>
      <div><small>Required monthly</small><strong><Money v={suggested.required}/></strong>
        {suggested.immediate>0 ? <>Plus <Money v={suggested.immediate}/> needed now</> : <>Extra each month <Money v={Math.max(0,suggested.required-plan.configured)}/></>}</div>
      <div><small>Projected year end</small><strong><Money v={plan.end} tone/></strong>{plan.firstShort?'Shortfall before year end':'All listed dates covered'}</div>
    </div>
    <section className="panel">
      <div className="hf-flex"><h2>Try a contribution</h2><button className="btn ghost sm" onClick={reset}>Reset</button></div>
      <div className="hf-threshold">
        <Field label="Top up now"><AmountInput value={now} onChange={v=>setNow(Math.max(0,v))}/></Field>
        <Field label="Every month"><AmountInput value={plan.monthly} onChange={v=>setMonthly(Math.max(0,v))}/></Field>
        <button className="btn primary" onClick={()=>{setNow(suggested.immediate);setMonthly(suggested.required)}}>Try required amounts</button>
      </div>
      <p>Everyday balance at month end after this top-up <b><Money v={free-now}/></b> · Monthly change to everyday funds <b><Money sign v={plan.configured-plan.monthly}/></b></p>
      <p className="small muted">Preview only. No transactions or fund settings change. Contributions start on the first day of each remaining month in {year}, excluding the current month. Each year uses today’s linked balance and only that year’s expenses.</p>
    </section>
    {plan.firstShort && <div className="hf-notice">First shortfall · {fmtDate(plan.firstShort.item.dueDate,true)} · {plan.firstShort.item.name} · <Money v={-plan.firstShort.balance}/> needed</div>}
    <h2>Cost by due date</h2>
    <div className="table-wrap panel flush"><table className="t">
      <thead><tr><th>Due</th><th>Expense</th><th className="r">Still due</th><th className="r">Contributions by date</th><th className="r">Balance after cost</th></tr></thead>
      <tbody>{plan.rows.map(({item,amount,months,balance})=><tr key={item.id} className={balance<0?'hf-over':''}>
        <td>{fmtDate(item.dueDate)}</td><td>{item.name}</td><td className="r"><Money v={amount}/></td>
        <td className="r"><Money v={months*plan.monthly}/></td><td className="r"><Money v={balance} tone/></td></tr>)}</tbody>
    </table>{!plan.rows.length && <div className="empty">No outstanding annual expenses for {year}.</div>}</div>
  </div>;
}
