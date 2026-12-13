import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useModel } from '../lib/useModel';
import { subscriptionWatch } from '../lib/calc/planning';
import { Money, useToast } from '../components/ui';
import { RecurringForm } from './Recurring';
import { ARCHIVE_YEAR, put } from '../lib/db';
import { fmtDate, today } from '../lib/util';
import type { Recurring } from '../lib/types';

export default function Subscriptions() {
  const m = useModel();
  const toast = useToast();
  const [edit,setEdit] = useState<Recurring | 'new' | null>(null);
  const items = subscriptionWatch(m);
  async function update(rec: Recurring, patch: Partial<Recurring>) {
    await put('recurring',{...rec,...patch},'Review subscription price');
    toast({text:'Subscription updated',action:{label:'Undo',run:()=>put('recurring',rec,'Undo subscription change')}});
  }
  return <div className="hf-page">
    <div className="page-head"><div><h1>Subscription monitor</h1>
      <p className="sub">Compare the last payment with the scheduled price. Future estimates change only when you accept a price.</p></div>
      <div className="actions"><Link to="/recurring" className="btn">Bills &amp; income</Link>
        {!ARCHIVE_YEAR && <button className="btn primary" onClick={()=>setEdit('new')}>Add subscription</button>}</div></div>
    <div className="hf-stats">
      <div><small>Active</small><strong>{items.length}</strong>Excludes paused subscriptions</div>
      <div><small>Price changes</small><strong>{items.filter(i=>i.change).length}</strong>Awaiting your decision</div>
      <div><small>Deadlines</small><strong>{items.filter(i=>i.soon).length}</strong>Past due or within 30 days</div>
    </div>
    {items.map(({rec,actual,last,change,delta,soon})=>{
      const a=m.accountById.get(rec.accountId);
      return <section className="panel" key={rec.id}>
        <div className="hf-flex">
          <div><h2>{rec.name}</h2><p className="small muted">{a?.name} · {rec.frequency} · next charge {fmtDate(rec.nextDate,true)}</p></div>
          {!ARCHIVE_YEAR && <button className="btn sm" onClick={()=>setEdit(rec)}>Edit dates &amp; price</button>}
        </div>
        <div className="hf-row"><span>Scheduled price</span><Money v={rec.amount} cur={a?.currency}/></div>
        {last && actual!=null ? <Link className="hf-row" to={'/accounts/'+rec.accountId}>
          <div>Last payment · {fmtDate(last.date,true)}<small>{last.recurringId?'Linked payment':'Matched by payee and account · verify before accepting'}</small></div>
          <Money v={actual} cur={a?.currency}/></Link> : <p className="muted small">No comparable payment recorded.</p>}
        {change && last && actual!=null && <div className="hf-row">
          <div><b className={delta>0?'neg':'pos'}>{delta>0?'Price increase':'Price reduction'} · <Money v={delta} sign cur={a?.currency}/> per year</b>
            <small>If this amount repeats at the current frequency</small></div>
          {!ARCHIVE_YEAR && <div className="actions"><button className="btn sm" onClick={()=>update(rec,{ignoredPriceTx:last.id})}>One-off</button>
            <button className="btn sm primary" onClick={()=>update(rec,{amount:actual,ignoredPriceTx:undefined})}>Accept price</button></div>}
        </div>}
        {last && last.id===rec.ignoredPriceTx && <p className="small muted">Marked as a one-off. Scheduled price unchanged.</p>}
        <p className={soon?'hf-notice':'small muted'}>Renewal {rec.renewalDate?fmtDate(rec.renewalDate,true):'not set'} · Cancel by {rec.cancelBy?fmtDate(rec.cancelBy,true):'not set'}
          {rec.cancelBy && rec.cancelBy<today()?' · Cancellation deadline passed':soon?' · Check dates':''}</p>
      </section>;
    })}
    {!items.length && <div className="panel empty">Add a subscription or set a recurring bill’s type to Subscription to start comparing payments.</div>}
    {edit && <RecurringForm m={m} initial={edit==='new'?undefined:edit} defaults={{kind:'subscription'}} onClose={()=>setEdit(null)}/>}
  </div>;
}
