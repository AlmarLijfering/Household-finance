// OneDrive sync: one authoritative encrypted snapshot, conditional writes, op replay.
import { TABLES } from '../types';
import { deviceId } from '../util';
import { db, commit, exportSnapshot, loadSnapshot, applyOps, getKV, setKV } from '../db';
import type { Op, Snapshot } from '../types';
import { decryptJson, encryptJson, type Envelope, type Keyring } from './crypto';
import { buildModel, DEFAULT_SETTINGS } from '../calc/model';
import { opTouchesClosed } from '../calc/yearclose';
import { getMeta, download, upload, listChildren, PreconditionFailed, AuthRequired, ensureSubfolders, type Location, type DriveItem } from './graph';

export const SNAPSHOT_PATH = 'Data/household.json';
export const KEYRING_PATH = 'Data/keyring.json';

export interface SyncState {
  location?: Location;
  etag?: string | null;
  revision: number;
  appliedOps: string[];
  lastSyncAt?: string; // last time this device was in step with OneDrive
  lastCheckAt?: string; // last time this device looked at OneDrive (also when nothing had changed)
  remoteUpdatedAt?: string; // when the household file on OneDrive last changed
  remoteUpdatedBy?: string; // who saved it
  lastBackupAt?: string;
  lastReportAt?: string;
  lastReportRevision?: number;
  lastError?: string;
  reportError?: string;
}

/** Open conflicts are stored, so they survive a reload until someone decides. */
const CONFLICTS = 'sync.conflicts';

export type Phase = 'idle' | 'syncing' | 'publishing' | 'offline' | 'error' | 'locked' | 'signed-out' | 'not-set-up';
export interface Conflict {
  op: Op;
  remote: unknown; // the version on OneDrive that the local edit replaced (null: deleted there)
  transferId?: string; // both sides of a transfer are decided together
}

type Listener = () => void;
const listeners = new Set<Listener>();
export const status = {
  phase: 'not-set-up' as Phase,
  message: '',
  conflicts: [] as Conflict[],
  state: { revision: 0, appliedOps: [] } as SyncState
};
function emit(p: Partial<typeof status>) {
  Object.assign(status, p);
  listeners.forEach((l) => l());
}
export function subscribe(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---- key held in memory only after unlock (and as a non-extractable CryptoKey in IndexedDB) ----
let dataKey: CryptoKey | null = null;
let keyring: Keyring | null = null;
export const getKeys = () => ({ dataKey, keyring });
export function setKey(k: CryptoKey | null, ring: Keyring | null) {
  dataKey = k;
  keyring = ring;
}
export async function restoreKey(): Promise<boolean> {
  const k = await getKV<CryptoKey>('sync.key');
  const ring = await getKV<Keyring>('sync.keyring');
  if (k && ring) {
    setKey(k, ring);
    return true;
  }
  return false;
}
export async function persistKey(k: CryptoKey, ring: Keyring) {
  setKey(k, ring);
  await setKV('sync.key', k); // non-extractable: the raw key bytes cannot be read back out
  await setKV('sync.keyring', ring);
  const state = await getKV<SyncState>('sync.state');
  if (state?.location) await setKV('sync.source', state.location);
}
export async function forgetKey() {
  const state = await getKV<SyncState>('sync.state');
  if (state?.location && state.etag) await setKV('sync.source', state.location);
  setKey(null, null);
  await db.kv.delete('sync.key');
  await db.kv.delete('sync.keyring');
}

export async function loadState(): Promise<SyncState> {
  const s = (await getKV<SyncState>('sync.state')) ?? { revision: 0, appliedOps: [] };
  emit({ state: s, conflicts: (await getKV<Conflict[]>(CONFLICTS)) ?? [] });
  return s;
}
async function saveState(s: SyncState) {
  await setKV('sync.state', s);
  emit({ state: s });
}

/**
 * Read the household file. Looks at its details first and only downloads it when it changed
 * since this device last saw it, so frequent checks stay cheap.
 */
async function readRemote(loc: Location, knownEtag?: string | null): Promise<{ etag: string; snapshot: Snapshot | null; meta: DriveItem } | null> {
  const meta = await getMeta(loc, SNAPSHOT_PATH, 'id,eTag,lastModifiedDateTime,lastModifiedBy');
  if (!meta) return null;
  if (knownEtag && meta.eTag === knownEtag) return { etag: meta.eTag, snapshot: null, meta };
  const f = await download(loc, SNAPSHOT_PATH);
  if (!f) return null;
  const env = JSON.parse(new TextDecoder().decode(f.body)) as Envelope;
  if (!f.meta.eTag) throw new Error('OneDrive did not return a version for the household file. No changes were uploaded.');
  const snapshot = await decryptJson<Snapshot>(dataKey!, env, keyring ?? undefined);
  return { etag: f.meta.eTag!, snapshot, meta: f.meta };
}
function noteRemote(state: SyncState, meta?: DriveItem | null) {
  if (!meta) return;
  if (meta.lastModifiedDateTime) state.remoteUpdatedAt = meta.lastModifiedDateTime;
  const by = meta.lastModifiedBy?.user?.displayName;
  if (by) state.remoteUpdatedBy = by;
}

// A Web Lock also protects separate windows of the installed PWA.
let work = Promise.resolve();
function exclusive<T>(job: () => Promise<T>): Promise<T> {
  const run = () => typeof navigator !== 'undefined' && navigator.locks
    ? navigator.locks.request('pfm-household-sync', job) : job();
  const result = work.then(run);
  work = result.then(() => undefined, () => undefined);
  return result;
}

let running: Promise<void> | null = null;
/** Edits dropped because their year was closed on another device (shown in Years & archive). */
export let droppedForClosed = 0;
let again = false;

/** Sync now. Concurrent calls coalesce into one follow-up run. */
export function syncNow(opts: { publish?: () => Promise<void> } = {}): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await exclusive(() => syncOnce(opts));
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function syncOnce(opts: { publish?: () => Promise<void> }) {
  const state = await loadState();
  if (!state.location) return emit({ phase: 'not-set-up', message: 'OneDrive sync is not set up' });
  if (!dataKey) return emit({ phase: 'locked', message: 'Enter the household passphrase to sync' });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return emit({ phase: 'offline', message: 'Offline — changes are kept on this device' });
  emit({ phase: 'syncing', message: 'Syncing…' });
  const loc = state.location;
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await readRemote(loc, state.etag);
      if (!remote && state.etag) throw new Error('Household file missing. Check the OneDrive folder before syncing again.');
      state.lastCheckAt = new Date().toISOString();
      noteRemote(state, remote?.meta);

      // No network calls inside this transaction. An edit is either replayed and
      // included in this exact snapshot, or stays queued for the next upload.
      const captured = await db.transaction('rw', db.tables, async () => {
        let ops = await db.pending.orderBy('at').toArray();
        ops.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
        const incoming = remote?.snapshot;
        if (incoming) {
          validateSnapshot(incoming);
          const already = new Set(incoming.appliedOps);
          const done = ops.filter(o => already.has(o.opId));
          ops = ops.filter(o => !already.has(o.opId));
          const model = buildModel({ ...incoming.data, settings: incoming.data.settings?.[0] ?? DEFAULT_SETTINGS });
          const stale = ops.filter(o => opTouchesClosed(model, o));
          if (stale.length) {
            await setKV('closed.rejected', [...(await getKV<Op[]>('closed.rejected') ?? []), ...stale]);
            droppedForClosed += stale.length;
            ops = ops.filter(o => !stale.includes(o));
          }
          const found = findConflicts(incoming, ops, state.lastSyncAt);
          await loadSnapshot(incoming);
          await applyOps(ops);
          await rebasePending(incoming, ops);
          if (found.length) {
            const isNew = new Set(found.map(c => recordKey(c.op)));
            await setKV(CONFLICTS, [...(await getKV<Conflict[]>(CONFLICTS) ?? []).filter(c => !isNew.has(recordKey(c.op))), ...found]);
          }
          await db.pending.bulkDelete([...done, ...stale].map(o => o.opId));
        }
        await refreshConflicts(ops);
        const revision = incoming?.revision ?? state.revision;
        const applied = incoming?.appliedOps ?? state.appliedOps;
        const ids = ops.map(o => o.opId);
        const resave = await getKV<string>('sync.resave');
        const snapshot = ids.length || !remote || resave
          ? await exportSnapshot(revision + 1, [...applied, ...ids]) : null;
        return { snapshot, ids, revision, applied, resave };
      });
      const { snapshot: snap, ids, revision, applied } = captured;
      const open = (await getKV<Conflict[]>(CONFLICTS)) ?? [];
      if (open.length || status.conflicts.length) emit({ conflicts: open });
      if (remote) {
        state.etag = remote.etag;
        state.revision = revision;
        state.appliedOps = applied;
      }
      if (!snap) {
        state.lastSyncAt = new Date().toISOString();
        state.lastError = undefined;
        await saveState(state);
        if (remote?.snapshot || state.lastReportRevision !== revision) await publish(opts, state);
        return finishSync();
      }

      const env = await encryptJson(dataKey!, keyring!.keyId, snap);
      const body = new Blob([JSON.stringify(env)], { type: 'application/json' });
      try {
        const item = await upload(loc, SNAPSHOT_PATH, body, remote ? remote.etag : null);
        if (!item.eTag) throw new Error('OneDrive did not confirm the saved version. Edits remain queued for verification.');
        const saved = { ...state, etag: item.eTag, revision: snap.revision, appliedOps: snap.appliedOps,
          lastSyncAt: new Date().toISOString(), lastError: undefined };
        noteRemote(saved, item);
        await db.transaction('rw', db.pending, db.kv, async () => {
          await db.pending.bulkDelete(ids);
          if (captured.resave && captured.resave === await getKV('sync.resave')) await db.kv.delete('sync.resave');
          await setKV('sync.state', saved);
        });
        Object.assign(state, saved);
        emit({ state: saved });
        await maybeBackup(loc, state, body);
        await publish(opts, state);
        return finishSync();
      } catch (e) {
        if (e instanceof PreconditionFailed) continue; // someone saved in between: reload and replay
        throw e;
      }
    }
    throw new Error('OneDrive kept changing while saving. Try again in a moment.');
  } catch (e: any) {
    if (e instanceof AuthRequired) return emit({ phase: 'signed-out', message: e.message });
    if (/no longer in the keyring|OperationError/i.test(String(e?.message ?? e?.name))) {
      // The household key was rotated on another device: a new passphrase is needed.
      const latest = await readKeyring(loc).catch(() => null);
      if (latest && latest.ring.keyId !== keyring?.keyId) {
        await forgetKey();
        return emit({ phase: 'locked', message: 'The household passphrase was changed. Enter the new one to keep syncing.' });
      }
    }
    state.lastError = String(e?.message ?? e);
    await saveState(state);
    emit({ phase: navigator.onLine === false ? 'offline' : 'error', message: state.lastError });
  }
}

async function finishSync() {
  if (await db.pending.count() || await getKV('sync.resave')) {
    again = true;
    return emit({ phase: 'syncing', message: 'Saving newer changes…' });
  }
  emit({ phase: 'idle', message: status.conflicts.length ? 'Review overlapping changes' : 'Up to date' });
}

const recordKey = (op: Pick<Op, 'table' | 'key'>) => op.table + '/' + op.key;

/** Same content, whatever the order of the fields; the time of saving does not count. */
export function sameRecord(a: unknown, b: unknown): boolean {
  const plain = (v: any): any =>
    Array.isArray(v) ? v.map((x) => plain(x) ?? null)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => [k, plain(v[k])]))
        : v;
  const text = (v: any) => (v ? JSON.stringify(plain({ ...v, updatedAt: undefined })) : 'null');
  return text(a) === text(b);
}

function remoteRecords(remote: Snapshot) {
  const maps = new Map<string, Map<string, any>>();
  return (op: Pick<Op, 'table' | 'key'>): any => {
    let m = maps.get(op.table);
    if (!m) maps.set(op.table, (m = new Map(((remote.data as any)[op.table] ?? []).map((r: any) => [r.id, r]))));
    return m.get(op.key) ?? null;
  };
}

/** Pending edits per record, oldest first. */
function byRecord(ops: Op[]): Map<string, Op[]> {
  const out = new Map<string, Op[]>();
  for (const op of ops) {
    const list = out.get(recordKey(op));
    if (list) list.push(op);
    else out.set(recordKey(op), [op]);
  }
  return out;
}

/**
 * Records changed here and by someone else. The version on OneDrive is compared with the version
 * our first pending edit started from, never with the clock: an edit made offline can arrive long
 * after it was made, and the clocks of two devices differ.
 */
function findConflicts(remote: Snapshot, mine: Op[], since?: string): Conflict[] {
  const out: Conflict[] = [];
  const rest: Conflict[] = []; // changed only here
  const theirs = remoteRecords(remote);
  for (const list of byRecord(mine).values()) {
    const first = list[0];
    const last = list[list.length - 1];
    const r = theirs(first);
    const ids = [last.record, first.base, r].map((x: any) => x?.transferId as string | undefined);
    const c: Conflict = { op: last, remote: r, transferId: ids.find(Boolean) };
    if (sameRecord(r, last.kind === 'put' ? last.record : null)) continue; // both ended up with the same
    if (first.base !== undefined) {
      if (sameRecord(r, first.base)) {
        rest.push(c); // nobody else touched it
        continue;
      }
    } else {
      // queued by an earlier version of the app, without the version it started from
      if (!since || !(r ? r.updatedAt && r.updatedAt > since : first.existed)) continue;
    }
    out.push(c);
  }
  // Both sides of a transfer go together, or "keep theirs" would leave the two sides with different amounts.
  const transfers = new Set(out.map((c) => c.transferId).filter(Boolean));
  return [...out, ...rest.filter((c) => c.transferId && transfers.has(c.transferId))];
}

/** From now on the pending edits start from the version just received (and already reviewed). */
async function rebasePending(remote: Snapshot, ops: Op[]) {
  const theirs = remoteRecords(remote);
  const next = [...byRecord(ops).values()].map(([first]) => {
    first.base = theirs(first);
    first.existed = !!first.base;
    return first;
  });
  if (next.length) await db.pending.bulkPut(next);
}

/** Keep open conflicts in step: show our latest edit, and drop those the other person has settled since. */
async function refreshConflicts(ops: Op[]) {
  const open = await getKV<Conflict[]>(CONFLICTS);
  if (!open?.length) return;
  const pending = byRecord(ops);
  const next: Conflict[] = [];
  for (const c of open) {
    const mine = pending.get(recordKey(c.op));
    if (mine) next.push({ ...c, op: mine[mine.length - 1] });
    else {
      const now = await (db as any)[c.op.table].get(c.op.key);
      if (sameRecord(now, c.op.kind === 'put' ? c.op.record : null)) next.push(c);
    }
  }
  await setKV(CONFLICTS, next);
}

/** The conflicts decided together with this one: both sides of a transfer. */
export const conflictGroup = (c: Conflict, all = status.conflicts) =>
  c.transferId ? all.filter((x) => x.transferId === c.transferId) : [c];

/** Keep the other person's version of a conflicting record instead of ours. */
export async function keepTheirs(c: Conflict) {
  const group = conflictGroup(c);
  await commit(group.map((x) => (x.remote ? { table: x.op.table, put: x.remote } : { table: x.op.table, del: x.op.key })), 'Kept version from OneDrive');
  await closeConflicts(group);
}
export const dismissConflict = (c: Conflict) => closeConflicts(conflictGroup(c));
/** Mark conflicts as decided. */
export async function closeConflicts(done: Conflict[]) {
  const keys = new Set(done.map((c) => recordKey(c.op)));
  const conflicts = await db.transaction('rw', db.kv, async () => {
    const left = (await getKV<Conflict[]>(CONFLICTS) ?? []).filter((c) => !keys.has(recordKey(c.op)));
    await setKV(CONFLICTS, left);
    return left;
  });
  emit({ conflicts, ...(!conflicts.length && status.message === 'Review overlapping changes' ? { message: 'Review complete' } : {}) });
}

async function maybeBackup(loc: Location, state: SyncState, body: Blob) {
  const last = state.lastBackupAt ? Date.parse(state.lastBackupAt) : 0;
  if (Date.now() - last < 20 * 3600 * 1000) return;
  const stamp = new Date().toISOString().replace(/[:]/g, '').slice(0, 15);
  try {
    await upload(loc, `Backups/household-${stamp}-r${state.revision}.json`, body);
    state.lastBackupAt = new Date().toISOString();
    await saveState(state);
  } catch {
    /* a missed backup is retried after the next sync */
  }
}

async function publish(opts: { publish?: () => Promise<void> }, state: SyncState) {
  if (!opts.publish) return;
  emit({ phase: 'publishing', message: 'Publishing Excel reports…' });
  try {
    await opts.publish();
    state.lastReportAt = new Date().toISOString();
    state.lastReportRevision = state.revision;
    state.reportError = undefined;
  } catch (e: any) {
    // The previous report stays on OneDrive; we try again on the next sync.
    state.reportError = String(e?.message ?? e);
  }
  await saveState(state);
}

export async function listBackups(): Promise<DriveItem[]> {
  const s = await loadState();
  if (!s.location) return [];
  return (await listChildren(s.location, 'Backups')).filter((x) => x.name.endsWith('.json')).sort((a, b) => (b.lastModifiedDateTime ?? '').localeCompare(a.lastModifiedDateTime ?? ''));
}

export function validateSnapshot(s: Snapshot) {
  if (s?.format !== 'pfm-snapshot' || s.version !== 1 || !s.data || !Array.isArray(s.appliedOps) || !Number.isSafeInteger(s.revision))
    throw new Error('Unsupported or incomplete household backup.');
  for (const t of TABLES) {
    // Older versions predate these tables.
    if ((t === 'closedYears' || t === 'monthPlans') && !(t in s.data)) continue;
    const rows = s.data[t];
    if (!Array.isArray(rows) || rows.some(r => !r || typeof r.id !== 'string' || !r.id) ||
        new Set(rows.map(r => r.id)).size !== rows.length)
      throw new Error(`Invalid or duplicate records in ${t}.`);
  }
  if (s.data.transactions.some(t => !Number.isSafeInteger(t.amount) || !t.date || !t.accountId))
    throw new Error('Invalid transaction in the household backup.');
}

export async function restoreBackup(name: string) {
  return exclusive(async () => {
    const s = await loadState();
    if (!s.location || !dataKey) throw new Error('Sync is not unlocked');
    const f = await download(s.location, `Backups/${name}`);
    if (!f) throw new Error('Backup not found');
    const snap = await decryptJson<Snapshot>(dataKey, JSON.parse(new TextDecoder().decode(f.body)), keyring ?? undefined);
    await replaceHousehold(s, snap);
  });
}

export function restoreExport(snap: Snapshot) {
  return exclusive(async () => replaceHousehold(await loadState(), snap));
}

async function replaceHousehold(state: SyncState, snap: Snapshot) {
  validateSnapshot(snap);
  const loc = state.location;
  if (!loc) {
    await db.transaction('rw', db.tables, async () => {
      await setKV('restore.previous', await exportSnapshot(0, []));
      await loadSnapshot(snap);
      await db.pending.clear();
      await db.kv.bulkDelete(['sync.source', 'sync.resave', CONFLICTS]);
    });
    emit({ conflicts: [] });
    return;
  }
  const key = dataKey, ring = keyring;
  if (!key || !ring) throw new Error('Unlock sync before restoring.');
  if (await db.pending.count()) throw new Error('Sync pending edits before restoring. Nothing has been replaced.');
  emit({ phase: 'syncing', message: 'Verifying backup…' });
  try {
    const current = await readRemote(loc);
    if (!current?.snapshot || !current.etag) throw new Error('Could not verify the current household file.');
    validateSnapshot(current.snapshot);
    const encode = async (value: Snapshot) => new Blob(
      [JSON.stringify(await encryptJson(key, ring.keyId, value))], { type: 'application/json' });
    const path = `Backups/before-restore-${new Date().toISOString().replace(/[:.]/g, '')}-${crypto.randomUUID()}.json`;
    const backup = await encode(current.snapshot);
    await upload(loc, path, backup, null);
    const verify = await download(loc, path);
    if (!verify || new TextDecoder().decode(verify.body) !== await backup.text()) throw new Error('Could not verify the safety backup.');
    // Use replacement semantics, including deletions. Never merge a stale backup.
    const now = new Date().toISOString();
    const next = { ...snap, revision: current.snapshot.revision + 1, appliedOps: current.snapshot.appliedOps,
      savedBy: deviceId(), savedAt: now };
    const body = await encode(next);
    if (await db.pending.count()) throw new Error('New edits arrived. Sync them before restoring.');
    const saved = await upload(loc, SNAPSHOT_PATH, body, current.etag);
    if (!saved.eTag) throw new Error('OneDrive did not confirm the restored version. Sync again to verify.');
    const updated = { ...state, revision: next.revision, etag: saved.eTag, appliedOps: next.appliedOps,
      lastSyncAt: now, lastCheckAt: now, lastBackupAt: now, lastReportRevision: undefined, lastError: undefined };
    noteRemote(updated, saved);
    const pending = await db.transaction('rw', db.tables, async () => {
      // Commits made during the PUT are newer than the restore and stay queued.
      const edits = await db.pending.orderBy('at').toArray();
      await loadSnapshot(next);
      await db.kv.bulkDelete(['sync.resave', CONFLICTS]);
      edits.sort((a,b) => (a.sequence ?? 0) - (b.sequence ?? 0));
      await applyOps(edits);
      await rebasePending(next, edits);
      await setKV('sync.state', updated);
      return edits.length;
    });
    emit({ state: updated, conflicts: [], phase: 'idle', message: pending ? 'Restored · newer edits pending' : 'Backup restored' });
  } catch (e) {
    const message = e instanceof PreconditionFailed ? 'OneDrive changed. Refresh and review the latest version before restoring.' :
      e instanceof Error ? e.message : String(e);
    emit({ phase: 'error', message });
    throw new Error(message);
  }
}

/** Unlock is never permission to discard or merge an unrelated local ledger. */
export async function unlockExisting(key: CryptoKey, ring: Keyring) {
  const state = await loadState();
  const loc = state.location;
  if (!loc) throw new Error('Choose a household first.');
  const source = await getKV<Location>('sync.source');
  const same = source?.driveId === loc.driveId && source.folderId === loc.folderId;
  if (!state.etag && !same && (await db.pending.count() || await db.groups.count()))
    throw new Error('This device already contains household data. Keep it here and join from a separate browser profile, or back it up and clear the device first.');
  await persistKey(key, ring);
}

export async function connectLocation(loc: Location) {
  await ensureSubfolders(loc).catch(() => undefined); // editors may lack rights to create folders; ignore
  const s = await loadState();
  await saveState({ ...s, location: loc, etag: undefined, revision: 0, appliedOps: [] });
}
export async function disconnect() {
  const s = await loadState();
  await forgetKey();
  await db.kv.delete(CONFLICTS);
  await saveState({ revision: s.revision, appliedOps: [] });
  emit({ conflicts: [], phase: 'not-set-up', message: 'OneDrive sync is not set up' });
}

export async function readKeyring(loc: Location): Promise<{ ring: Keyring; etag: string } | null> {
  const f = await download(loc, KEYRING_PATH);
  if (!f) return null;
  return { ring: JSON.parse(new TextDecoder().decode(f.body)), etag: f.meta.eTag! };
}
export async function writeKeyring(loc: Location, ring: Keyring, etag: string | null) {
  await upload(loc, KEYRING_PATH, new Blob([JSON.stringify(ring, null, 2)], { type: 'application/json' }), etag);
}

/** Upload the full current state now (used right after a key rotation). */
export async function forceResave() {
  // A re-encryption is not an edit to every row. Use the same atomic capture
  // as regular uploads, preserving changes that arrive on another device.
  await setKV('sync.resave', crypto.randomUUID());
  return syncNow();
}
