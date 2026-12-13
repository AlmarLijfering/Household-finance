// Uses only synthetic fixtures, in-memory IndexedDB and a Graph mock.
import 'fake-indexeddb/auto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { buildModel, DEFAULT_SETTINGS } from '../src/lib/calc/model';
import { computeMonth } from '../src/lib/calc/budget';
import { forecast } from '../src/lib/calc/forecast';
import { yearlyPlan } from '../src/lib/calc/yearly';
import { scheduleIn, occurrences, billsInPeriod } from '../src/lib/calc/recurring';
import { buildCommit, undoChanges } from '../src/lib/importer/commit';
import { ModelCtx } from '../src/lib/useModel';
import CashCalendar from '../src/pages/CashCalendar';
import HouseholdReview from '../src/pages/HouseholdReview';
import Subscriptions from '../src/pages/Subscriptions';
import Funding from '../src/pages/Funding';
import { cashCalendar, reviewMonth, fundingPlan, subscriptionWatch } from '../src/lib/calc/planning';
import { prepareBooking } from '../src/lib/calc/recurring';
import Dashboard from '../src/pages/Dashboard';
import { ToastProvider } from '../src/components/ui';
import { DrillProvider } from '../src/components/DrillDown';
import { db, put, commit, getKV, exportSnapshot } from '../src/lib/db';
import { loadModel } from '../src/lib/useModel';
import * as sync from '../src/lib/sync/sync';
import { createKeyring, encryptJson, decryptJson } from '../src/lib/sync/crypto';

const account = {id:'a',code:'CUR001',name:'Example',currency:'RON',type:'current',openingBalance:100000,openingDate:'2024-01-01',sort:0,updatedAt:''};
const category = {id:'c',code:'PC001',name:'Cost',groupId:'g',costType:'fixed',sort:0,rollover:'none',updatedAt:''};
const expense = {id:'t',accountId:'a',date:'2026-11-09',amount:-40000,categoryId:'c',createdAt:'2026-11-09',updatedAt:'',status:'cleared' as const};
const bill = {id:'r',name:'Utility',accountId:'a',categoryId:'c',amount:10000,kind:'bill',nextDate:'2026-11-10',startDate:'2026-11-10',frequency:'monthly',interval:1,active:true,updatedAt:''} as const;
const model = (extra:Record<string,unknown>={})=>buildModel({
 settings:{...DEFAULT_SETTINGS,budgetPeriods:'calendar'},accounts:[account],groups:[{id:'g',code:'PC',name:'Costs',kind:'expense',sort:0,updatedAt:''}],categories:[category],
 transactions:[],budgetLines:[],recurring:[],planned:[],scenarios:[],yearlyItems:[],yearlyFunds:[],fxRates:[],reconciliations:[],importBatches:[],...extra
} as Parameters<typeof buildModel>[0]);
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(2026,10,10,12))});
afterEach(()=>{ vi.useRealTimers() });
const projection = (m:ReturnType<typeof model>)=>forecast(m,{months:2,scope:'all'},null).points[1];

it('includes an early unbudgeted payment in its assigned month',()=>{
 const m=model({transactions:[{...expense,budgetMonth:'2026-12'}]});
 expect(computeMonth(m,'2026-12').runway.free).toBe(60000);
 expect(projection(m).balance).toBe(60000);
});
it('forecasts the unpaid portion of an annual bill',()=>{
 const m=model({transactions:[expense],yearlyItems:[{id:'y',categoryId:'c',year:2026,estimated:100000,dueDate:'2026-12-10',paid:false}]});
 expect(yearlyPlan(m,2026,'2026-11-10').totalRemaining).toBe(60000);
 expect(projection(m).costs).toBe(60000);
});
it('includes week two spending even if only week one was budgeted',()=>{
 const m=model({transactions:[expense],budgetLines:[{id:'b',month:'2026-11',week:1,categoryId:'c',estimate:10000,baseline:10000}]});
 expect(computeMonth(m,'2026-11').totals.costs.actual).toBe(40000);
});
it('returns the same rollover in a direct lookup and after visiting prior months',()=>{
 const rows=Array.from({length:15},(_,i)=>({id:String(i),month:new Date(Date.UTC(2025,i,1)).toISOString().slice(0,7),estimate:10000,baseline:10000,categoryId:'c'}));
 const make=()=>model({budgetLines:rows,categories:[{...category,rollover:'carry-remaining'}]});
 const warm=make();
 for(const row of rows) computeMonth(warm,row.month);
 expect(computeMonth(warm,'2026-03').lines[0].available).toBe(150000);
 expect(computeMonth(make(),'2026-03').lines[0].available).toBe(computeMonth(warm,'2026-03').lines[0].available);
});
it('preserves the original monthly due day after a short month',()=>{
 const r={...bill,nextDate:'2027-01-31',startDate:'2027-01-31'};
 const expected=['2027-01-31','2027-02-28','2027-03-31'];
 expect(scheduleIn(r,'2027-01-01','2027-03-31')).toEqual(expected);
 expect(occurrences(r,'2027-01-01','2027-03-31')).toEqual(expected);
});
it('one linked payment cannot satisfy another bill from the same supplier',()=>{
 const m=model({transactions:[{...expense,payee:'Utility',recurringId:'r',billDue:'2026-11-10'}],recurring:[bill,{...bill,id:'b'}]});
 expect(billsInPeriod(m,'c',{month:'2026-11'}).filter(x=>x.paid)).toHaveLength(1);
});
it('sums all ten bills before truncating the dashboard list',()=>{
 const m=model({recurring:Array.from({length:10},(_,i)=>({...bill,id:String(i),name:'Bill '+i}))});
 const html=renderToStaticMarkup(<StaticRouter location="/"><ToastProvider><ModelCtx.Provider value={m}><DrillProvider><Dashboard/></DrillProvider></ModelCtx.Provider></ToastProvider></StaticRouter>);
 const text=html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
 expect(text).toMatch(/Due in the next 7 days 1,000\.00 10 payments/);
});

const plan = {
 fileName:'Test.xlsx',layout:'generic',year:2027,mode:'plan',accounts:[account],categories:[],
 transactions:[{key:'one',accountCode:'CUR001',date:'2027-01-08',amount:-6000,categoryCode:'PC001',rawCategory:'Cost',payee:'Example',sourceRef:'a1',include:true,issues:[]}],
 transferPairs:[],budgets:[{sheet:'Jan',month:'2027-01',include:true,lines:[{categoryCode:'PC001',baseline:10000,estimate:10000,closed:false,sort:1}],totals:{income:0,costs:10000}}],
 yearly:{year:2027,monthlyContribution:0,items:[{name:'Annual',categoryCode:'PC001',estimated:10000,actual:null,dueDate:'2027-02-01',paid:false}]},
 fx:[],subscriptions:[],unmappedCategories:[],skipped:[],issues:[],checks:[],periodStarts:{}
} as Parameters<typeof buildCommit>[0];
const opts={accountMap:{CUR001:'a'},includeBudgets:true,includeYearly:true,includeFx:true,includeSubscriptions:false,skipAlreadyImported:true};
async function twice(){
 await db.delete();await db.open();
 await commit([{table:'accounts',put:account},{table:'categories',put:category},{table:'groups',put:model().groups[0]}]);
 await commit(buildCommit(plan,await loadModel(),opts).changes);
 const before=await loadModel();
 const second=buildCommit(plan,before,opts);
 await commit(second.changes);
 return {before,after:await loadModel(),batchId:second.batch.id};
}
it('skips repeated planned entries',async()=>{
 const {before,after}=await twice();
 expect(before.planned).toHaveLength(1);
 expect(after.planned).toHaveLength(1);
});
it('restores prior budget and annual items when repeat import is undone',async()=>{
 const {after,batchId}=await twice();
 await commit(undoChanges(after,batchId));
 const m=await loadModel();
 expect([m.budgetLines.length,m.yearlyItems.length]).toEqual([1,1]);
});

const drive=new Map<string,{body:string;tag:string}>();
let intercept:(()=>Promise<void>)|undefined;
let beforePut:(()=>Promise<void>)|undefined;
let serial=0;
vi.mock('../src/lib/sync/graph',()=>{
 class PreconditionFailed extends Error {}
 return {
  PreconditionFailed,AuthRequired:class extends Error{},ensureSubfolders:async()=>{},
  getMeta:async(_:unknown,path:string)=>drive.has(path)?{eTag:drive.get(path)!.tag}:null,
  download:async(_:unknown,path:string)=>{
   const once=intercept;intercept=undefined;if(once)await once();
   const f=drive.get(path);
   return f?{meta:{eTag:f.tag},body:new TextEncoder().encode(f.body).buffer}:null;
  },
  upload:async(_:unknown,path:string,b:Blob,tag?:string|null)=>{
   if (path==='Data/household.json' && beforePut) {
    const once=beforePut;beforePut=undefined;await once();
   }
   if(tag===null?drive.has(path):tag && drive.get(path)?.tag!==tag)throw new PreconditionFailed();
   const eTag=String(++serial);drive.set(path,{body:await b.text(),tag:eTag});return {eTag};
  }
 };
});
async function setupDrive(){
 vi.useRealTimers();
 intercept=beforePut=undefined; drive.clear(); await db.delete();await db.open();sync.status.conflicts=[];
 const {key,keyring}=await createKeyring('example-test-only');
 await sync.connectLocation({driveId:'d',folderId:'f',name:'test',owner:'me'});
 await sync.persistKey(key,keyring);
 await put('transactions',expense);await sync.syncNow();
 expect(sync.status.phase).toBe('idle');
 const read=()=>decryptJson<import('../src/lib/types').Snapshot>(key,JSON.parse(drive.get(sync.SNAPSHOT_PATH)!.body));
 const partner=async(rows:typeof expense[])=>{
  const s=await read();s.data.transactions=rows;s.revision++;
  drive.set(sync.SNAPSHOT_PATH,{body:JSON.stringify(await encryptJson(key,keyring.keyId,s)),tag:String(++serial)});
 };
 return {read,partner};
}
it('never acknowledges a transaction omitted from the upload during a remote refresh',async()=>{
 const {read,partner}=await setupDrive();
 await partner([expense,{...expense,id:'partner'}]);
 intercept=async()=>{await put('transactions',{...expense,id:'during'});expect(await db.transactions.get('during')).toBeDefined()};
 await sync.syncNow();await sync.syncNow();
 expect({local:!!await db.transactions.get('during'),cloud:(await read()).data.transactions.some(t=>t.id==='during'),pending:await db.pending.count()}).toEqual({local:true,cloud:true,pending:0});
});
it('surfaces a concurrent delete and edit for review',async()=>{
 const {partner}=await setupDrive();await partner([]);
 await put('transactions',{...expense,amount:-50000});await sync.syncNow();
 expect(sync.status.conflicts.some(c=>c.op.key==='t')).toBe(true);
});
it('a successful full restore on a stale device excludes newer records',async()=>{
 const {read,partner}=await setupDrive();
 const name=[...drive.keys()].find(k=>k.startsWith('Backups/'))!.split('/')[1];
 await partner([expense,{...expense,id:'newer'}]);
 await sync.restoreBackup(name);
 expect(sync.status.phase).toBe('idle');
 expect((await read()).data.transactions.map(t=>t.id)).toEqual(['t']);
});



it('excludes costs already funded from reserves from the everyday projection',()=>{
 const m=model({groups:[{id:'g',code:'DIV',kind:'expense',name:'Paid from reserves',sort:0,updatedAt:''}],
 budgetLines:[{id:'b',month:'2026-11',categoryId:'c',estimate:10000,baseline:10000,closed:false,sort:0}]});
 expect(computeMonth(m,'2026-11').runway.free).toBe(100000);
});

it('replays edits made while locked over the latest household version',async()=>{
 const {partner,read}=await setupDrive();
 const {dataKey,keyring}=sync.getKeys();
 await sync.forgetKey();
 await put('transactions',{...expense,id:'mine'});
 await partner([expense,{...expense,id:'other'}]);
 await sync.unlockExisting(dataKey!,keyring!);
 expect(await db.pending.count()).toBe(1);
 await sync.syncNow();
 expect((await read()).data.transactions.map(t=>t.id).sort()).toEqual(['mine','other','t']);
 expect(await db.pending.count()).toBe(0);
});

it('flushes new writes during an upload without acknowledging them early',async()=>{
 const {read}=await setupDrive();
 await put('transactions',{...expense,id:'first'});
 beforePut=async()=>{await put('transactions',{...expense,id:'second'})};
 await sync.syncNow();
 expect((await read()).data.transactions.map(t=>t.id).sort()).toEqual(['first','second','t']);
 expect(await db.pending.count()).toBe(0);
});

it('aborts a restore if the household changes while the safety copy is being saved',async()=>{
 const {partner,read}=await setupDrive();
 const snapshot=await read();
 beforePut=()=>partner([expense,{...expense,id:'newer'}]);
 await expect(sync.restoreExport(snapshot)).rejects.toThrow(/OneDrive changed/);
 expect([...drive.keys()].some(k=>k.startsWith('Backups/before-restore-'))).toBe(true);
 expect((await read()).data.transactions).toHaveLength(2);
 expect(await db.transactions.count()).toBe(1);
});

it('leaves the ledger intact on malformed backup or unsynced edits',async()=>{
 const {read}=await setupDrive();
 const snapshot=await read();
 await expect(sync.restoreExport({...snapshot,data:{...snapshot.data,transactions:[expense,expense]}})).rejects.toThrow(/duplicate/);
 await put('transactions',{...expense,id:'mine'});
 await expect(sync.restoreExport(snapshot)).rejects.toThrow(/pending/);
 expect(await db.pending.count()).toBe(1);
 expect(await db.transactions.count()).toBe(2);
 expect((await read()).data.transactions).toHaveLength(1);
});

it('books salary for next month and advances the schedule independently',()=>{
 const salary={...bill,kind:'income' as const,name:'Salary'};
 const tx={...expense,amount:200000,recurringId:'r',billDue:bill.nextDate};
 const next=prepareBooking(model(),[tx],'2026-12',true,salary);
 expect(tx).toMatchObject({budgetMonth:'2026-12',date:'2026-11-09'});
 expect(next?.nextDate).toBe('2026-12-10');
 expect(next).not.toHaveProperty('budgetMonth');
 expect(prepareBooking(model(),[tx],'2026-12',true,salary,'2026-12-10')).toBeUndefined();
});

it('projects booked cash once, flags the low point before income and respects account limits',()=>{
 const m=model({accounts:[{...account,minimumBalance:20000}],transactions:[
  {...expense,date:'2026-11-10'}, {...expense,id:'future',date:'2026-11-12',amount:-50000},
  {...expense,id:'income',date:'2026-11-14',amount:150000,budgetMonth:'2026-12'}]});
 const cal=cashCalendar(m);
 expect(cal.opening).toBe(60000);
 expect(cal.low).toMatchObject({date:'2026-11-12',balance:10000});
 expect(cal.firstShort?.date).toBe('2026-11-12');
 expect(cal.payday).toBe('2026-11-14');
 expect(cal.rows[4].balance).toBe(160000);
});

it('counts both sides of scheduled internal transfers and excludes them from income',()=>{
 const m=model({accounts:[account,{...account,id:'b',openingBalance:0}],recurring:[{...bill,kind:'transfer',toAccountId:'b'}]});
 expect(cashCalendar(m,'a').rows[0].balance).toBe(90000);
 expect(cashCalendar(m,'b').rows[0].balance).toBe(10000);
 expect(cashCalendar(m).rows[0].balance).toBe(100000);
 expect(cashCalendar(m).payday).toBeUndefined();
});

it('shows a funding gap before the first contribution even with a positive year end',()=>{
 const m=model({yearlyFunds:[{id:'y',year:2026,accountId:'a',monthlyContribution:100000}],
 yearlyItems:[{id:'one',year:2026,dueDate:'2026-11-15',estimated:120000,paid:false},
 {id:'two',year:2026,dueDate:'2026-12-15',estimated:35000,paid:false}]});
 const plan=fundingPlan(m,2026);
 expect(plan.immediate).toBe(20000);
 expect(plan.required).toBe(35000);
 expect(plan.end).toBe(45000);
 expect(fundingPlan(m,2026,'2026-11-10',35000,20000).firstShort).toBeUndefined();
});

it('alerts on a subscription increase and suppresses only the ignored charge',()=>{
 const rec={...bill,kind:'subscription',amount:5000,cancelBy:'2026-11-25'};
 const tx={...expense,recurringId:rec.id,amount:-6500};
 const watch=(ignoredPriceTx?:string)=>subscriptionWatch(model({transactions:[tx],recurring:[{...rec,ignoredPriceTx}]}))[0];
 expect(watch()).toMatchObject({change:true,delta:18000,soon:true});
 expect(watch('t').change).toBe(false);
 expect(watch('previous').change).toBe(true);
});

it('reopens a review when the projection changes and accounts for the complete difference',()=>{
 const review=reviewMonth(model(),'2026-11').approve('Reviewer');
 const monthPlans=[{id:'2026-11',review}];
 expect(reviewMonth(model({monthPlans}),'2026-11').approved).toBe(true);
 const changed=reviewMonth(model({monthPlans,transactions:[expense]}),'2026-11');
 expect(changed.approved).toBe(false);
 expect(changed.changes.reduce((a,b)=>a+b.delta,0)).toBe(changed.budget.runway.free-review.projection);
 expect(changed.changes.find(c=>c.key==='tx/t')?.delta).toBe(-40000);
});

it.each([
 ['/planning',<Dashboard planning/>, 'Spending and trends'],
 ['/calendar',<CashCalendar/>, 'Daily cash flow'],
 ['/review',<HouseholdReview/>, 'Household review'],
 ['/subscriptions',<Subscriptions/>, 'Subscription monitor'],
 ['/funding',<Funding/>, 'Reserve funding planner'],
] as const)('renders %s with household data',(url,page,title)=>{
 const m=model({transactions:[expense],recurring:[bill,{...bill,id:'sub',kind:'subscription'}]});
 const html=renderToStaticMarkup(<StaticRouter location={url}><ToastProvider><ModelCtx.Provider value={m}><DrillProvider>{page}</DrillProvider></ModelCtx.Provider></ToastProvider></StaticRouter>);
 expect(html).toContain(title);
});

it('uses the unpaid annual amount once when the fund has a matching recurring bill',()=>{
 const m=model({transactions:[expense],recurring:[{...bill,nextDate:'2026-12-10',amount:100000}],
  yearlyFunds:[{id:'y',year:2026,accountId:'a',monthlyContribution:0}],
  yearlyItems:[{id:'i',categoryId:'c',year:2026,estimated:100000,dueDate:'2026-12-10',paid:false}]});
 expect(projection(m).costs).toBe(60000);
 expect(cashCalendar(m).rows.find(d=>d.date==='2026-12-10')?.outgoing).toBe(60000);
});
it('keeps a recoverable local snapshot before replacing an offline ledger',async()=>{
 await db.delete();await db.open();
 await put('transactions',expense);
 const old=await exportSnapshot(0,[]);
 await put('transactions',{...expense,id:'later'});
 await sync.restoreExport(old);
 expect(await db.transactions.count()).toBe(1);
 expect(await db.pending.count()).toBe(0);
 expect((await getKV<typeof old>('restore.previous'))?.data.transactions).toHaveLength(2);
});
it('keeps remote changes during a full re-save',async()=>{
 const {partner,read}=await setupDrive();
 await partner([{...expense,amount:-12345}]);
 await sync.forceResave();
 expect((await read()).data.transactions[0].amount).toBe(-12345);
 expect(await db.pending.count()).toBe(0);
});
it('compares projections before sign-off without marking the month reviewed',()=>{
 const comparison=reviewMonth(model(),'2026-11').approve('');
 const check=reviewMonth(model({monthPlans:[{id:'2026-11',comparison}]}),'2026-11');
 expect(check.approved).toBe(false);
 expect(check.signed).toBe(false);
 expect(check.changes).toHaveLength(0);
});
