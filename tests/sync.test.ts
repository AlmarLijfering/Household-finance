// Simulates OneDrive with ETag preconditions and a second household member saving in between.
import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeAll } from 'vitest';

const remote: { files: Map<string, { body: string; etag: string }>; n: number; failNextAfterWrite: boolean; metaCalls?: number; downloads?: number } = { files: new Map(), n: 0, failNextAfterWrite: false };
vi.mock('../src/lib/sync/graph', async () => {
  class PreconditionFailed extends Error {}
  class AuthRequired extends Error {}
  return {
    PreconditionFailed,
    AuthRequired,
    ensureSubfolders: async () => {},
    listChildren: async () => [],
    getMeta: async (_l: any, path: string) => {
      remote.metaCalls = (remote.metaCalls ?? 0) + 1;
      const f = remote.files.get(path);
      return f ? { id: path, eTag: f.etag, lastModifiedDateTime: '2026-11-20T07:00:00Z', lastModifiedBy: { user: { displayName: 'Partner Name' } } } : null;
    },
    download: async (_l: any, path: string) => {
      remote.downloads = (remote.downloads ?? 0) + 1;
      const f = remote.files.get(path);
      return f ? { meta: { eTag: f.etag, lastModifiedDateTime: '2026-11-20T07:00:00Z', lastModifiedBy: { user: { displayName: 'Partner Name' } } }, body: new TextEncoder().encode(f.body).buffer } : null;
    },
    upload: async (_l: any, path: string, blob: Blob, ifMatch?: string | null) => {
      const cur = remote.files.get(path);
      if (ifMatch === null && cur) throw new PreconditionFailed();
      if (ifMatch && (!cur || cur.etag !== ifMatch)) throw new PreconditionFailed();
      const etag = `"e${++remote.n}"`;
      remote.files.set(path, { body: await blob.text(), etag });
      if (remote.failNextAfterWrite) {
        remote.failNextAfterWrite = false;
        throw new Error('network dropped after upload'); // outcome uncertain for the client
      }
      return { eTag: etag };
    }
  };
});

import { db, put, del, commit, getKV, exportSnapshot } from '../src/lib/db';
import * as S from '../src/lib/sync/sync';
import { createKeyring, encryptJson, decryptJson } from '../src/lib/sync/crypto';

const loc = { driveId: 'd', folderId: 'f', name: 'Household Finance', owner: 'me' as const };
let key: CryptoKey, ring: any;
const tx = (id: string, amount: number, payee: string) => ({ id, accountId: 'a', date: '2026-11-01', amount, payee, categoryId: null, status: 'uncleared', createdAt: '2026-11-01', updatedAt: '' }) as any;

async function remoteSnapshot() {
  const f = remote.files.get(S.SNAPSHOT_PATH)!;
  return decryptJson<any>(key, JSON.parse(f.body));
}
/** Another device saves a change straight to "OneDrive". */
async function partnerSaves(mut: (s: any) => void) {
  const s = await remoteSnapshot();
  mut(s);
  s.revision += 1;
  const f = remote.files.get(S.SNAPSHOT_PATH)!;
  remote.files.set(S.SNAPSHOT_PATH, { body: JSON.stringify(await encryptJson(key, ring.keyId, s)), etag: `"p${++remote.n}"` });
  void f;
}

describe('sync', () => {
  beforeAll(async () => {
    const k = await createKeyring('household passphrase');
    key = k.key;
    ring = k.keyring;
    await S.connectLocation(loc);
    await S.persistKey(key, ring);
  });

  it('first save creates the file; later saves are conditional', async () => {
    await put('transactions', tx('t1', -1000, 'Bakery'));
    await S.syncNow();
    expect(S.status.phase).toBe('idle');
    expect(await db.pending.count()).toBe(0);
    const s = await remoteSnapshot();
    expect(s.data.transactions.map((t: any) => t.id)).toEqual(['t1']);
  });

  it('a stale save is rejected, rebased on the partner’s version and retried', async () => {
    await put('transactions', tx('t2', -2000, 'Mine'));
    await partnerSaves((s) => s.data.transactions.push({ ...tx('p1', -5000, 'Partner'), updatedAt: new Date().toISOString() }));
    await S.syncNow();
    const s = await remoteSnapshot();
    expect(s.data.transactions.map((t: any) => t.id).sort()).toEqual(['p1', 't1', 't2']);
    expect((await db.transactions.toArray()).map((t) => t.id).sort()).toEqual(['p1', 't1', 't2']);
    expect(await db.pending.count()).toBe(0);
  });

  it('an upload whose outcome was uncertain is not applied twice on retry', async () => {
    await put('transactions', tx('t3', -3000, 'Once'));
    remote.failNextAfterWrite = true;
    await S.syncNow(); // upload landed but the client saw an error
    expect(await db.pending.count()).toBe(1);
    await S.syncNow(); // retry: the remote already lists the op id
    const s = await remoteSnapshot();
    expect(s.data.transactions.filter((t: any) => t.id === 't3')).toHaveLength(1);
    expect(await db.pending.count()).toBe(0);
  });

  it('overlapping edits to the same record are offered for review', async () => {
    const before = (await db.transactions.get('p1'))!;
    await new Promise((r) => setTimeout(r, 5));
    await partnerSaves((s) => { const t = s.data.transactions.find((x: any) => x.id === 'p1'); t.payee = 'Partner edit'; t.updatedAt = new Date().toISOString(); });
    await put('transactions', { ...before, payee: 'My edit' });
    await S.syncNow();
    expect(S.status.conflicts.length).toBe(1);
    expect((await db.transactions.get('p1'))!.payee).toBe('My edit');
    await S.keepTheirs(S.status.conflicts[0]);
    await S.syncNow();
    expect((await remoteSnapshot()).data.transactions.find((t: any) => t.id === 'p1').payee).toBe('Partner edit');
    void exportSnapshot;
  });

  it('a regular check downloads nothing when nobody changed anything, and picks up a partner change when they did', async () => {
    await S.syncNow();
    const d0 = remote.downloads ?? 0;
    await S.syncNow();
    await S.syncNow();
    expect(remote.downloads ?? 0).toBe(d0); // only the file details were read
    expect(S.status.state.lastCheckAt).toBeTruthy();
    expect(S.status.state.remoteUpdatedBy).toBe('Partner Name');
    await partnerSaves((s) => s.data.transactions.push({ ...tx('p9', -700, 'Partner later'), updatedAt: new Date().toISOString() }));
    await S.syncNow();
    expect(remote.downloads ?? 0).toBe(d0 + 1);
    expect((await db.transactions.toArray()).some((t) => t.id === 'p9')).toBe(true);
  });

  // Overlapping changes are found by comparing versions, not clocks.
  const remoteTx = async (id: string) => (await remoteSnapshot()).data.transactions.find((t: any) => t.id === id);
  const mine = async (id: string, change: object) => put('transactions', { ...(await db.transactions.get(id))!, ...change });
  const partnerEdits = (id: string, change: object, at = '2020-01-01T00:00:00.000Z') =>
    partnerSaves((s) => Object.assign(s.data.transactions.find((t: any) => t.id === id), { updatedAt: at }, change));
  const partnerDeletes = (id: string) => partnerSaves((s) => { s.data.transactions = s.data.transactions.filter((t: any) => t.id !== id); });
  async function start(...rows: any[]) {
    await S.syncNow();
    await S.closeConflicts(S.status.conflicts);
    await commit(rows.map((r) => ({ table: 'transactions' as const, put: r })));
    await S.syncNow();
    expect(S.status.conflicts).toEqual([]);
  }

  it('finds an overlapping edit that was made offline before our last sync', async () => {
    await start(tx('c1', -5000, 'Original'));
    await mine('c1', { payee: 'My edit' });
    await partnerEdits('c1', { amount: -9900 }); // older time than our last sync
    await S.syncNow();
    expect(S.status.conflicts.map((c) => (c.remote as any).amount)).toEqual([-9900]);
    expect((await remoteTx('c1')).payee).toBe('My edit'); // ours is used until someone decides
    await S.keepTheirs(S.status.conflicts[0]);
    await S.syncNow();
    expect((await remoteTx('c1')).amount).toBe(-9900);
    expect((await remoteTx('c1')).payee).toBe('Original');
    expect(S.status.conflicts).toEqual([]);
  });

  it('a fast partner clock or an equal edit is not an overlapping change', async () => {
    await start(tx('c2', -100, 'A'), tx('c3', -100, 'A'));
    await partnerEdits('c2', { payee: 'B' }, '2099-01-01T00:00:00.000Z');
    await S.syncNow();
    await mine('c2', { payee: 'C' }); // starts from the partner's version
    await mine('c3', { payee: 'Same' });
    await partnerEdits('c3', { payee: 'Same' });
    await S.syncNow();
    expect(S.status.conflicts).toEqual([]);
    expect((await remoteTx('c2')).payee).toBe('C');
  });

  it('several edits to one record give one conflict, showing the latest edit', async () => {
    await start(tx('c4', -100, 'A'));
    await mine('c4', { payee: 'First' });
    await mine('c4', { payee: 'Second' });
    await partnerEdits('c4', { payee: 'Theirs' });
    await S.syncNow();
    expect(S.status.conflicts.map((c) => (c.op.record as any).payee)).toEqual(['Second']);
  });

  it('a deletion against an edit is offered for review, both ways', async () => {
    await start(tx('c5', -100, 'A'), tx('c6', -100, 'A'));
    await mine('c5', { payee: 'Mine' });
    await del('transactions', 'c6');
    await partnerDeletes('c5');
    await partnerEdits('c6', { payee: 'Theirs' });
    await S.syncNow();
    const by = (id: string) => S.status.conflicts.find((c) => c.op.key === id)!;
    expect(S.status.conflicts).toHaveLength(2);
    expect(by('c5').remote).toBeNull();
    await S.keepTheirs(by('c5'));
    await S.keepTheirs(by('c6'));
    await S.syncNow();
    expect(await remoteTx('c5')).toBeUndefined();
    expect((await remoteTx('c6')).payee).toBe('Theirs');
  });

  it('open conflicts survive a reload and are not raised again once decided', async () => {
    await start(tx('c7', -100, 'A'));
    await mine('c7', { payee: 'Mine' });
    await partnerEdits('c7', { payee: 'Theirs' });
    await S.syncNow();
    S.status.conflicts = []; // what a reload does to memory
    await S.loadState();
    expect(S.status.conflicts.map((c) => c.op.key)).toEqual(['c7']);
    await S.syncNow();
    expect(S.status.conflicts).toHaveLength(1);
    await S.dismissConflict(S.status.conflicts[0]);
    await S.loadState();
    expect(S.status.conflicts).toEqual([]);
    await partnerEdits('t1', { payee: 'Something else' });
    await S.syncNow();
    expect(S.status.conflicts).toEqual([]);
    expect((await remoteTx('c7')).payee).toBe('Mine');
  });

  it('a conflict the other person settles since then is dropped', async () => {
    await start(tx('c8', -100, 'A'));
    await mine('c8', { payee: 'Mine' });
    await partnerEdits('c8', { payee: 'Theirs' });
    await S.syncNow();
    expect(S.status.conflicts).toHaveLength(1);
    await partnerEdits('c8', { payee: 'Agreed' });
    await S.syncNow();
    expect(S.status.conflicts).toEqual([]);
    expect(await getKV('sync.conflicts')).toEqual([]);
    expect((await db.transactions.get('c8'))!.payee).toBe('Agreed');
  });

  it('an uncertain upload followed by another edit is not a conflict with ourselves', async () => {
    await start(tx('c9', -100, 'A'));
    await mine('c9', { payee: 'One' });
    remote.failNextAfterWrite = true;
    await S.syncNow();
    await mine('c9', { payee: 'Two' });
    await S.syncNow();
    expect(S.status.conflicts).toEqual([]);
    expect((await remoteTx('c9')).payee).toBe('Two');
  });

  it('keeping their version of a transfer restores both sides', async () => {
    const legs = [{ ...tx('l1', -100, 'T'), transferId: 'x' }, { ...tx('l2', 100, 'T'), transferId: 'x' }];
    await start(...legs);
    await commit([{ table: 'transactions', put: { ...legs[0], amount: -300 } }, { table: 'transactions', put: { ...legs[1], amount: 300 } }]);
    await partnerEdits('l2', { status: 'cleared' }); // the partner touched one side only
    await S.syncNow();
    expect(S.status.conflicts).toHaveLength(2);
    await S.keepTheirs(S.status.conflicts[0]);
    await S.syncNow();
    expect([(await remoteTx('l1')).amount, (await remoteTx('l2')).amount]).toEqual([-100, 100]);
    expect((await remoteTx('l2')).status).toBe('cleared');
    expect(S.status.conflicts).toEqual([]);
  });

  it('edits queued by an older app version still use the time of the last sync', async () => {
    await start(tx('d1', -100, 'A'), tx('d2', -100, 'A'));
    await mine('d1', { payee: 'Mine' });
    await mine('d2', { payee: 'Mine' });
    for (const op of await db.pending.toArray()) { delete op.base; await db.pending.put(op); }
    await partnerEdits('d1', { payee: 'Theirs' }, new Date(Date.now() + 1000).toISOString());
    await S.syncNow();
    expect(S.status.conflicts.map((c) => c.op.key)).toEqual(['d1']);
  });
});
