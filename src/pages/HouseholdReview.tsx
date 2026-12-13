import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useModel } from '../lib/useModel';
import { currentBudgetMonth, period } from '../lib/calc/period';
import { reviewMonth } from '../lib/calc/planning';
import { ARCHIVE_YEAR, db, put } from '../lib/db';
import { useSyncStatus } from '../lib/useSync';
import { fmtDate, monthLabel, shiftMonth, today } from '../lib/util';
import { Field, Money, useToast } from '../components/ui';
import { useTxEditor } from '../App';
import { draftFor } from '../lib/calc/recurring';

export default function HouseholdReview() {
  const m = useModel();
  const toast = useToast();
  const open = useTxEditor();
  const sync = useSyncStatus();
  const pending = useLiveQuery(()=>db.pending.count(),[]) ?? 0;
  const now = currentBudgetMonth(m);
  const loc = useLocation();
  const [month, setMonth] = useState<string>(loc.state?.month && loc.state.month <= now ? loc.state.month : now);
  const [by,setBy] = useState('');
  const [saving,setSaving] = useState(false);
  const review = useMemo(()=>reviewMonth(m,month),[m,month]);
  const {prior,changes,budget,differences,unclassified,earmarks,unpaid,over,missing} = review;
  const syncIssue = !!sync.state.location && (pending>0 || sync.phase!=='idle' || !!sync.conflicts.length);
  const total = differences.length+unclassified.length+earmarks.length+unpaid.length+over.length+missing.length+Number(syncIssue);
  const p = period(m,month);
  const closed = ARCHIVE_YEAR || m.closedYears.some(c=>c.year===Number(month.slice(0,4)));
  async function save(signOff:boolean) {
    setSaving(true);
    try {
      const plan=m.monthPlans.find(p=>p.id===month) ?? {id:month,updatedAt:''};
      const snapshot=review.approve(by.trim());
      const updated=signOff ? {...plan,review:snapshot,comparison:undefined} : {...plan,comparison:snapshot};
      await put('monthPlans',updated, (signOff?'Review ':'Save projection for ')+month);
      toast(signOff?'Household review saved':'Projection saved for comparison');
      setBy('');
    } catch (e) { toast(String(e)); }
    finally { setSaving(false); }
  }
  return <div className="hf-page">
    <div className="page-head"><div><h1>Household review</h1>
      <p className="sub">Check the month together. Signing off leaves your budget open for corrections.</p></div>
      <Link to="/planning" className="btn">Planning</Link></div>
    <div className="hf-flex"><div className="row">
      <button className="btn" aria-label="Previous month" onClick={()=>setMonth(shiftMonth(month,-1))}>‹</button>
      <h2>{monthLabel(month)}</h2>
      <button className="btn" aria-label="Next month" disabled={month>=now} onClick={()=>setMonth(shiftMonth(month,1))}>›</button>
      </div><span className="muted">{fmtDate(p.start)} – {fmtDate(p.end,true)}</span>
    </div>
    {closed ? <div className="notice">Closed year · <Link to="/years">Open the archive</Link></div> : <>
      <div className="hf-stats">
        <div><small>Projected month end</small><strong><Money v={budget.runway.free}/></strong>{m.settings.baseCurrency} · current accounts and cash</div>
        <div><small>{review.signed?'Since sign-off':'Since saved projection'}</small><strong>{prior?<Money v={budget.runway.free-prior.projection} sign tone/>:'—'}</strong>
          {prior?'Previously '+(prior.projection/100).toLocaleString('en-GB'):'No saved comparison yet'}</div>
        <div><small>Review status</small><strong>{review.approved?'Reviewed':review.signed?'Reopened':'Open'}</strong>{total} items for attention</div>
      </div>
      <div className="hf-two">
        <section className="panel"><h2>Check these items</h2>
          {syncIssue && <Link className="hf-row" to="/settings/sync">Sync &amp; sharing <b>{pending} pending · {sync.phase}</b></Link>}
          {differences.map(({account:a,difference})=><Link className="hf-row" key={a.id} to={'/accounts/'+a.id}><div>{a.name}<small>Bank difference · {fmtDate(a.statementDate ?? today())}</small></div><Money v={difference} cur={a.currency} sign/></Link>)}
          {!!unclassified.length && <Link className="hf-row" to="/transactions" state={{type:'uncat',month}}>Uncategorised transactions <b>{unclassified.length} →</b></Link>}
          {!!earmarks.length && <Link className="hf-row" to="/transactions" state={{type:'earmark',month}}>Check budget month <b>{earmarks.length} →</b></Link>}
          {unpaid.map(u=><button className="hf-row" key={u.rec.id+u.date} onClick={()=>open({...draftFor(u.rec,today()),date:today(),dueDate:u.date})}>
            <div>{u.rec.name}<small>Unpaid · {fmtDate(u.date)} · {m.accountById.get(u.rec.accountId)?.name}</small></div>
            <Money v={-u.amount} cur={m.accountById.get(u.rec.accountId)?.currency}/></button>)}
          {over.map(r=><Link key={r.line.id} className="hf-row" to="/budget" state={{month}}>
            <div>{r.line.label || m.categoryById.get(r.line.categoryId)?.name}<small>Over estimate</small></div><Money v={r.over}/></Link>)}
          {missing.map(u=><Link key={u.categoryId} className="hf-row" to="/budget" state={{month}}>
            <div>{m.categoryById.get(u.categoryId)?.name}<small>{u.excludeWeeks?.length?'Week without a budget':'Outside the budget'}</small></div><Money v={u.actual}/></Link>)}
          {!total && <p className="muted">No outstanding checks.</p>}
          <p className="small muted">Bank differences use the most recent statement entered. Sync status applies to this device.</p>
        </section>
        <section className="panel"><h2>What changed?</h2>
          {prior ? <>
            <p className="small muted">Compared with {review.signed?prior.by+`'s review`:'the projection saved'} on {new Date(prior.approvedAt).toLocaleString('en-GB')}. The largest impacts appear first.</p>
            {changes.map(c=><Link className="hf-row" to={c.to} state={{month}} key={c.key}><span>{c.name}</span><Money v={c.delta} sign tone/></Link>)}
            {!changes.length && <p className="muted">No change to the projection.</p>}
            <div className="hf-row"><b>Net change</b><Money v={budget.runway.free-prior.projection} sign tone/></div>
            <p className="small muted">A payment can reduce your balance and reduce the amount still to pay. Both effects appear here.</p>
          </> : <p className="muted">Save a projection now to compare later payments, prior balances and remaining estimates. Signing off also saves a projection.</p>}
          {!review.signed && <button className="btn sm" disabled={saving} onClick={()=>save(false)}>
            {prior?'Replace saved projection':'Save projection for comparison'}</button>}
        </section>
      </div>
      <section className="panel hf-flex">
        <div><h3>{review.approved?'Review saved':'Sign off this month'}</h3>
          <p className="small muted">{review.approved?`Reviewed by ${prior?.by} · ${new Date(prior!.approvedAt).toLocaleString('en-GB')}`:
            syncIssue?'Finish syncing before signing off.':prior?'Signing off replaces the saved projection.':'Later edits reopen this review automatically.'}</p>
        </div>
        {!review.approved && <div className="hf-threshold"><Field label="Reviewed by"><input className="input" value={by} onChange={e=>setBy(e.target.value)} maxLength={70} placeholder="Name or initials"/></Field>
          <button disabled={saving || !by.trim() || syncIssue} className="btn primary" onClick={()=>save(true)}>{total?'Sign off with open items':'Sign off'}</button></div>}
      </section>
    </>}
  </div>;
}
