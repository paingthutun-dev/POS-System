/* sync.js — Stage 5b sync engine (Dexie outbox + delta pull + tombstones).
   Replaces the 1.0.5–1.0.20 push-all / pull-all / cloud-wins engine:
   - pushCloud() / schedulePush() / flushPush() / flushPendingPush() are
     gone. The outbox (Dexie, one entry per change) is the only writer.
   - pullCloud() / cloudToLocal() / cloudHasRows() are gone. pullAll()
     MERGES — it never replaces the local database (audit C-1).
   - sbDelete() is gone: deletes go through sync_delete() via the outbox.
   - The Stage-4 held-sale outbox (localStorage posHtmlOutbox.v1) is
     adopted by the migration (database.js) and flushed by this worker.
   - wipe_shop_data() is deliberately NOT used by the reset flush: it
     deletes server orders too, and a restore must keep the
     server's sales history (Stage 4 decision). The reset flush deletes
     only stale client-owned rows, via sync_delete(). */
'use strict';

let syncState = 'offline';
let syncTimer = null;      /* debounce for scheduleFlush (800 ms) */
let flushTimer = null;     /* backoff retry timer */
let flushRunning = false;
let manualSyncing = false;
let syncCounts = { pending: 0, failed: 0, blocked: 0, reset: 0 };
let lastSyncAt = null;     /* ms epoch of the last successful pull */
let lastPullEmpty = false; /* the last pull found no rows in any table */
let syncIncomplete = false; /* a count guard failed on the last pull */
let flushBackoffStep = 0;
const BACKOFF_MS = [5000, 30000, 120000, 600000, 1800000];
const PULL_PAGE = 500;
const STALE_DAYS = 90;

/* Pushed-ids watermark: rows a role may INSERT but not UPDATE (a
   cashier's expenses) are sent only while they are new. Once a row is
   pushed, its id is recorded here (per shop) so a later change never
   re-sends it as an upsert — a re-send would be an UPDATE and RLS would
   reject it with 403. With the outbox a row is sent once per change, so
   the watermark only matters for the cashier-expenses case now.
   Cleared on shop switch, restore, and reset. */
const PUSHED_KEY = 'posHtmlPushed.v1';
function loadPushed(){
  try{
    const d = JSON.parse(localStorage.getItem(PUSHED_KEY) || 'null');
    if(d && d.shopId === activeShopId && d.ids && typeof d.ids === 'object') return { orders: d.ids.orders || [], expenses: d.ids.expenses || [], movements: d.ids.movements || [] };
  }catch(e){}
  return { orders: [], expenses: [], movements: [] };
}
function savePushed(ids){
  try{ localStorage.setItem(PUSHED_KEY, JSON.stringify({ shopId: activeShopId, ids: ids })); }catch(e){}
}
function clearPushed(){ try{ localStorage.removeItem(PUSHED_KEY); }catch(e){} }

/* Held-sale outbox (Stage 4, localStorage). Read ONLY by the migration
   (database.js migrateLocalToIdb), which adopts these entries into the
   Dexie outbox and then deletes this key. Nothing else touches it. */
const OUTBOX_KEY = 'posHtmlOutbox.v1';
function loadOutbox(){
  try{
    const d = JSON.parse(localStorage.getItem(OUTBOX_KEY) || 'null');
    /* 1.0.23 (LATENT-1): the migration runs before any shop is resolved
       (activeShopId is always null then), so the old shopId check made
       the adoption dead code — every held sale was deleted unadopted.
       With no shop resolved yet, adopt all held entries (they belong to
       this device's pre-migration shop); once a shop is set, the filter
       still applies. */
    if(d && Array.isArray(d.items) && (!activeShopId || d.shopId === activeShopId)) return d.items;
  }catch(e){}
  return [];
}

/* Last sync error, for diagnosis (1.0.15): the failing table + the HTTP
   status + the server's own message, so a "Sync failed" can be named
   instead of guessed. Stored locally only; shown under the status line
   in Settings → Cloud sync while the status is failed. */
function saveLastSyncError(table, err){
  try{
    var msg = String((err && err.message) || err || '');
    /* 1.0.23 (D7): RPC errors read 'rpc <fn> <status> …', not 'sb <status>'
       — parse both, and strip either prefix from the detail line. */
    var m = msg.match(/(?:rpc \S+ |sb )(\d{3})/);
    localStorage.setItem('posHtmlLastSyncError.v1', JSON.stringify({ table: table, status: (m ? m[1] : ''), detail: msg.replace(/^(?:sb \d{3}|rpc \S+ \d{3})\s*/, '').slice(0, 200), at: new Date().toISOString() }));
  }catch(e){}
  updateSyncErrorDetail();
}
function clearLastSyncError(){ try{ localStorage.removeItem('posHtmlLastSyncError.v1'); }catch(e){} updateSyncErrorDetail(); }
function loadLastSyncError(){ try{ var raw = localStorage.getItem('posHtmlLastSyncError.v1'); return raw ? JSON.parse(raw) : null; }catch(e){ return null; } }
function updateSyncErrorDetail(){
  var el = document.getElementById('syncErrorDetail');
  if(!el) return;
  var err = loadLastSyncError();
  /* 1.0.23 (S4): the detail line covers pull failures too
     ('incomplete'), not only outbox failed/blocked — a pull that names
     its table is diagnosable on the phone. */
  if(err && (syncState === 'failed' || syncState === 'blocked' || syncState === 'incomplete')){
    el.hidden = false;
    el.textContent = err.table + (err.status ? ' · ' + err.status : '') + (err.detail ? ' · ' + err.detail : '');
  } else el.hidden = true;
}

/* ================= sync log ================= */
/* sync_log (IndexedDB, capped at 200 rows, oldest pruned) records failed
   entries, conflicts, blocks and resets — the failed-sync log view reads
   it. Never throws: logging must not break the sync it records. */
function logSyncEvent(entry, status, error){
  if(!USE_IDB) return;
  const row = { created_at: Date.now(), status: status, op: (entry && entry.op) || null, table: (entry && entry.table) || null, rpc: (entry && entry.rpc) || null, row_id: (entry && (entry.row_id || entry.localOrderId)) || null, error: (error || '').slice(0, 300), attempts: (entry && entry.attempts) || 0 };
  idb.table('sync_log').add(row).then(function(){
    return idb.table('sync_log').count().then(function(n){
      if(n <= 200) return;
      return idb.table('sync_log').orderBy('id').limit(n - 200).delete();
    });
  }).catch(function(e){ logSwallowed('syncLog', e); });
}

/* ================= flush scheduling ================= */
function scheduleFlush(){
  if(!USE_IDB || !authSession) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(function(){ flushOutbox(); }, 800);
}
function stopFlushTimer(){
  clearTimeout(syncTimer); syncTimer = null;
  clearTimeout(flushTimer); flushTimer = null;
}
function scheduleFlushRetry(){
  /* Backoff 5 s → 30 s → 2 min → 10 min → 30 min, then every 30 min. */
  const delay = BACKOFF_MS[Math.min(flushBackoffStep, BACKOFF_MS.length - 1)];
  flushBackoffStep++;
  clearTimeout(flushTimer);
  flushTimer = setTimeout(function(){ flushOutbox(); }, delay);
}

/* 1.0.23 (D5): flush–pull race. manualSync / switchBranch start a pull
   right after their own flush call — if the 60 s timer / `online` /
   debounced flush is already running, that call returns false at the
   flushRunning guard and the pull still runs, merging while the other
   flush pushes, deletes outbox entries and marks rows synced. Wait for
   the in-flight flush to finish first (bounded: a stuck flush must
   never wedge Sync now). */
function waitForFlushIdle(){
  return new Promise(function(resolve){
    let waited = 0;
    const tick = function(){
      if(!flushRunning || waited >= 10000) return resolve();
      waited += 100;
      setTimeout(tick, 100);
    };
    tick();
  });
}

/* ================= the flush worker ================= */
/* Reads pending entries in seq order, in three phases (catalog upserts →
   RPC ops → deletes). One entry at a time. Permanent failure (4xx) →
   entry failed, log, continue. Transient (network, 5xx, 429) → stop,
   keep the rest pending, retry with backoff. 401 → the session died
   (handleAuthError redirects) → stop. 403 → the membership is gone
   (suspended) → entries blocked → stop. 1.0.30 (b): a 403 with a LIVE
   membership (fresh server probe) is about that one entry, not the
   membership — it fails just that entry (named in the last-error slot
   + failed log) and the flush continues, on EVERY 403 in the run.
   (1.0.22 failed only the first such 403 and blocked everything on
   the second — a cashier's phone full of role-403s for products /
   settings then blocked the whole outbox, including sales. Only a
   403 with no live membership blocks everything now.) */
function flushOutbox(opts){
  opts = opts || {};
  if(flushRunning) return Promise.resolve(false);
  if(!USE_IDB || !authSession) return Promise.resolve(false);
  flushRunning = true;
  setSyncStatus('syncing');
  return idb.table('outbox').where('status').equals('pending').sortBy('seq')
    .then(function(entries){
      entries = entries || [];
      if(!entries.length){ flushRunning = false; return updateSyncCounts().then(function(){ if(syncCounts.failed === 0 && syncCounts.blocked === 0 && !syncIncomplete) clearLastSyncError(); setSyncStatus(computeStatus()); return true; }); }
      const reset = entries.find(function(e){ return e.op === 'reset'; });
      const start = reset
        ? flushResetEntry(reset).then(function(){
            return dropSupersededEntries(reset, entries);
          }).then(function(){
            /* Pending sales survive a reset (their orders survived the
               restore by design) — flush them after the reset. */
            /* 1.0.23 (D8): every pending RPC flushes after the reset,
               not just sales — movement/receive/transfer/reverse/
               set_min_stock RPCs too (their rows survived the restore). */
            return entries.filter(function(e){ return e.seq !== reset.seq && e.op === 'rpc'; });
          })
        : Promise.resolve(entries);
      return start.then(function(list){
        const upserts = list.filter(function(e){ return e.op === 'upsert'; });
        const rpcs = list.filter(function(e){ return e.op === 'rpc'; });
        const deletes = list.filter(function(e){ return e.op === 'delete'; });
        /* 1.0.23 (D11): an entry whose op the worker does not know used
           to be silently skipped here — never flushed, never failed,
           never counted, stuck pending forever. Run it through
           flushEntry, which rejects unknown ops so the entry ends
           failed (named, logged) instead. */
        const other = list.filter(function(e){ return e.op !== 'upsert' && e.op !== 'rpc' && e.op !== 'delete'; });
        const ordered = upserts.concat(rpcs).concat(deletes).concat(other);
        let stopped = false;
        let chain = Promise.resolve();
        ordered.forEach(function(entry){
          chain = chain.then(function(){
            if(stopped) return;
            return flushEntry(entry).then(function(res){ if(res === 'stop') stopped = true; });
          });
        });
        return chain.then(function(){
          flushRunning = false;
          if(!stopped) flushBackoffStep = 0;
          return updateSyncCounts().then(function(){
            /* 1.0.23 (S4): a pull failure recorded in the last-error slot
               survives the flush — the old clear wiped it whenever the
               outbox was clean, even while syncIncomplete was true. */
            if(syncCounts.failed === 0 && syncCounts.blocked === 0 && !syncIncomplete) clearLastSyncError();
            if(stopped){ scheduleFlushRetry(); setSyncStatus(computeStatus()); return false; }
            /* A successful flush changes server state (sales, stock) —
               pull the delta so the mirror converges (unless the caller
               just pulled, e.g. initialSync / manualSync). */
            if(opts.pullAfter === false){ setSyncStatus(computeStatus()); return true; }
            return pullAll({ delta: true }).catch(function(){ return false; }).then(function(){
              setSyncStatus(computeStatus());
              /* Stage 5c: a successful sync changes server state — re-run
                 the open report / dashboard on the fresh numbers. */
              if(typeof onSyncCompleted === 'function'){ try{ onSyncCompleted(); }catch(e){} }
              return true;
            });
          });
        });
      });
    })
    .then(function(res){
      /* 1.0.31: backstop sweep — runs on every flush completion (success
         or stopped, including the empty-outbox early return above, which
         resolves through this .then). A flush that just succeeded may
         have cleared rows whose failed duplicates are still queued; drop
         the stale ones. The flush result passes through untouched, and
         the sweep never throws (it resolves 0 on any failure). */
      return sweepStaleUpserts().then(function(){ return res; });
    })
    .catch(function(e){
      /* 1.0.23 (D3): the old catch reset the guard and set the status
         but recorded nothing and scheduled no retry — a reset-phase
         failure (or a Dexie failure inside a flushEntry branch) vanished
         until the 60 s timer or the next change happened to retry it. */
      flushRunning = false;
      console.warn('[sync] flush failed', e);
      saveLastSyncError('flush', e);
      logSyncEvent(null, 'failed', String((e && e.message) || e).slice(0, 200));
      scheduleFlushRetry();
      setSyncStatus(computeStatus());
      /* 1.0.31: sweep even on a failed flush — a failed entry's row
         stays _dirty, so the helper keeps it; only rows already proven
         clean (by an earlier pull) can drop here. */
      return sweepStaleUpserts().then(function(){ return false; });
    });
}

function classifyFlushError(err){
  if(!err) return 'permanent';
  if(isNetworkError(err)) return 'transient';
  const msg = String(err.message || err);
  /* 1.0.23 (D6b): the session dying mid-flush ('no session' from sbRpc)
     is an auth stop, not a permanent failure — a sale must never be
     Failed because the token expired while its flush was running. */
  if(msg.indexOf('no session') >= 0) return 'auth';
  const m = msg.match(/(?:rpc \S+ |sb )(\d{3})/);
  const status = m ? Number(m[1]) : 0;
  if(status === 401) return 'auth';
  if(status === 403) return 'blocked';
  if(status === 429 || status >= 500) return 'transient';
  if(status >= 400) return 'permanent';
  return 'permanent';
}

function flushEntry(entry){
  entry.attempts = (entry.attempts || 0) + 1;
  entry.last_attempt_at = Date.now();
  const run = entry.op === 'upsert' ? flushUpsert(entry)
    : entry.op === 'delete' ? flushDelete(entry)
    : entry.op === 'rpc' ? flushRpc(entry)
    /* 1.0.23 (D11): an unknown op used to resolve as success and be
       deleted — silently dropping work. Fail it (named, logged) instead. */
    : Promise.reject(new Error('unknown outbox op ' + (entry.op || '')));
  return run.then(function(){
    return idb.table('outbox').delete(entry.seq).then(function(){
      updateReservationCache();
      return 'ok';
    });
  }).catch(function(err){
    const kind = classifyFlushError(err);
    if(kind === 'transient' || kind === 'auth'){
      return idb.table('outbox').put(entry).then(function(){ return 'stop'; });
    }
    if(kind === 'blocked'){
      /* 1.0.30 (b): a 403 used to block every pending entry while hiding
         which call failed — the phone then showed only "no permission
         (28)" with no way to learn more. Record the failing call first
         (last-error slot + sync log), then decide with a fresh server
         probe: a LIVE membership means the 403 is about THIS entry, so
         fail just it (named in the failed log) and let the flush
         continue — on EVERY 403 in the run, not just the first (1.0.22
         blocked everything on the second 403, so a cashier's phone full
         of role-403s for products / settings blocked the whole outbox,
         including sales). Only a dead membership blocks everything. A
         probe that cannot tell falls back to the cached verdict. */
      saveLastSyncError(entry.table || entry.rpc || '', err);
      return probeActiveMembership().then(function(live){
        if(live === null) live = hasActiveMembership();
        if(live){
          entry.status = 'failed';
          entry.last_error = String((err && err.message) || err || '').slice(0, 300);
          return idb.table('outbox').put(entry).then(function(){
            logSyncEvent(entry, 'failed', entry.last_error);
            if(entry.op === 'rpc' && entry.rpc === 'complete_sale') markSaleFailed(entry, entry.last_error);
            if(entry.op === 'rpc' && (entry.rpc === 'record_stock_movement' || entry.rpc === 'transfer_stock' || entry.rpc === 'receive_purchase_order' || entry.rpc === 'reverse_movement')) markMovementFailed(entry, entry.last_error);
            updateReservationCache();
            return 'failed';
          });
        }
        logSyncEvent(entry, 'blocked', String((err && err.message) || err || '').slice(0, 300));
        return markEntriesBlocked().then(function(){ return 'stop'; });
      });
    }
    /* Permanent failure: the entry is failed (not retried forever), the
       user is told (failed-sync log + Dashboard banner), the flush
       continues with the next entry. Record it in the 1.0.15 last-error
       slot too, so the Settings detail line names the failing table. */
    entry.status = 'failed';
    entry.last_error = String((err && err.message) || err || '').slice(0, 300);
    return idb.table('outbox').put(entry).then(function(){
      logSyncEvent(entry, 'failed', entry.last_error);
      saveLastSyncError(entry.table || entry.rpc || '', err);
      if(entry.op === 'rpc' && entry.rpc === 'complete_sale') markSaleFailed(entry, entry.last_error);
      if(entry.op === 'rpc' && (entry.rpc === 'record_stock_movement' || entry.rpc === 'transfer_stock' || entry.rpc === 'receive_purchase_order' || entry.rpc === 'reverse_movement')) markMovementFailed(entry, entry.last_error);
      updateReservationCache();
      return 'failed';
    });
  });
}

function flushUpsert(entry){
  /* 1.0.23 (D6a): sbUpsertReturn resolves [] when the session is gone —
     without this guard the row would be marked synced and the entry
     deleted without ever reaching the server. */
  if(!authSession) return Promise.reject(new Error('no session'));
  /* Cashiers may INSERT expenses but not UPDATE them (RLS): an expense
     already pushed is never re-sent (the old watermark rule). */
  if(entry.table === 'expenses' && !can('expenses_manage')){
    const pushed = loadPushed();
    if(pushed.expenses.indexOf(entry.row_id) >= 0) return Promise.resolve(null);
  }
  const rows = [entry.payload];
  const send = entry.table === 'products' ? sbUpsertProductsReturn(rows) : sbUpsertReturn(entry.table, rows, entry.conflict || 'id');
  return send.then(function(written){
    const w = (written && written[0]) || null;
    markRowSynced(entry.table, entry.row_id, w && w.updated_at);
    if(entry.table === 'expenses'){
      const pushed = loadPushed();
      if(pushed.expenses.indexOf(entry.row_id) < 0){ pushed.expenses.push(entry.row_id); savePushed(pushed); }
    }
    return null;
  });
}

function flushDelete(entry){
  return sbRpc('sync_delete', { p_shop_id: activeShopId, p_branch_id: activeBranchId, p_table: entry.table, p_row_id: String(entry.row_id) });
}

function flushRpc(entry){
  return sbRpc(entry.rpc, entry.payload || {}).then(function(res){
    return applyRpcReply(entry, res);
  });
}

/* The RPC's reply, applied to the local mirror. Dispatched by the
   entry's kind; the per-kind appliers live in their domain files
   (sales.js / inventory.js). */
function applyRpcReply(entry, res){
  if(entry.kind === 'sale') return applySaleSummary(entry, res);
  if(entry.kind === 'movement') return applyMovementReply(entry, res);
  if(entry.kind === 'reverse') return applyReverseReply(entry, res);
  if(entry.kind === 'transfer') return applyTransferReply(entry, res);
  if(entry.kind === 'receive') return applyReceiveReply(entry, res);
  if(entry.kind === 'set_min_stock') return refreshBranchMinStock(entry.payload && entry.payload.p_product_id);
  return Promise.resolve();
}

/* A failed sale is Failed, not lost: it stays in Orders with the reason
   until the cashier retries (same idempotency key) or discards it. The
   reservation releases automatically — the entry is no longer pending. */
function markSaleFailed(entry, error){
  const order = DB && DB.orders ? DB.orders.find(function(o){ return o.id === entry.localOrderId; }) : null;
  if(!order) return;
  order.status = 'Failed';
  order.syncError = friendlySyncError(error);
  save();
  renderCurrent();
}
function markMovementFailed(entry, error){
  const m = DB && DB.movements ? DB.movements.find(function(x){ return x.id === entry.localMovementId; }) : null;
  if(!m) return;
  m.syncStatus = 'failed';
  m.syncError = friendlySyncError(error);
  save();
  renderCurrent();
}
/* A raw flush error ("rpc complete_sale 400 {...}") is never shown to a
   Myanmar user — the mapped message is, with the server text in the log. */
function friendlySyncError(error){
  const fake = { message: error || '' };
  try{ return mapRpcError(fake); }catch(e){ return t('sync.failed'); }
}

/* Mark one local row synced (flush success): clear _dirty, record the
   server's updated_at as the new base, in memory and in the store. */
function markRowSynced(table, rowId, updatedAt){
  const meta = TABLE_META[table];
  if(!meta) return;
  if(table === 'app_settings'){
    if(DB && DB.settings){ DB.settings._dirty = 0; if(updatedAt) DB.settings._base_updated_at = updatedAt; }
    idb.table('app_settings').toArray().then(function(rows){
      const row = rows[0]; if(!row) return;
      row._dirty = 0; if(updatedAt) row._base_updated_at = updatedAt;
      return idb.table('app_settings').put(row);
    }).then(function(){ return dropStaleUpserts('app_settings', activeShopId); }).catch(function(e){ logSwallowed('markRowSynced', e); });
    return;
  }
  const arr = DB ? DB[meta.arr] : null;
  const row = arr ? arr.find(function(r){ return String(r.id) === String(rowId); }) : null;
  if(row){ row._dirty = 0; if(updatedAt) row._base_updated_at = updatedAt; }
  idb.table(table).get(rowId).then(function(stored){
    if(!stored) return;
    stored._dirty = 0; if(updatedAt) stored._base_updated_at = updatedAt;
    return idb.table(table).put(stored);
    /* 1.0.31: the push just succeeded, so any failed/blocked upsert for
       this row is a stale duplicate of what the server now has — drop
       it once the stored put has landed (the helper's stored-row
       check then sees _dirty 0). Runs even when no stored row exists:
       the in-memory row was just cleared, which is proof enough. */
  }).then(function(){ return dropStaleUpserts(table, rowId); }).catch(function(e){ logSwallowed('markRowSynced', e); });
}

/* ================= 1.0.31 — stale failed-sync auto-cleanup ================= */
/* Nann's phone held 8 failed outbox entries (7 products + 1 app_settings,
   all sb 403) that no phone-side step could clear: the owner account's
   Failed-syncs list shows nothing, so nobody could Retry/Discard them.
   1.0.30 stops NEW bad entries; this drops the stale ones the moment the
   row is provably in sync with the server — i.e. its _dirty is 0, which
   only happens after a successful push (markRowSynced) or after a pull
   merge compared the row with the server and took the server's value
   (mergeTable). The entry's payload is then a duplicate of what the
   server already has, so deleting it loses nothing. */
function dropStaleUpserts(table, rowId){
  /* Never throw, never block the caller: every failure resolves 0. */
  try{
    if(!USE_IDB || !table || rowId == null || String(rowId) === '') return Promise.resolve(0);
    const meta = TABLE_META[table];
    if(table !== 'app_settings' && (!meta || !meta.arr)) return Promise.resolve(0);
    return idb.table('outbox').where('status').anyOf(['failed', 'blocked']).toArray().then(function(entries){
      const stale = (entries || []).filter(function(e){
        /* GUARDS — all must hold, or the entry is kept:
           op is 'upsert' (never 'rpc', 'delete' or 'reset'); status is
           'failed' or 'blocked' (never 'pending'); the row matches this
           (table, rowId); and the entry belongs to this shop (entries
           with no shop recorded predate shop resolution — keep the
           shop check permissive for those). */
        if(e.op !== 'upsert') return false;
        if(e.table !== table || String(e.row_id) !== String(rowId)) return false;
        if(e.shop_id && activeShopId && String(e.shop_id) !== String(activeShopId)) return false;
        return true;
      });
      if(!stale.length) return 0;
      /* The row must exist AND be clean. The stored row is the proof
         that survives a reload; the in-memory row is the proof at merge
         time, when the stored put has not landed yet (mergeTable calls
         this while storePuts are still queued). Either one clean is
         proof the row matches the server — _dirty is only cleared by a
         successful push or a server-compared merge. A row missing in
         both places, or dirty in both, keeps its entries: when in
         doubt, keep the entry. */
      let memRow = null;
      if(table === 'app_settings'){
        memRow = (DB && DB.settings) || null;
      } else if(meta && meta.arr){
        const arr = DB ? DB[meta.arr] : null;
        memRow = arr ? (arr.find(function(r){ return String(r.id) === String(rowId); }) || null) : null;
      }
      const storedP = table === 'app_settings'
        ? idb.table('app_settings').get(rowId).then(function(stored){
            if(stored) return stored;
            /* Fall back to the shop's row however it is keyed (mirrors
               markRowSynced's rows[0] read). */
            return idb.table('app_settings').toArray().then(function(rows){
              return (rows || []).find(function(r){ return String(r.shopId) === String(rowId); }) || rows[0] || null;
            });
          })
        : idb.table(table).get(rowId);
      return storedP.then(function(stored){
        const memClean = !!memRow && memRow._dirty === 0;
        const storedClean = !!stored && stored._dirty === 0;
        if(!memRow && !stored) return 0;
        if(!memClean && !storedClean) return 0;
        return idb.table('outbox').bulkDelete(stale.map(function(e){ return e.seq; })).then(function(){
          stale.forEach(function(e){
            try{
              logSyncEvent(e, 'discarded', 'stale — row already in sync with server');
              /* Mirror auditDiscard(): action 'sync.outbox_discarded',
                 entity 'outbox', entityId the entry seq, next the entry
                 identity, details the reason + attempts, occurred_at
                 the entry's created_at — so the row is dated when the
                 entry was queued, not when it was dropped. Best effort:
                 logAudit never throws and never blocks. */
              logAudit('sync.outbox_discarded', 'outbox', String(e.seq), null,
                {op: e.op, table: e.table, rpc: e.rpc || null, row_id: e.row_id || null},
                {reason: 'stale — row already in sync with server', attempts: e.attempts || 0},
                e.created_at || null);
            }catch(err){ logSwallowed('dropStaleAudit', err); }
          });
          return updateSyncCounts().then(function(){ return stale.length; });
        });
      });
    }).catch(function(e){ logSwallowed('dropStaleUpserts', e); return 0; });
  }catch(e){ logSwallowed('dropStaleUpserts', e); return Promise.resolve(0); }
}

/* Backstop sweep: after a flush or a pull, drop every failed/blocked
   upsert whose row is already clean — covering the paths the direct
   call sites miss (a row whose _dirty cleared on an earlier pull that
   predates 1.0.31, and the non-dirty / !local merge branches, which
   deliberately do not call dropStaleUpserts). One outbox query + one
   row lookup per candidate, all deletions through the helper's guards
   above — nothing is deleted except through dropStaleUpserts. */
function sweepStaleUpserts(){
  try{
    if(!USE_IDB) return Promise.resolve(0);
    return idb.table('outbox').where('status').anyOf(['failed', 'blocked']).toArray().then(function(entries){
      const keys = {};
      (entries || []).forEach(function(e){
        if(e.op !== 'upsert' || !e.table || e.row_id == null) return;
        keys[e.table + ':' + String(e.row_id)] = { table: e.table, row_id: e.row_id };
      });
      const list = Object.keys(keys).map(function(k){ return keys[k]; });
      let chain = Promise.resolve(0);
      list.forEach(function(item){
        chain = chain.then(function(n){
          return dropStaleUpserts(item.table, item.row_id).then(function(d){ return n + d; });
        });
      });
      return chain;
    }).catch(function(e){ logSwallowed('sweepStaleUpserts', e); return 0; });
  }catch(e){ logSwallowed('sweepStaleUpserts', e); return Promise.resolve(0); }
}

/* ================= blocked (suspended member) ================= */
/* A 403 on any flush call, or a membership resolution with no membership
   for the shop, marks the shop's pending entries BLOCKED — not failed,
   not deleted. They belong to the shop, not to the suspended user. If a
   different, authorized member signs in on the same device, the flush
   resumes under their session. */
function markEntriesBlocked(){
  if(!USE_IDB) return Promise.resolve();
  return idb.table('outbox').where('status').equals('pending').toArray().then(function(entries){
    return Promise.all((entries || []).map(function(e){ e.status = 'blocked'; return idb.table('outbox').put(e); }));
  }).then(function(){
    logSyncEvent(null, 'blocked', 'membership suspended or access removed');
    return updateSyncCounts();
  });
}
function unblockEntries(){
  if(!USE_IDB) return Promise.resolve();
  return idb.table('outbox').where('status').equals('blocked').toArray().then(function(entries){
    return Promise.all((entries || []).map(function(e){ e.status = 'pending'; e.attempts = 0; return idb.table('outbox').put(e); }));
  }).then(function(){ return updateSyncCounts(); });
}

/* ================= reset (backup restore) ================= */
/* Flushing a reset entry: purge the shop's tombstones first (otherwise
   the re-pushed ids hit trg_no_resurrect), delete server rows of the
   client-owned tables that are NOT in the restored set, then upsert the
   restored rows. Server-owned tables (orders, movements, stock,
   refunds) are NEVER touched — a restore keeps the
   server's sales history (Stage 4 decision). */
function flushResetEntry(entry){
  /* 1.0.23 (D6a): same hole as flushUpsert — sbUpsert resolves empty
     with no session, and upsertLocalCatalogRows would mark every
     restored row synced without sending it. */
  if(!authSession) return Promise.reject(new Error('no session'));
  const reason = (entry.payload && entry.payload.reason) || 'restore';
  return sbRpc('sync_purge_tombstones', { p_shop_id: activeShopId })
    .then(function(){ return deleteStaleServerRows(); })
    .then(function(){ return upsertLocalCatalogRows(); })
    .then(function(){
      clearPushed();
      logSyncEvent(entry, 'ok', 'reset ' + reason);
      return idb.table('outbox').delete(entry.seq);
    });
}

const RESET_TABLES = ['products', 'customers', 'staff', 'expenses', 'suppliers', 'purchase_orders', 'purchase_order_items'];
function deleteStaleServerRows(){
  /* Server ids per client-owned table, minus the ids in the restored
     local set: those rows are gone from the shop and must not come back
     on the next pull. One GET per table (ids only), then a sync_delete
     per stale row — resets are rare and explicit, so the request count
     does not matter. */
  let chain = Promise.resolve();
  RESET_TABLES.forEach(function(table){
    chain = chain.then(function(){
      const meta = TABLE_META[table];
      const localIds = {};
      (DB[meta.arr] || []).forEach(function(r){ localIds[String(r.id)] = true; });
      return fetchPagedJson(SB_URL + '/rest/v1/' + table + '?select=id&shop_id=eq.' + encodeURIComponent(activeShopId) + '&order=id')
        .then(function(rows){
          let inner = Promise.resolve();
          (rows || []).forEach(function(r){
            if(!localIds[String(r.id)]){
              inner = inner.then(function(){ return sbRpc('sync_delete', { p_shop_id: activeShopId, p_branch_id: activeBranchId, p_table: table, p_row_id: String(r.id) }); });
            }
          });
          return inner;
        });
    });
  });
  return chain;
}
function upsertLocalCatalogRows(){
  /* Upsert the restored rows in chunks of 200. Rows are marked synced
     (dirty cleared) once sent — the next pull fills _base_updated_at. */
  let chain = Promise.resolve();
  const tables = RESET_TABLES.concat(['app_settings']);
  tables.forEach(function(table){
    chain = chain.then(function(){
      let payloads, ids;
      if(table === 'app_settings'){
        payloads = [toAppSettingsRow(DB)];
        ids = [activeShopId];
      } else {
        const meta = TABLE_META[table];
        const rows = DB[meta.arr] || [];
        payloads = rows.map(function(r){ return meta.to(r); });
        ids = rows.map(function(r){ return r.id; });
      }
      if(!payloads.length) return;
      let inner = Promise.resolve();
      for(let i = 0; i < payloads.length; i += 200){
        const chunk = payloads.slice(i, i + 200);
        inner = inner.then(function(){
          const send = table === 'products' ? sbUpsertProducts(chunk) : sbUpsert(table, chunk, table === 'app_settings' ? 'shop_id' : 'id');
          return send;
        });
      }
      return inner.then(function(){
        ids.forEach(function(id){ markRowSynced(table, id, null); });
      });
    });
  });
  return chain;
}

/* A reset supersedes every earlier pending change for the shop — the
   dataset those entries describe no longer exists. They are removed
   (with a log row each), except pending RPC entries: money is never
   silently dropped (their orders survived the restore), and neither
   are pending stock movements (their rows survived too). */
function dropSupersededEntries(resetEntry, entries){
  /* 1.0.23 (D8): the old filter kept only complete_sale RPCs — pending
     movement/receive/transfer/reverse/set_min_stock RPCs were dropped,
     stranding their local rows at syncStatus 'pending' forever (no
     outbox entry left to flush them). The restore keeps the movements,
     so their RPCs are still valid — keep every RPC entry. */
  const drop = entries.filter(function(e){ return e.seq !== resetEntry.seq && e.op !== 'rpc'; });
  if(!drop.length) return Promise.resolve();
  return idb.table('outbox').bulkDelete(drop.map(function(e){ return e.seq; })).then(function(){
    drop.forEach(function(e){ logSyncEvent(e, 'superseded', 'superseded by shop reset'); });
    return updateReservationCache();
  });
}

function syncTime(){
  /* 1.0.23 (D13): "Synced HH:MM" used to be the render time, not the
     last sync — the panel could read "Synced 14:40" next to
     "Last sync: —". Show the real last-pull time when one exists. */
  const d = lastSyncAt ? new Date(lastSyncAt) : new Date();
  return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
}

/* ================= pull ================= */
/* Server table -> local array + converters. `to` is the local->server
   row builder (used by the reset flush and the dirty-row enqueue). */
const TABLE_META = {
  products: { arr: 'products', from: fromProductRow, to: toProductRow },
  customers: { arr: 'customers', from: fromCustomerRow, to: toCustomerRow },
  staff: { arr: 'staff', from: fromStaffRow, to: toStaffRow },
  orders: { arr: 'orders', from: fromOrderRow, to: toOrderRow },
  expenses: { arr: 'expenses', from: fromExpenseRow, to: toExpenseRow },
  inventory_movements: { arr: 'movements', from: fromMovementRow, to: toMovementRow },
  refunds: { arr: 'refunds', from: fromRefundRow, to: null },
  refund_items: { arr: 'refundItems', from: fromRefundItemRow, to: null },
  suppliers: { arr: 'suppliers', from: fromSupplierRow, to: toSupplierRow },
  purchase_orders: { arr: 'purchaseOrders', from: fromPurchaseOrderRow, to: toPurchaseOrderRow },
  purchase_order_items: { arr: 'purchaseOrderItems', from: fromPurchaseOrderItemRow, to: toPurchaseOrderItemRow },
  app_settings: { arr: null, from: fromAppSettingsRow, to: toAppSettingsRow }
};
const SERVER_OWNED_ARR = { orders: true, inventory_movements: true, refunds: true, refund_items: true };

function fromAppSettingsRow(r){
  return { storeName: r.store_name || '', address: r.address || '', phone: r.phone || '', currency: r.currency || 'THB', lang: r.lang || 'my', taxRate: Number(r.tax_rate) || 0, receiptSize: r.receipt_size || '80mm', invoicePrefix: (r.invoice_prefix || '') };
}

function hasActiveMembership(){
  const m = loadMembership();
  return !!(m && m.shopId === activeShopId && m.role);
}

/* 1.0.22: fresh server probe for the membership question — the cached
   verdict can be stale either way (a suspension the cache has not
   learned yet, or a reactivation it has not learned either). Reads
   ONLY the active row for this shop; never touches the cache or the
   active shop. Returns true (live) / false (gone) / null (unreadable). */
function probeActiveMembership(){
  if(!authSession || !activeShopId) return Promise.resolve(null);
  return fetch(SB_URL + '/rest/v1/shop_members?select=shop_id,role,branch_id&user_id=eq.' + encodeURIComponent(authUid()) + '&shop_id=eq.' + encodeURIComponent(activeShopId) + '&active=eq.true&limit=1', { headers: sbHeaders(false) })
    .then(function(r){ if(!r.ok) throw new Error('probe ' + r.status); return r.json(); })
    .then(function(rows){ return !!(rows && rows.length); })
    .catch(function(){ return null; });
}

/* Cashiers read the products_public view, never the products table:
   the view has no cost_price column, so nothing downstream can leak
   it. The view carries shop_id, so the same shop filter applies. */
function pullSource(table){
  return (table === 'products' && !can('cost_prices')) ? 'products_public' : table;
}

/* One page of one table, keyset on (updated_at, id), 500 rows.
   Prefer: count=exact gives the Content-Range total for the count
   guard. Rows with a NULL updated_at sort first (nullsfirst) and page
   with an (updated_at IS NULL, id > cursor) filter — a row is never
   silently skipped because its timestamp is missing. */
function pullTable(table, cursor){
  let url = SB_URL + '/rest/v1/' + pullSource(table) + '?select=*&shop_id=eq.' + encodeURIComponent(activeShopId) + '&order=updated_at.asc.nullsfirst,id.asc&limit=' + PULL_PAGE;
  if(cursor && cursor.ts == null && cursor.id){
    url += '&or=(and(updated_at.is.null,id.gt.' + encodeURIComponent(cursor.id) + '),updated_at=not.is.null)';
  } else if(cursor && cursor.ts){
    url += '&or=(updated_at.gt.' + encodeURIComponent(cursor.ts) + ',and(updated_at.eq.' + encodeURIComponent(cursor.ts) + ',id.gt.' + encodeURIComponent(cursor.id) + '))';
  }
  return fetch(url, { headers: Object.assign(sbHeaders(false), { 'Prefer': 'count=exact' }) })
    .then(function(r){
      if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
      if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
      if(!r.ok) throw new Error('sb ' + r.status);
      const range = r.headers.get('content-range') || '';
      const total = (range.split('/')[1] || '').trim();
      return r.json().then(function(rows){ return { rows: rows || [], total: (total === '' ? null : Number(total)) }; });
    });
}

/* All pages of one table. The count guard (Content-Range total vs rows
   actually received) fires a retry from the start; a second mismatch
   falls back to offset paging so a keyset-hostile table still
   converges, and if that also disagrees the pull is marked incomplete
   (never silently truncated — audit C-3). */
function pullTableAll(table, startCursor, retried){
  const collected = [];
  let total = null;
  let cursor = startCursor || null;
  function page(){
    return pullTable(table, cursor).then(function(res){
      if(total === null) total = res.total;
      res.rows.forEach(function(r){ collected.push(r); });
      if(res.rows.length){
        const last = res.rows[res.rows.length - 1];
        cursor = { ts: (last.updated_at == null ? null : last.updated_at), id: last.id };
      }
      if(res.rows.length < PULL_PAGE) return collected;
      return page();
    });
  }
  return page().then(function(){
    if(total !== null && collected.length !== total && !retried){
      return pullTableAll(table, startCursor, true);
    }
    if(total !== null && collected.length !== total){
      return fetchPagedJson(SB_URL + '/rest/v1/' + pullSource(table) + '?select=*&shop_id=eq.' + encodeURIComponent(activeShopId) + '&order=updated_at.asc.nullsfirst,id.asc')
        .then(function(rows){ return { rows: rows || [], total: total, incomplete: (rows || []).length !== total, cursor: cursor }; })
        .catch(function(){ return { rows: collected, total: total, incomplete: true, cursor: cursor }; });
    }
    return { rows: collected, total: total, incomplete: false, cursor: cursor };
  });
}

/* sync_table_count() cross-check, once per table per pull: the
   Content-Range total and the count function must agree. A failing
   cross-check itself never fails the pull. */
function checkTableCount(table, receivedTotal){
  if(receivedTotal === null) return Promise.resolve(true);
  /* 1.0.30 (c): sync_table_count() is SECURITY DEFINER and counts the
     WHOLE shop's rows, but the pull only receives the rows RLS lets this
     role see — a cashier gets her own 3 orders vs 31, and 0 refund_items
     vs >=3, so the cross-check tripped on every full pull and the
     watermark never advanced ("Last sync: —"). Enforce only for roles
     that see every row (owner/admin); for cashier/manager — and for an
     unresolved role — skip it (countOk true, so the pull completes
     clean). A skipped guard only loses a diagnostic, never corrupts
     data: pullTableAll's own collected-vs-total check still sets
     res.incomplete independently. */
  const r = activeRole();
  if(r !== 'owner' && r !== 'admin') return Promise.resolve(true);
  return sbRpc('sync_table_count', { p_shop_id: activeShopId, p_table: table }).then(function(n){
    return Number(n) === receivedTotal;
  }).catch(function(e){ logSwallowed('tableCount', e); return true; });
}

/* Tombstones, keyset on (deleted_at, id), 500/page + count guard.
   `since` is the last deleted_at already applied (delta) or null. */
function pullTombstones(since){
  const collected = [];
  let total = null;
  let cursor = since ? { ts: since, id: null } : null;
  function page(){
    let url = SB_URL + '/rest/v1/sync_tombstones?select=*&shop_id=eq.' + encodeURIComponent(activeShopId) + '&order=deleted_at.asc,id.asc&limit=' + PULL_PAGE;
    if(cursor && cursor.ts){
      url += cursor.id
        ? '&or=(deleted_at.gt.' + encodeURIComponent(cursor.ts) + ',and(deleted_at.eq.' + encodeURIComponent(cursor.ts) + ',id.gt.' + encodeURIComponent(cursor.id) + '))'
        : '&deleted_at.gt.' + encodeURIComponent(cursor.ts);
    }
    return fetch(url, { headers: Object.assign(sbHeaders(false), { 'Prefer': 'count=exact' }) })
      .then(function(r){
        if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
        if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
        if(!r.ok) throw new Error('sb ' + r.status);
        const range = r.headers.get('content-range') || '';
        const t = (range.split('/')[1] || '').trim();
        if(total === null) total = (t === '' ? null : Number(t));
        return r.json();
      }).then(function(rows){
        rows = rows || [];
        rows.forEach(function(r){ collected.push(r); });
        if(rows.length){
          const last = rows[rows.length - 1];
          cursor = { ts: last.deleted_at, id: last.id };
        }
        if(rows.length < PULL_PAGE) return collected;
        return page();
      });
  }
  return page().then(function(){ return { rows: collected, total: total, cursor: cursor }; });
}

function syncMetaGet(name){
  return idb.sync_meta.get(name).then(function(r){ return r || null; });
}
function syncMetaPut(name, value){
  const row = Object.assign({ name: name }, value);
  return idb.sync_meta.put(row);
}

/* Two rows are the same change when every mapped field matches
   (key-order normalised). Used so the first pull after the migration
   does not flag a conflict for rows that are byte-identical to the
   server — only real differences conflict. Local-only fields
   (_dirty, _base_updated_at, photoPending) are excluded. */
function rowsEqual(serverRow, localRow, ignore){
  const keys = Object.keys(serverRow);
  const a = {}, b = {};
  /* Canonical "no value": null, undefined and '' are the same empty —
     the from*Row mappers turn a server null into '' (supplierId,
     photo, …) while a seed/migrated local row simply lacks the field.
     Without this the first pull after the migration never clears the
     seed rows' dirty flag and the flush re-sends them all (and a later
     delta pull can then miss a row whose timestamp moved backwards). */
  const norm = function(v){ return (v == null || v === '') ? null : v; };
  keys.forEach(function(k){
    /* 1.0.30 (e): `ignore` lists fields that are not business diffs —
       the pull source cannot provide them, or the server owns them —
       so they must not keep a row dirty (see mergeIgnoreFields). */
    if(ignore && ignore.indexOf(k) >= 0) return;
    a[k] = norm(serverRow[k]); b[k] = norm(localRow[k]);
  });
  return JSON.stringify(a) === JSON.stringify(b);
}

/* 1.0.30 (e): fields the pull source cannot provide, or the server
   owns — a dirty row whose ONLY diffs are these matches the server,
   and its _dirty clears instead of re-enqueueing forever. products:
   costPrice — cashiers pull products_public, which has NO cost_price
   column (STEP 3 file 02 G4), so fromProductRow maps it to 0 while the
   local row holds the real cost (probe-proven: the only differing
   field on a cashier pull); costPrice is ignored ONLY on such a pull —
   a manager+ pull carries the real cost, so a cost diff there is a
   real edit. stock — the ledger-maintained rollup (apply_stock_change
   / complete_sale own it; the app never writes it except through
   movements — inventory.js STEP 5 §9.3), so a stale local stock is
   never a business diff. Every other table — app_settings included —
   has no such field (probe-proven: identical settings compare equal),
   so their ignore list is empty and the comparison is unchanged. */
function mergeIgnoreFields(table){
  if(table !== 'products') return [];
  const ignore = ['stock'];
  if(!can('cost_prices')) ignore.push('costPrice');
  return ignore;
}

/* A lost conflict: the server version wins, the local version is kept
   whole in the conflicts store + a sync_log row, so nothing is silently
   destroyed — the user can open it in the failed-sync log and re-apply
   the change by hand. Any queued upsert for the old version is marked
   failed so the flush cannot resurrect it. */
function preserveConflict(table, localRow, serverUpdatedAt){
  const copy = JSON.parse(JSON.stringify(localRow));
  delete copy._dirty; delete copy._base_updated_at;
  idb.table('conflicts').add({ table: table, row_id: String(localRow.id), row: copy, server_updated_at: serverUpdatedAt || null, created_at: Date.now() }).catch(function(e){ logSwallowed('conflictPreserve', e); });
  logSyncEvent({ op: 'upsert', table: table, row_id: localRow.id }, 'conflict', 'server version kept; local version preserved');
  idb.table('outbox').where('status').equals('pending').toArray().then(function(entries){
    (entries || []).forEach(function(e){
      if(e.op === 'upsert' && e.table === table && String(e.row_id) === String(localRow.id)){
        e.status = 'failed';
        e.last_error = 'conflict: server version kept';
        idb.table('outbox').put(e).catch(function(e2){ logSwallowed('conflictOutbox', e2); });
      }
    });
  }).catch(function(e){ logSwallowed('preserveConflict', e); });
}

/* Merge one table's server rows into the local mirror.
   Server-owned tables (orders, movements, refunds, refund items):
   the server wins outright — local rows are replaced — EXCEPT local
   Pending/Failed orders and pending/failed movements, which are
   local-only work the server has never seen.
   Catalog tables: per-row _base_updated_at + _dirty rule (design §6.1),
   with the value comparison so identical rows never conflict.
   A row arriving after its tombstone is dropped on arrival.
   On a stale full pull, local catalog rows absent from the server are
   dropped — except _dirty rows (unsynced local changes). */
function mergeTable(table, serverRows, tombstoned, opts){
  opts = opts || {};
  const meta = TABLE_META[table];
  if(table === 'app_settings'){
    const sr = serverRows[0] || null;
    if(!sr) return Promise.resolve();
    return idb.table('app_settings').toArray().then(function(rows){
      const local = rows.find(function(r){ return r.shopId === activeShopId; }) || rows[0] || null;
      const incoming = fromAppSettingsRow(sr);
      if(local && local._dirty){
        const base = local._base_updated_at || null;
        /* 1.0.30 (e): compare business fields only (mergeIgnoreFields —
           app_settings has no unprovidable / server-managed field, so
           this is rowsEqual here; the call keeps the rule uniform). */
        const match = rowsEqual(incoming, local, mergeIgnoreFields(table));
        if(base && sr.updated_at && sr.updated_at > base && !match){
          preserveConflict(table, local, sr.updated_at);
        } else if(!match){
          /* Only we changed it (or no base): keep the local settings;
             the flush sends them. */
          return;
        }
      }
      const row = Object.assign({ shopId: activeShopId, _base_updated_at: sr.updated_at || null, _dirty: 0 }, incoming);
      DB.settings = incoming;
      DB.settings._dirty = 0;
      if(sr.updated_at) DB.settings._base_updated_at = sr.updated_at;
      /* 1.0.31: the merge just took the server row and cleared _dirty
         (clean local, dirty-but-matching, or server-wins conflict — the
         only-we-changed early return above does NOT reach here), so any
         failed/blocked settings upsert is stale. Runs after the stored
         put lands, so the helper's stored-row check sees _dirty 0. */
      return idb.table('app_settings').put(row).then(function(){ return dropStaleUpserts('app_settings', activeShopId); });
    });
  }
  const arr = DB[meta.arr] || [];
  const storePuts = [];
  const storeDeletes = [];
  const incomingIds = {};
  if(SERVER_OWNED_ARR[table]){
    const incoming = [];
    serverRows.forEach(function(sr){
      if(tombstoned.has(table + ':' + sr.id)) return;
      const row = meta.from(sr);
      row._base_updated_at = sr.updated_at || null;
      row._dirty = 0;
      incoming.push(row);
      incomingIds[String(row.id)] = true;
    });
    const isFull = !!opts.full;
    if(!isFull && opts.hasCursor){
      /* Stage 6 (orders-empty bug): DELTA pull — UPSERT only. A delta
         pull returns only rows changed since the cursor, so replacing
         the local array with it would wipe every row the pull did not
         return — a quiet delta pull (0 changed rows) emptied DB.orders
         on Paing's phone while the server held 25. Pending/Failed
         locals survive unless the server row supersedes them (a Pending
         order that completed on the server arrives Completed and
         replaces the Pending local row). Tombstoned rows were already
         removed by applyTombstones before the merge. */
      const byId = {};
      arr.forEach(function(r){ byId[String(r.id)] = r; });
      const puts = [];
      incoming.forEach(function(row){
        const local = byId[String(row.id)];
        if(!local){ arr.push(row); puts.push(row); }
        else { Object.assign(local, row); local._base_updated_at = row._base_updated_at; local._dirty = 0; puts.push(local); }
      });
      DB[meta.arr] = arr;
      return puts.length ? idb.table(table).bulkPut(puts) : Promise.resolve();
    }
    /* Full pull — or a delta with no stored cursor, which fetched the
       whole table (pullTable with a null cursor has no updated_at
       filter), so the rows ARE the table and REPLACE is correct.
       Guard: a delta without a cursor that returns 0 rows means the
       server table is genuinely empty; a delta WITH a cursor never
       reaches this path. */
    /* Local-only work the server has never seen survives the replace. */
    const preserved = arr.filter(function(r){
      if(table === 'orders') return r.status === 'Pending' || r.status === 'Failed';
      if(table === 'inventory_movements') return r.syncStatus === 'pending' || r.syncStatus === 'failed';
      return false;
    });
    preserved.forEach(function(r){ incomingIds[String(r.id)] = true; });
    const merged = incoming.concat(preserved);
    DB[meta.arr] = merged;
    return idb.table(table).clear().then(function(){
      return merged.length ? idb.table(table).bulkPut(merged) : null;
    });
  }
  /* Catalog merge. */
  serverRows.forEach(function(sr){
    if(tombstoned.has(table + ':' + sr.id)) return;
    const row = meta.from(sr);
    incomingIds[String(row.id)] = true;
    const local = arr.find(function(x){ return String(x.id) === String(row.id); });
    /* 1.0.30 (e): a cashier pull comes from products_public, which has no
       cost_price — the mapped row carries costPrice 0, which must not
       overwrite the real local cost (an owner editing the product on
       this device later would otherwise push cost 0 to the server).
       Hoisted: both the clean-merge and the conflict branch below need
       it. */
    const keepCost = local && table === 'products' && !can('cost_prices') ? local.costPrice : null;
    if(!local){
      row._base_updated_at = sr.updated_at || null;
      row._dirty = 0;
      arr.push(row);
      storePuts.push(row);
    } else if(!local._dirty){
      const pending = (table === 'products' && local.photoPending) ? local.photoPending : null;
      /* The server has no photo column (PHOTO_SUPPORTED false): its rows
         never carry a photo, so a local URL the Storage upload produced
         must survive the merge — otherwise the photo vanishes from the
         product the moment the retry-without-photo flushes. */
      const keepPhoto = table === 'products' && !PHOTO_SUPPORTED && !row.photo && local.photo;
      Object.assign(local, row);
      local._base_updated_at = sr.updated_at || null;
      local._dirty = 0;
      if(pending) local.photoPending = pending;
      if(keepPhoto) local.photo = keepPhoto;
      if(keepCost != null) local.costPrice = keepCost;
      storePuts.push(local);
    } else {
      const base = local._base_updated_at || null;
      /* 1.0.30 (e): compare business fields only — a row whose only
         diffs are fields the pull source cannot provide (costPrice via
         products_public) or the server owns (stock, the ledger rollup)
         matches, and its _dirty clears instead of re-enqueueing
         forever. The local values are kept (no Object.assign here):
         the next pull refreshes the stock from the server. */
      const match = rowsEqual(row, local, mergeIgnoreFields(table));
      if(!base || !sr.updated_at || sr.updated_at <= base || match){
        /* Only we changed it, or the rows are identical: keep local;
           the flush sends it (or it is already the server's value). */
        if(match){ local._base_updated_at = sr.updated_at || null; local._dirty = 0; storePuts.push(local); /* 1.0.31: rows are identical, so the row is provably in sync — drop any failed/blocked upsert for it (fire-and-forget; the helper reads the in-memory row, whose _dirty was just cleared). */ dropStaleUpserts(table, row.id); }
      } else {
        preserveConflict(table, local, sr.updated_at);
        const pending = (table === 'products' && local.photoPending) ? local.photoPending : null;
        Object.assign(local, row);
        local._base_updated_at = sr.updated_at || null;
        local._dirty = 0;
        if(pending) local.photoPending = pending;
        if(keepCost != null) local.costPrice = keepCost;
        storePuts.push(local);
        /* 1.0.31: the server version won and the local edit is gone
           (preserved in the conflicts store) — any failed/blocked
           upsert for this row is stale. Fire-and-forget: the helper
           reads the in-memory row, whose _dirty was just cleared; the
           stored put lands with the rest of storePuts at the end of
           the merge. Deliberately NOT called in the non-dirty branch
           above (row was never dirty there) or the !local branch (no
           local row existed) — the post-pull sweep covers those. */
        dropStaleUpserts(table, row.id);
      }
    }
  });
  if(opts.stale){
    /* A device offline >90 days cannot trust its tombstones (purged):
       rows absent from the server are gone — except unsynced local
       changes, which the flush still owns. */
    const kept = arr.filter(function(r){
      if(incomingIds[String(r.id)]) return true;
      if(r._dirty) return true;
      storeDeletes.push(r.id);
      return false;
    });
    DB[meta.arr] = kept;
  }
  const ops = [];
  if(storePuts.length) ops.push(idb.table(table).bulkPut(storePuts));
  if(storeDeletes.length) ops.push(idb.table(table).bulkDelete(storeDeletes));
  return Promise.all(ops);
}

/* Apply pulled tombstones: delete the named local rows (stores + DB).
   A row that arrives in the same pull after its tombstone is dropped
   on arrival (mergeTable checks the same set). */
function applyTombstones(tombRows){
  if(!tombRows.length) return Promise.resolve();
  const ops = [];
  const byTable = {};
  tombRows.forEach(function(t){
    (byTable[t.table_name] = byTable[t.table_name] || []).push(String(t.row_id));
    ops.push(idb.table('tombstones').put({ table: t.table_name, rowId: String(t.row_id), shopId: t.shop_id || activeShopId, branchId: t.branch_id || null, deletedAt: t.deleted_at, deletedBy: t.deleted_by || null }));
  });
  Object.keys(byTable).forEach(function(table){
    const meta = TABLE_META[table];
    if(!meta || !meta.arr) return;
    const ids = byTable[table];
    DB[meta.arr] = (DB[meta.arr] || []).filter(function(r){ return ids.indexOf(String(r.id)) < 0; });
    ops.push(idb.table(table).bulkDelete(ids));
  });
  return Promise.all(ops);
}

/* The pull: tombstones first, then tables in dependency order. Delta
   pulls start each table's cursor at the last sync; a stale device
   (>90 days, or never synced) does a full pull and rebuilds. A manual
   "Re-download all data" (opts.dropAbsent) runs the same catalog
   drop-absent as a stale pull — after a server-side wipe the server is
   the truth and local rows the wipe removed must not survive. Catalog
   tables are MERGED (upsert). Server-owned tables (orders,
   inventory_movements, refunds, refund_items) are REPLACED on a FULL
   pull and UPSERTED on a delta pull: a delta pull returns only changed
   rows, so replacing the local array with it would wipe every row the
   pull did not return (a quiet delta pull emptied DB.orders in 1.0.27
   while the server held 25). Resolves true when every table pulled
   clean, false when any table failed (the merge for the tables that
   did pull still stands; last_sync_at is not advanced). A suspended
   member's pull returns RLS-empty rows: server-owned replaces and the
   stale drop-absent are skipped unless the membership is active, so an
   empty pull can never wipe local data. On a full pull that comes back
   incomplete (count guard or truncated pages) the server-owned replace
   is skipped entirely — the next pull runs full again and re-fetches.
   The catalog stale drop-absent is likewise skipped on an incomplete
   pull: mergeOpts.stale is computed after the pull resolves (complete
   only), so a partial fetch can never drop local catalog rows. */
function pullAll(opts){
  opts = opts || {};
  if(!USE_IDB || !authSession) return Promise.resolve(false);
  setSyncStatus('syncing');
  let anyIncomplete = false; /* 1.0.23 (S1): trips in THIS pull — the end-of-pull reset must not erase them. */
  return ensureShop().then(function(shopId){
    if(!shopId) throw new Error('no shop resolved');
    return syncMetaGet('last_sync_at').then(function(last){
      const lastAt = last ? last.at : null;
      /* 1.0.23 (D4/D13): restore the last good pull time at boot — the
         in-memory value was null until a pull succeeded this session,
         so "Last sync" read — after a reload. (A tripped pull stores
         at: 0, which is falsy and correctly restores nothing.) */
      if(lastAt) lastSyncAt = lastAt;
      const stale = !lastAt || (Date.now() - lastAt > STALE_DAYS * 24 * 3600 * 1000);
      const full = opts.full || stale;
      const memberOk = hasActiveMembership();
      return syncMetaGet('tombstone_cursor').then(function(tombCursor){
        return pullTombstones(full ? null : (tombCursor ? tombCursor.ts : null)).then(function(tomb){
          const tombstoned = new Set();
          (tomb.rows || []).forEach(function(t){ tombstoned.add(t.table_name + ':' + t.row_id); });
          return applyTombstones(tomb.rows || []).then(function(){
            if(tomb.cursor) return syncMetaPut('tombstone_cursor', { ts: tomb.cursor.ts, id: tomb.cursor.id });
            return null;
          }).then(function(){
            let chain = Promise.resolve(true);
            let anyEmpty = true;
            SB_TABLES.forEach(function(table){
              chain = chain.then(function(okSoFar){
                return syncMetaGet('cursor:' + table).then(function(cur){
                  return pullTableAll(table, full ? null : (cur || null)).then(function(res){
                    if(res.rows.length) anyEmpty = false;
                    /* The sync_table_count cross-check only makes sense
                       on a FULL pull: on a delta pull res.total is the
                       number of changed rows, not the table size, so
                       the two numbers must disagree — and must not be
                       treated as a truncated pull. */
                    return (full ? checkTableCount(table, res.total) : Promise.resolve(true)).then(function(countOk){
                      if(res.incomplete || !countOk){
                        /* 1.0.23 (S1/S4): record the trip in the pull-local
                           flag (the end-of-pull reset used to erase it)
                           and name the table + counts in the last-error
                           slot, so the Settings detail line can say
                           which table disagreed and by how much. */
                        syncIncomplete = true;
                        anyIncomplete = true;
                        const detail = 'count guard: received ' + res.rows.length + ' of ' + res.total;
                        logSyncEvent({ op: 'pull', table: table }, 'incomplete', detail);
                        saveLastSyncError(table, new Error(detail));
                      }
                      /* Server-owned replace + stale drop-absent need a
                         live membership: an RLS-empty pull (suspended)
                         must never look like an empty shop. */
                      /* Stage 6 follow-up (catalog stale drop-absent):
                         the drop-absent must only run on a COMPLETE
                         full pull — the effective stale flag is computed
                         AFTER the pull resolves, not before it. On an
                         incomplete pull the partial fetch is not the
                         table, so local catalog rows absent from it
                         must not be dropped; the next pull runs full
                         again (last_sync_at is set to 0 below) and
                         re-fetches. */
                      const pullComplete = !res.incomplete && countOk;
                      /* 1.0.33: a manual "Re-download all data" (opts.dropAbsent)
                         drops absent catalog rows too — after a server-side
                         wipe the server is the truth and local rows the wipe
                         removed must not survive. Same guards as stale: the
                         pull must be complete and the membership active. */
                      const wantDrop = stale || opts.dropAbsent;
                      const effectiveStale = wantDrop && memberOk && pullComplete;
                      if(wantDrop && memberOk && !pullComplete){
                        logSyncEvent({ op: 'pull', table: table }, 'incomplete', 'stale drop-absent skipped: incomplete pull (received ' + res.rows.length + ' of ' + res.total + ')');
                      }
                      const mergeOpts = { stale: effectiveStale, full: full, hasCursor: !!cur };
                      if(SERVER_OWNED_ARR[table] && !memberOk && !res.rows.length){
                        /* Skip the replace entirely — keep local rows. */
                        return okSoFar;
                      }
                      if(SERVER_OWNED_ARR[table] && full && (res.incomplete || !countOk)){
                        /* Stage 6 (orders-empty bug): a full pull that
                           did not bring the whole table must not
                           replace local rows — the rows will be
                           re-fetched when the next pull runs full again
                           (last_sync_at is set to 0 below). Skip the
                           merge AND the cursor store. */
                        return okSoFar;
                      }
                      return mergeTable(table, res.rows, tombstoned, mergeOpts).then(function(){
                        if(res.cursor) return syncMetaPut('cursor:' + table, { ts: res.cursor.ts, id: res.cursor.id });
                        return null;
                      }).then(function(){ return okSoFar; });
                    });
                  });
                }).catch(function(e){
                  /* One table failing aborts the pull (the tables that
                     already merged stay merged); last_sync_at is not
                     advanced, so the next pull retries them. */
                  /* 1.0.23 (S2/S3): the same rejection runs EVERY later
                     table's catch too (each link's catch re-throws), so
                     without a tag the phone logged one bogus 'failed'
                     row per remaining table. Tag on first handling and
                     log once, with the table that actually failed.
                     401/403 used to re-throw silently — no log, no flag,
                     no detail line — so a pull killed by auth left the
                     panel with nothing to say. Log it, flag it, then
                     re-throw (the 401/403 still aborts the pull). */
                  if(e && e._pullLogged) throw e;
                  if(!(e instanceof Error)) e = new Error(String(e == null ? 'pull failed' : e));
                  e._pullLogged = true;
                  syncIncomplete = true;
                  anyIncomplete = true;
                  const msg = String(e.message || e).slice(0, 200);
                  logSyncEvent({ op: 'pull', table: table }, 'failed', msg);
                  saveLastSyncError(table, e);
                  throw e;
                });
              });
            });
            return chain.then(function(okSoFar){
              lastPullEmpty = anyEmpty;
              return okSoFar;
            });
          });
        });
      });
    });
  }).then(function(ok){
    if(ok){
      /* 1.0.23 (S1): the old unconditional reset erased a count-guard
         trip made by this very pull — a truncated pull ended showing
         'ok'. Only a pull with no trips clears the flag, and a clean
         pull also clears the stale pull error from the last-error slot.
         A tripped pull never advances the watermark (at: 0): the next
         pull runs full again, so the missing rows are re-fetched
         instead of being silently skipped for 90 days. */
      if(!anyIncomplete){
        syncIncomplete = false;
        clearLastSyncError();
        return syncMetaPut('last_sync_at', { at: Date.now() }).then(function(){
          lastSyncAt = Date.now();
          renderCurrent();
          return true;
        });
      }
      return syncMetaPut('last_sync_at', { at: 0 }).then(function(){
        renderCurrent();
        return true;
      });
    }
    return false;
  }).catch(function(e){
    /* 1.0.23 (S3/D4): the outer catch is where early throws land
       (ensureShop, tombstones) — outside the per-table catch, so they
       used to leave no flag, no log and no detail line. Log once (the
       tag skips a second log for a table throw that already logged),
       flag incomplete, and name it. */
    if(!(e && e._pullLogged)){
      if(!(e instanceof Error)) e = new Error(String(e == null ? 'pull failed' : e));
      e._pullLogged = true;
      syncIncomplete = true;
      logSyncEvent({ op: 'pull', table: null }, 'failed', String((e && e.message) || e).slice(0, 200));
      saveLastSyncError('pull', e);
    }
    console.warn('[sync] pull failed', e);
    return false;
  });
}

/* After the pull, rows that are dirty and have no pending upsert entry
   yet get one — the migration marked every imported row _dirty, and the
   first flush re-sends them as upserts. Runs after the pull so a row
   that lost a conflict is not re-enqueued. */
/* 1.0.30 (a) + (f): role-gate + dedupe against failed entries too.
   (a) Never enqueue an upsert the current role cannot write — RLS would
   403 it on every flush, and the entry then sat failed forever while the
   next sign-in re-enqueued a duplicate. Verified against STEP 2 file 04
   policies: products → products_manage (owner/admin/manager, "products
   write/update/delete manager plus", 04:169-182); staff → staff_manage
   (owner/admin, "staff write owner admin", 04:398-402); suppliers /
   purchase_orders / purchase_order_items → stock_manage
   (owner/admin/manager, "write manager plus", 04:408-413 / 04:421-436 /
   04:450-461); app_settings → settings_shop (owner/admin,
   "app_settings write/update owner admin", 04:533-541); customers →
   customers_add (all roles — "customers insert/update member",
   04:200-207, cashiers must still add customers). Expenses keep the
   pushed-watermark rule instead of a perm: a cashier may INSERT but not
   UPDATE ("expenses insert member", 04:313-318 vs "expenses write
   manager plus", 04:319-329), so only a never-pushed expense is
   enqueued — flushUpsert enforces the same rule on send. can() fails
   open when no role is resolved, so an unresolved role still enqueues
   everything; the server (RLS) is the real enforcement.
   (f) hasUpsert used to cover 'pending' entries only, so a dirty row
   with a 'failed' entry got a NEW pending duplicate on every sign-in —
   the 8 entries re-appearing under Nann. Failed entries dedupe too now
   (their Retry / Discard in the failed-sync log is the way back). */
function enqueueDirtyRows(){
  if(!USE_IDB) return Promise.resolve();
  return idb.table('outbox').where('status').anyOf(['pending', 'failed']).toArray().then(function(existing){
    const hasUpsert = {};
    (existing || []).forEach(function(e){ if(e.op === 'upsert') hasUpsert[e.table + ':' + e.row_id] = true; });
    const pushed = loadPushed();
    const ENQUEUE_PERM = { products: 'products_manage', staff: 'staff_manage', suppliers: 'stock_manage', purchase_orders: 'stock_manage', purchase_order_items: 'stock_manage', customers: 'customers_add', app_settings: 'settings_shop' };
    const adds = [];
    const put = function(table, row, payload, conflict){
      if(hasUpsert[table + ':' + row.id]) return;
      if(table === 'expenses'){
        /* 1.0.30 (a): cashiers may INSERT expenses but not UPDATE them —
           a pushed expense is never re-enqueued (mirror flushUpsert). */
        if(!can('expenses_manage') && pushed.expenses.indexOf(row.id) >= 0) return;
      } else if(ENQUEUE_PERM[table] && !can(ENQUEUE_PERM[table])){
        return;
      }
      adds.push({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'upsert', table: table, row_id: row.id, payload: payload, conflict: conflict || 'id', rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() });
    };
    (DB.products || []).forEach(function(p){ if(p._dirty) put('products', p, toProductRow(p)); });
    (DB.customers || []).forEach(function(c){ if(c._dirty) put('customers', c, toCustomerRow(c)); });
    (DB.staff || []).forEach(function(m){ if(m._dirty) put('staff', m, toStaffRow(m)); });
    (DB.expenses || []).forEach(function(e){ if(e._dirty) put('expenses', e, toExpenseRow(e)); });
    (DB.suppliers || []).forEach(function(s){ if(s._dirty) put('suppliers', s, toSupplierRow(s)); });
    (DB.purchaseOrders || []).forEach(function(po){ if(po._dirty) put('purchase_orders', po, toPurchaseOrderRow(po)); });
    (DB.purchaseOrderItems || []).forEach(function(it){ if(it._dirty) put('purchase_order_items', it, toPurchaseOrderItemRow(it)); });
    if(DB.settings && DB.settings._dirty && !hasUpsert['app_settings:' + activeShopId] && can('settings_shop')){
      adds.push({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'upsert', table: 'app_settings', row_id: activeShopId, payload: toAppSettingsRow(DB), conflict: 'shop_id', rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() });
    }
    if(!adds.length) return;
    return idb.table('outbox').bulkAdd(adds);
  });
}

/* ================= status UI ================= */
/* The status lives in three places: the Settings → Cloud sync panel,
   the POS ⋯ menu first row, and the Dashboard banner (failed only).
   setSyncStatus() updates all three. */
function computeStatus(){
  if(syncCounts.blocked > 0) return 'blocked';
  if(syncCounts.reset > 0) return 'restorePending';
  if(syncCounts.failed > 0) return 'failed';
  if(syncIncomplete) return 'incomplete';
  if(!navigator.onLine) return 'offline';
  /* 1.0.23 (D4): 'ok' used to be returned when no pull had EVER
     succeeded in this session (lastSyncAt still null) — a pull that
     died at ensureShop/tombstones set no flag, so the panel could read
     "Synced" next to "Last sync —". No successful pull yet means the
     mirror may be missing server data: incomplete, not ok. */
  if(!lastSyncAt) return 'incomplete';
  if(syncCounts.pending > 0) return 'pending';
  return 'ok';
}
function syncStatusText(state){
  if(state === 'syncing') return t('sync.syncing');
  if(state === 'redownloading') return t('sync.redownloading');
  if(state === 'ok') return t('sync.synced', { time: syncTime() });
  if(state === 'offline') return t('sync.offline');
  if(state === 'pending') return t('sync.pending', { n: syncCounts.pending });
  if(state === 'failed') return t('sync.failed');
  if(state === 'blocked') return t('sync.blocked', { n: syncCounts.blocked });
  if(state === 'restorePending') return t('sync.restorePending');
  if(state === 'incomplete') return t('sync.incomplete');
  return t('sync.offline');
}
function setSyncStatus(state){
  syncState = state;
  const el = document.getElementById('syncStatus');
  if(el) el.textContent = syncStatusText(state);
  const line = document.getElementById('posSyncLine');
  if(line){
    const txt = line.querySelector('.sync-line-text');
    if(txt) txt.textContent = syncStatusText(state);
    line.classList.toggle('is-fail', state === 'failed' || state === 'blocked');
  }
  updateSyncPanel();
  updateSyncBanner();
  updateSyncErrorDetail();
}
function updateSyncCounts(){
  if(!USE_IDB) return Promise.resolve(syncCounts);
  return idb.table('outbox').toArray().then(function(entries){
    const c = { pending: 0, failed: 0, blocked: 0, reset: 0 };
    (entries || []).forEach(function(e){
      if(e.status === 'pending') c.pending++;
      else if(e.status === 'failed') c.failed++;
      else if(e.status === 'blocked') c.blocked++;
      if(e.op === 'reset' && e.status === 'pending') c.reset++;
    });
    syncCounts = c;
    updateSyncPanel();
    updateSyncBanner();
    return c;
  }).catch(function(){ return syncCounts; });
}
function updateSyncPanel(){
  const last = document.getElementById('syncLastSync');
  if(last) last.textContent = t('sync.lastSync', { time: lastSyncAt ? new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—' });
  const pend = document.getElementById('syncPendingCount');
  if(pend) pend.textContent = t('sync.pending', { n: syncCounts.pending });
  const fail = document.getElementById('syncFailedCount');
  if(fail) fail.textContent = String(syncCounts.failed);
  const viewBtn = document.getElementById('viewFailedBtn');
  /* 1.0.23 (D12): blocked entries are reviewable too — the button used
     to hide while entries sat blocked with no way to see them. */
  if(viewBtn) viewBtn.classList.toggle('hidden', syncCounts.failed === 0 && syncCounts.blocked === 0);
}
function updateSyncBanner(){
  const banner = document.getElementById('syncBanner');
  if(!banner) return;
  banner.onclick = openFailedSyncLog;
  if(syncCounts.failed > 0){
    banner.classList.remove('hidden');
    const txt = banner.querySelector('.sync-banner-text');
    if(txt) txt.textContent = t('sync.failedBanner', { n: syncCounts.failed });
  } else if(syncCounts.blocked > 0){
    /* 1.0.23 (D12): blocked entries get the banner too — they used to
       be invisible on the Dashboard while the POS ⋯ menu line flagged
       them. */
    banner.classList.remove('hidden');
    const txt = banner.querySelector('.sync-banner-text');
    if(txt) txt.textContent = t('sync.blocked', { n: syncCounts.blocked });
  } else {
    banner.classList.add('hidden');
  }
}

/* ================= failed-sync log ================= */
/* Settings → Cloud sync → View failed syncs (and the Dashboard banner):
   one row per failed entry with Retry / Discard, plus conflict rows
   ("server version kept") with View my version. Discard confirms
   explicitly and writes an audit_logs row — never a silent discard. */
function openFailedSyncLog(){
  if(!USE_IDB) return;
  Promise.all([
    idb.table('outbox').where('status').equals('failed').sortBy('seq'),
    idb.table('outbox').where('status').equals('blocked').sortBy('seq'),
    idb.table('sync_log').orderBy('id').reverse().limit(50).toArray()
  ]).then(function(res){
    const failed = res[0] || [];
    const blocked = res[1] || [];
    const logs = res[2] || [];
    const conflicts = logs.filter(function(l){ return l.status === 'conflict'; });
    const rows = failed.map(function(e){
      const label = e.op === 'rpc' ? (e.rpc || 'rpc') : (e.table || e.op);
      const detail = (e.last_error || '').replace(/^rpc \S+ \d{3}\s*/, '').slice(0, 160);
      return '<div class="list-row"><div class="grow"><strong>' + esc(label) + '</strong><small>' + esc(detail || t('sync.failed')) + '</small></div>' +
        '<button class="btn" type="button" data-retry-entry="' + e.seq + '">' + esc(t('sync.retry')) + '</button>' +
        '<button class="btn danger" type="button" data-discard-entry="' + e.seq + '">' + esc(t('sync.discard')) + '</button></div>';
    }).join('');
    const conflictRows = conflicts.map(function(l){
      return '<div class="list-row"><div class="grow"><strong>' + esc(t('sync.conflictTitle')) + '</strong><small>' + esc((l.table || '') + ' · ' + (l.error || '')) + '</small></div>' +
        '<button class="btn" type="button" data-view-conflict="' + l.id + '">' + esc(t('sync.viewMyVersion')) + '</button></div>';
    }).join('');
    /* 1.0.23 (D12): blocked entries are shown (read-only) — they resume
       through Sync now after reactivation, not from this log, but the
       user can at least see WHAT is blocked and why. */
    const blockedRows = blocked.map(function(e){
      const label = e.op === 'rpc' ? (e.rpc || 'rpc') : (e.table || e.op);
      const detail = (e.last_error || '').replace(/^rpc \S+ \d{3}\s*/, '').slice(0, 160) || t('sync.blocked', { n: 1 });
      return '<div class="list-row"><div class="grow"><strong>' + esc(label) + '</strong><small>' + esc(detail) + '</small></div></div>';
    }).join('');
    openModal(
      '<header><h2>' + esc(t('sync.failedLogTitle')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
      (failed.length || blocked.length || conflicts.length
        ? (rows + blockedRows + conflictRows)
        : '<p class="muted">' + esc(t('sync.noFailed')) + '</p>')
    );
    document.querySelectorAll('[data-retry-entry]').forEach(function(b){
      b.addEventListener('click', function(){ retryFailedEntry(Number(b.dataset.retryEntry)); });
    });
    document.querySelectorAll('[data-discard-entry]').forEach(function(b){
      b.addEventListener('click', function(){ discardFailedEntry(Number(b.dataset.discardEntry)); });
    });
    document.querySelectorAll('[data-view-conflict]').forEach(function(b){
      b.addEventListener('click', function(){ viewConflict(Number(b.dataset.viewConflict)); });
    });
  });
}
function retryFailedEntry(seq){
  if(!USE_IDB) return;
  idb.table('outbox').get(seq).then(function(e){
    if(!e) return;
    e.status = 'pending';
    e.attempts = 0;
    e.last_error = '';
    /* A failed sale goes back to Pending while the retry runs. */
    if(e.op === 'rpc' && e.rpc === 'complete_sale' && e.localOrderId){
      const order = DB.orders.find(function(o){ return o.id === e.localOrderId; });
      if(order){ order.status = 'Pending'; delete order.syncError; }
    }
    if(e.op === 'rpc' && e.localMovementId){
      const m = DB.movements.find(function(x){ return x.id === e.localMovementId; });
      if(m){ m.syncStatus = 'pending'; delete m.syncError; }
    }
    return idb.table('outbox').put(e).then(function(){
      save();
      closeModal();
      updateSyncCounts().then(function(){ setSyncStatus(computeStatus()); });
      scheduleFlush();
      renderCurrent();
    });
  });
}
function discardFailedEntry(seq){
  if(!USE_IDB) return;
  idb.table('outbox').get(seq).then(function(e){
    if(!e) return;
    openModal(
      '<header><h2>' + esc(t('sync.discard')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
      '<p>' + esc(t('sync.discardConfirm')) + '</p>' +
      '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
      '<button class="btn danger" type="button" id="confirmDiscardBtn">' + esc(t('sync.discard')) + '</button></div>'
    );
    document.getElementById('confirmDiscardBtn').addEventListener('click', function(){
      closeModal();
      discardEntryNow(e);
    });
  });
}
function discardEntryNow(e){
  const cleanup = [];
  if(e.op === 'rpc' && e.rpc === 'complete_sale' && e.localOrderId){
    /* A discarded sale is gone from Orders (checklist §3.5). */
    DB.orders = DB.orders.filter(function(o){ return o.id !== e.localOrderId; });
    cleanup.push(idb.table('orders').delete(e.localOrderId));
  } else if(e.op === 'upsert'){
    /* Discarding an edit abandons it: clear _dirty so the next pull
       takes the server's version instead of keeping a stale local one. */
    const meta = TABLE_META[e.table];
    if(e.table === 'app_settings'){
      /* 1.0.30 (d): TABLE_META.app_settings.arr is null, so the branch
         below skipped settings entirely — a discarded settings edit
         kept _dirty and resurrects on the next sign-in (enqueueDirtyRows
         re-enqueues it). Mirror markRowSynced: clear DB.settings._dirty
         and the stored app_settings row's _dirty. */
      if(DB && DB.settings) DB.settings._dirty = 0;
      cleanup.push(idb.table('app_settings').toArray().then(function(rows){
        const row = rows[0]; if(!row) return;
        row._dirty = 0;
        return idb.table('app_settings').put(row);
      }));
    } else if(meta && meta.arr){
      const row = DB[meta.arr].find(function(r){ return String(r.id) === String(e.row_id); });
      if(row) row._dirty = 0;
      cleanup.push(idb.table(e.table).get(e.row_id).then(function(stored){
        if(!stored) return;
        stored._dirty = 0;
        return idb.table(e.table).put(stored);
      }));
    }
  }
  /* A discarded delete stays deleted locally; the next pull resurrects
     the row from the server — that is what "discard the delete" means. */
  Promise.all(cleanup).then(function(){
    return idb.table('outbox').delete(e.seq);
  }).then(function(){
    logSyncEvent(e, 'discarded', 'discarded by user');
    auditDiscard(e);
    updateReservationCache();
    save();
    updateSyncCounts().then(function(){ setSyncStatus(computeStatus()); });
    renderCurrent();
    toast(t('sync.entryDiscarded'));
  });
}
/* The discard itself is on the record (design §8.2): a log_audit() row.
   Best effort — a failed write never blocks the discard. Stage 5d: the
   old direct PostgREST INSERT into audit_logs is GONE — file 01 drops
   the "audit_logs insert member" policy, so a direct insert is DENIED
   after the SQL runs. The discard now calls log_audit() with action
   'sync.outbox_discarded' (02 §4; the STEP 7 draft string
   'outbox_entry_discarded' is renamed, dot notation). occurred_at is
   the entry's original created_at, so the row is dated when the entry
   was queued, not when it was discarded. */
function auditDiscard(entry){
  if(!authSession || !activeShopId) return Promise.resolve();
  return logAudit('sync.outbox_discarded', 'outbox', String(entry.seq),
    null,
    {op: entry.op, table: entry.table || null, rpc: entry.rpc || null, row_id: entry.row_id || entry.localOrderId || null},
    {reason: 'user discarded', attempts: entry.attempts || 0},
    entry.created_at || null);
}
function viewConflict(logId){
  if(!USE_IDB) return;
  idb.table('sync_log').get(logId).then(function(l){
    if(!l) return;
    return idb.table('conflicts').where('table').equals(l.table || '').toArray().then(function(rows){
      /* 1.0.23 (D10): the old query matched the table only and showed
         the LAST conflict in it — with two conflicts in one table it
         showed the other row's version. Match the tapped log row's
         row_id (falling back to the last row when it has none). */
      const mine = (rows || []).filter(function(c){ return String(c.row_id) === String(l.row_id); });
      const c = mine.length ? mine[mine.length - 1] : (rows || [])[rows.length - 1];
      openModal(
        '<header><h2>' + esc(t('sync.conflictTitle')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
        '<p class="muted">' + esc(t('sync.conflictDetail')) + '</p>' +
        (c ? '<pre style="white-space:pre-wrap;word-break:break-word;font-size:12px">' + esc(JSON.stringify(c.row, null, 2)) + '</pre>' : '<p class="muted">' + esc(t('sync.noFailed')) + '</p>')
      );
    });
  });
}

/* ================= initial sync / manual sync ================= */
function maybeRekeyForEmptyCloud(){
  /* A genuinely empty cloud + local data that is not this shop's own
     synced data (rows created locally before the first sync): give
     every local row a fresh id first, or two shops would INSERT the
     same ids and collide on the primary key. The pending outbox
     entries are remapped to the new ids with them. 1.0.32: a new shop
     starts empty, so there is normally nothing to rekey here — the
     rekey is a backstop for pre-sync local rows only. */
  if(!lastPullEmpty) return Promise.resolve();
  if(loadOwner() && !discardForeignLocalDone) return Promise.resolve();
  const map = rekeyLocalDb();
  if(!map || !Object.keys(map).length) return Promise.resolve();
  return idbPutAll().then(function(){ return remapOutboxIds(map); });
}
let discardForeignLocalDone = false;

/* Remap every id reference inside the pending outbox entries after a
   rekey: upsert/delete row ids and payloads, rpc arguments (product,
   customer, movement, PO ids) and the local order/movement links. The
   walk replaces any string value that is an old id — ids are unique,
   so a matching string is a reference to that row. */
function remapOutboxIds(map){
  if(!USE_IDB) return Promise.resolve();
  return idb.table('outbox').toArray().then(function(entries){
    const remapValue = function(v){
      if(typeof v === 'string' && map[v]) return map[v];
      if(Array.isArray(v)) return v.map(remapValue);
      if(v && typeof v === 'object'){
        const out = {};
        Object.keys(v).forEach(function(k){ out[k] = remapValue(v[k]); });
        return out;
      }
      return v;
    };
    const updates = [];
    (entries || []).forEach(function(e){
      let changed = false;
      if(e.row_id && map[String(e.row_id)]){ e.row_id = map[String(e.row_id)]; changed = true; }
      if(e.localOrderId && map[e.localOrderId]){ e.localOrderId = map[e.localOrderId]; changed = true; }
      if(e.localMovementId && map[e.localMovementId]){ e.localMovementId = map[e.localMovementId]; changed = true; }
      if(e.payload){
        const p2 = remapValue(e.payload);
        if(JSON.stringify(p2) !== JSON.stringify(e.payload)){ e.payload = p2; changed = true; }
      }
      if(changed) updates.push(idb.table('outbox').put(e));
    });
    return Promise.all(updates);
  });
}

/* After the first successful post-migration sync (pull + flush both
   green), the .bak rollback copy is deleted to free localStorage. */
function deleteMigrationBackupIfSynced(pulled, flushed){
  if(!pulled || !flushed) return;
  try{
    if(localStorage.getItem(KEY + '.bak')) localStorage.removeItem(KEY + '.bak');
  }catch(e){ logSwallowed('migrationBackupDelete', e); }
}

/* Stage 6 (C1): skeleton rows on the first load only — while the first
   pull runs and the local lists are still empty, the POS grid and the
   Products / Orders lists show placeholders instead of a blank screen.
   They are replaced when the pull settles (success or failure) and by a
   20 s safety timer, so they can never spin forever. */
let firstPullDone = false, firstPullSkeletons = false, firstPullSkeletonTimer = null;
function showFirstLoadSkeletons(){
  if(firstPullDone || !DB) return;
  const sk = function(n){
    let h = '';
    for(let i = 0; i < n; i++) h += '<div class="skeleton-row" aria-hidden="true"><div class="skeleton"></div><div class="skeleton"></div></div>';
    return h;
  };
  let shown = false;
  const grid = document.getElementById('productGrid');
  if(grid && !DB.products.length){ grid.innerHTML = sk(6); shown = true; }
  const pl = document.getElementById('productList');
  if(pl && !DB.products.length){ pl.innerHTML = sk(5); shown = true; }
  const ol = document.getElementById('orderList');
  if(ol && !DB.orders.length){ ol.innerHTML = sk(5); shown = true; }
  if(!shown) return;
  firstPullSkeletons = true;
  firstPullSkeletonTimer = setTimeout(hideFirstLoadSkeletons, 20000);
}
function hideFirstLoadSkeletons(){
  if(!firstPullSkeletons) return;
  firstPullSkeletons = false;
  firstPullDone = true;
  if(firstPullSkeletonTimer){ clearTimeout(firstPullSkeletonTimer); firstPullSkeletonTimer = null; }
  renderCurrent();
}

function initialSync(){
  if(!authSession) return;
  setSyncStatus('syncing');
  showFirstLoadSkeletons();
  /* A different shop on this device discards the old shop's local data
     (with a JSON safety copy of its pending outbox first). */
  discardForeignLocal().then(function(foreign){
    discardForeignLocalDone = foreign;
    return pullAll().then(function(pulled){
      /* 1.0.31: backstop sweep — the pull just merged server rows and
         cleared _dirty on rows whose failed upserts are still queued
         (notably the pre-1.0.31 stale entries); drop them now. Runs
         whether the pull succeeded or not — a row is only dropped when
         its _dirty is 0, so a half-pulled table keeps its entries. */
      return sweepStaleUpserts().then(function(){ return pulled; });
    });
  }).then(function(pulled){
    /* 1.0.23 (D9): computeStatus() already says 'offline' when the
       device is offline and 'incomplete' when the pull threw — forcing
       'offline' here hid a failed/blocked count behind the wrong word. */
    if(!pulled) setSyncStatus(computeStatus());
    /* The pull succeeded: this device's local data now belongs to this
       shop and this user — record it, or the next open would rekey the
       rows again as "not this shop's" (maybeRekeyForEmptyCloud). */
    if(pulled){ saveOwner(authUid()); saveLocalShopId(activeShopId); }
    /* A suspended member's entries go blocked, not flushed — but only
       when the pull SUCCEEDED: a failed pull (offline) proves nothing
       about the membership, and blocking then would strand every
       pending sale until a later Sync now unblocked it. */
    /* 1.0.23 (D2): the old else-branch unblocked on a FAILED pull too —
       a failed pull proves nothing about the membership, so known-
       blocked entries were silently released with no new evidence.
       Leave the blocked state alone when the pull failed. */
    const blockP = pulled ? (hasActiveMembership() ? unblockEntries() : markEntriesBlocked()) : Promise.resolve();
    return blockP.then(function(){
      return maybeRekeyForEmptyCloud();
    }).then(function(){
      return enqueueDirtyRows();
    }).then(function(){
      return flushOutbox({ pullAfter: false });
    }).then(function(flushed){
      deleteMigrationBackupIfSynced(pulled, flushed);
      if(pulled) setSyncStatus(computeStatus());
      applyLang();
      retryPendingPhotos();
      hideFirstLoadSkeletons();
      startRealtime();
      return updateSyncCounts();
    });
  }).catch(function(){
    /* 1.0.23 (D9): see above — computeStatus(), not a forced 'offline'. */
    setSyncStatus(computeStatus());
    hideFirstLoadSkeletons();
    retryPendingPhotos();
  });
}

/* Manual "Sync now" (Settings → Cloud sync, 1.0.14): retry the sync on
   demand instead of waiting for the next change. Order matters — FLUSH
   local changes first, then PULL. The pull upserts catalog tables and
   replaces server-owned tables only on a full pull — a delta pull
   upserts them, because replacing with a delta would wipe rows the
   pull did not return (Stage 6 orders-empty bug) — so a failed flush
   no longer has to skip it. A stale token is refreshed first; if the
   refresh fails the session is dead and the user must sign in again.
   opts.full runs a full pull instead of a delta and drops catalog rows
   absent from the server (the "Re-download all data" recovery path,
   redownloadAll below). */
function manualSync(opts){
  opts = opts || {};
  if(manualSyncing) return;
  if(!authSession){ toast(t('login.pwSessionExpired')); return; }
  manualSyncing = true;
  const btn = document.getElementById('syncNowBtn');
  const redownloadBtn = document.getElementById('redownloadBtn');
  if(btn) btn.disabled = true;
  if(redownloadBtn) redownloadBtn.disabled = true;
  setSyncStatus(opts.full ? 'redownloading' : 'syncing');
  const done = function(){
    manualSyncing = false;
    if(btn) btn.disabled = false;
    if(redownloadBtn) redownloadBtn.disabled = false;
  };
  const go = function(){
    /* A reactivated member's blocked entries resume here too — not only
       on the next open (initialSync): the membership is live now, so
       unblock first, then flush. */
    /* 1.0.23 (D5): wait for any in-flight flush (timer / online /
       debounced) before starting our own flush + pull — otherwise the
       pull merges while the other flush is still pushing. */
    waitForFlushIdle().then(function(){
      const unblockP = hasActiveMembership() ? unblockEntries() : Promise.resolve();
      return unblockP.then(function(){
        return flushOutbox({ pullAfter: false });
      });
    }).then(function(){
      return pullAll(opts.full ? { full: true, dropAbsent: true } : undefined).then(function(pulled){
        /* 1.0.31: backstop sweep — see initialSync. */
        return sweepStaleUpserts().then(function(){ return pulled; });
      });
    }).then(function(){
      /* 1.0.23 (D9): computeStatus() says 'offline' when offline and
         'incomplete' when the pull threw — forcing 'offline'/'failed'
         here hid blocked/failed counts behind the wrong word. */
      setSyncStatus(computeStatus());
      applyLang();
      retryPendingPhotos();
      updateSyncCounts();
      startRealtime();
      done();
    }).catch(function(){ setSyncStatus(computeStatus()); done(); });
  };
  if(!authValid(authSession)){
    authRefresh().then(function(s){
      if(!s){
        /* Session dead: mirror handleAuthError(401) — back to login. */
        activeShopId = null; activeBranchId = null; membershipResolvePromise = null;
        clearMembership();
        showLoginScreen();
        showLoginExpired();
        setSyncStatus('offline');
        done();
        return;
      }
      go();
    });
  } else {
    go();
  }
}

/* Stage 6 (orders-empty bug): "Re-download all data" (Settings → Cloud
   sync) — the recovery path for a phone whose local mirror is empty or
   stale. Reuses the manualSync flow: flush local changes FIRST, then a
   FULL pull (pullAll({full:true, dropAbsent:true})). A full pull replaces
   server-owned tables with full rows (correct) and upserts catalog rows,
   dropping rows absent from the server (the server is the truth after a
   wipe — the stale drop-absent would not fire on a manual full pull,
   because `stale` is false while last_sync_at is recent). No need to
   clear stored cursors first: a full pull passes null as startCursor
   and stores the new cursor after the merge. Progress is honest via
   setSyncStatus: Downloading… → Synced • time, or the error state. */
function redownloadAll(){
  manualSync({ full: true });
}

/* ================= online / pagehide ================= */
/* The flush runs on open (after the pull), on `online`, on change
   (debounced 800 ms) and on manual Sync now — plus a 60-second timer
   while any entry is pending and the device is online. */
window.addEventListener('online', function(){
  if(USE_IDB && authSession) flushOutbox();
  startRealtime();
});
setInterval(function(){
  if(!USE_IDB || !authSession || !navigator.onLine) return;
  idb.table('outbox').where('status').equals('pending').count().then(function(n){
    if(n > 0) flushOutbox();
  }).catch(function(e){ logSwallowed('timerFlush', e); });
}, 60000);
/* Closing the app: one best-effort keepalive attempt for the next
   pending entry. One entry only — there is no batch endpoint and a full
   flush cannot run in a closing page. The entry stays queued if the
   attempt fails (the idempotency key makes a later retry safe). */
window.addEventListener('pagehide', function(){
  if(!USE_IDB || !authSession) return;
  idb.table('outbox').where('status').equals('pending').sortBy('seq').then(function(entries){
    const e = (entries || [])[0];
    if(!e || e.op === 'reset') return;
    let req = null;
    if(e.op === 'upsert'){
      req = { url: SB_URL + '/rest/v1/' + e.table + '?on_conflict=' + encodeURIComponent(e.conflict || 'id'), body: JSON.stringify([e.payload]) };
    } else if(e.op === 'rpc'){
      req = { url: SB_URL + '/rest/v1/rpc/' + e.rpc, body: JSON.stringify(e.payload || {}) };
    } else if(e.op === 'delete'){
      req = { url: SB_URL + '/rest/v1/rpc/sync_delete', body: JSON.stringify({ p_shop_id: activeShopId, p_branch_id: activeBranchId, p_table: e.table, p_row_id: String(e.row_id) }) };
    }
    if(!req) return;
    try{ fetch(req.url, { method: 'POST', headers: sbHeaders(true), body: req.body, keepalive: true }).catch(function(e){ logSwallowed('pagehideFlush', e); }); }catch(err){ logSwallowed('pagehideFlush', err); }
  }).catch(function(e){ logSwallowed('pagehideOutbox', e); });
});

/* ================= Stage 6 — Realtime (hand-rolled WebSocket) ================= */
/* No new dependency and no supabase-js client (the app talks raw REST):
   a plain WebSocket to wss://<ref>.supabase.co/realtime/v1/websocket
   with the same token sbHeaders() uses (authSession.access_token as
   access_token + the anon key as apikey). It subscribes to
   postgres_changes on public.orders, public.inventory_movements and
   public.products — no column filter (none was verified to exist); RLS
   honours the JWT, so a device only ever hears about its own shop.
   On a change it triggers a targeted delta pull (pullAll), never a
   direct local write, so it can never fight the 5b sync engine. After
   the pull the open view re-renders (live dashboard refresh via
   onSyncCompleted) and a product that just crossed its minimum toasts.
   Heartbeat: a phoenix heartbeat every 30 s; if no frame at all arrives
   for 60 s the watchdog re-pulls. Reconnect uses backoff (1 s → 30 s
   cap). Runs only while online + signed in; never blocks the UI; socket
   errors are logged, never swallowed. */
let rtSocket = null, rtRef = 0, rtJoined = false, rtLastEventAt = 0,
    rtHeartbeatTimer = null, rtWatchdogTimer = null, rtReconnectTimer = null,
    rtReconnectDelay = 1000, rtPullTimer = null, rtLowIds = null, rtLowIdsPending = false;

function realtimeShouldRun(){ return !!(navigator.onLine && authSession && activeShopId && typeof WebSocket !== 'undefined'); }
function realtimeUrl(){
  return 'wss://' + SB_URL.replace(/^https:\/\//, '') + '/realtime/v1/websocket?apikey=' + SB_KEY + '&vsn=1.0.0';
}
function realtimeSend(msg){
  if(rtSocket && rtSocket.readyState === 1){
    try{ rtSocket.send(JSON.stringify(msg)); }catch(e){ logSwallowed('realtimeSend', e); }
  }
}
function realtimeJoin(table){
  rtRef += 1;
  realtimeSend({ topic: 'realtime:public:' + table, event: 'phx_join', ref: String(rtRef),
    payload: { config: { postgres_changes: [{ event: '*', schema: 'public', table: table }] }, access_token: authSession.access_token } });
}
function realtimeLowSet(){
  const s = {};
  (DB.products || []).forEach(function(p){ if(p.active && availableStock(p) <= effMinStock(p)) s[p.id] = true; });
  return s;
}
/* One delta pull per burst of change events (2 s debounce), then a
   re-render + live dashboard refresh + low-stock crossing toast. */
function realtimeTriggerPull(){
  if(rtPullTimer) return;
  /* Stage 6 fix (found by the builder self-test): the low-stock snapshot
     must be taken when the change event ARRIVES, not when the debounced
     pull starts 2 s later. Any other pull in between (post-flush pull,
     watchdog pull, scheduled pull) can merge the crossing row first, and
     a snapshot taken after that merge sees the product already low — so
     the crossing toast never fires. The snapshot is kept (rtLowIdsPending)
     until a pull actually compares against it, so a skipped/failed pull
     does not lose the crossing. */
  if(!rtLowIdsPending){ rtLowIds = realtimeLowSet(); rtLowIdsPending = true; }
  rtPullTimer = setTimeout(function(){
    rtPullTimer = null;
    if(!realtimeShouldRun()) return;
    pullAll({ delta: true }).then(function(){
      const now = realtimeLowSet();
      Object.keys(now).forEach(function(id){
        if(!rtLowIds || !rtLowIds[id]){
          const p = prodById(id);
          if(p) toast(t('realtime.lowStock', {name: p.name, count: availableStock(p)}));
        }
      });
      rtLowIds = now; rtLowIdsPending = false;
      renderCurrent();
      if(typeof onSyncCompleted === 'function'){ try{ onSyncCompleted(); }catch(e){ logSwallowed('realtimeSyncCompleted', e); } }
    }).catch(function(e){ logSwallowed('realtimePull', e); });
  }, 2000);
}
function realtimeStopTimers(){
  [rtHeartbeatTimer, rtWatchdogTimer, rtReconnectTimer].forEach(function(tm){ if(tm){ clearInterval(tm); clearTimeout(tm); } });
  rtHeartbeatTimer = null; rtWatchdogTimer = null; rtReconnectTimer = null;
}
function realtimeScheduleReconnect(){
  if(rtReconnectTimer || !realtimeShouldRun()) return;
  const delay = rtReconnectDelay;
  rtReconnectDelay = Math.min(rtReconnectDelay * 2, 30000);
  rtReconnectTimer = setTimeout(function(){ rtReconnectTimer = null; realtimeConnect(); }, delay);
}
function realtimeConnect(){
  if(rtSocket || !realtimeShouldRun()) return;
  let ws;
  try{ ws = new WebSocket(realtimeUrl()); }catch(e){ logSwallowed('realtimeConnect', e); realtimeScheduleReconnect(); return; }
  rtSocket = ws;
  ws.onopen = function(){
    rtLastEventAt = Date.now();
    ['orders', 'inventory_movements', 'products'].forEach(realtimeJoin);
    rtHeartbeatTimer = setInterval(function(){
      rtRef += 1;
      realtimeSend({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(rtRef) });
    }, 30000);
    rtWatchdogTimer = setInterval(function(){
      if(Date.now() - rtLastEventAt > 60000){ rtLastEventAt = Date.now(); realtimeTriggerPull(); }
    }, 15000);
  };
  ws.onmessage = function(ev){
    rtLastEventAt = Date.now();
    let msg = null;
    try{ msg = JSON.parse(ev.data); }catch(e){ logSwallowed('realtimeMsg', e); return; }
    if(msg.event === 'phx_reply' && msg.payload && msg.payload.status === 'ok'){ rtJoined = true; rtReconnectDelay = 1000; }
    else if(msg.event === 'phx_reply' && msg.payload && msg.payload.status === 'error'){ logSwallowed('realtimeJoin', new Error('join rejected: ' + (msg.topic || ''))); }
    else if(msg.event === 'postgres_changes'){ realtimeTriggerPull(); }
  };
  ws.onerror = function(){ logSwallowed('realtimeSocket', new Error('websocket error')); };
  ws.onclose = function(){
    realtimeStopTimers();
    rtSocket = null; rtJoined = false;
    realtimeScheduleReconnect();
  };
}
function startRealtime(){
  if(rtSocket) return;
  if(!realtimeShouldRun()) return;
  realtimeConnect();
}
function stopRealtime(){
  realtimeStopTimers();
  if(rtSocket){ try{ rtSocket.close(); }catch(e){ logSwallowed('realtimeClose', e); } rtSocket = null; }
  rtJoined = false;
}
