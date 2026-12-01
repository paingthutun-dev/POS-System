/* database.js — split from pos-system.html 1.0.5 (mechanical split, no logic changes). Local data (seed/load/save) + Supabase transport + row mapping + photos. */
'use strict';

let DB = null;

function seedData(){
  const products = [
    {id:'p1', name:'Nova X1 128GB', sku:'PH-NX1-128', barcode:'885001000001', category:'Phones', brand:'Nova', costPrice:12900, sellingPrice:15900, discountPrice:14900, stock:8, minStock:3, unit:'pc', description:'OLED smartphone, 128GB, dual SIM', supplier:'Bangkok Mobile Supply', active:true},
    {id:'p2', name:'GaN Fast Charger 30W', sku:'CH-GAN-30', barcode:'885001000002', category:'Chargers', brand:'Volt', costPrice:380, sellingPrice:690, discountPrice:null, stock:24, minStock:8, unit:'pc', description:'Compact 30W USB-C fast charger', supplier:'Volt Distribution', active:true},
    {id:'p3', name:'AirBeat TWS Earbuds', sku:'EP-AB-TWS', barcode:'885001000003', category:'Earphones', brand:'AirBeat', costPrice:720, sellingPrice:1290, discountPrice:1090, stock:6, minStock:5, unit:'pc', description:'Wireless earbuds with charging case', supplier:'Audio Lane', active:true},
    {id:'p4', name:'PowerGo 10K', sku:'PB-PG-10K', barcode:'885001000004', category:'Power Banks', brand:'PowerGo', costPrice:590, sellingPrice:990, discountPrice:null, stock:4, minStock:5, unit:'pc', description:'10,000mAh fast-charge power bank', supplier:'PowerGo Thailand', active:true},
    {id:'p5', name:'Braided USB-C Cable 1m', sku:'CB-USBC-1M', barcode:'885001000005', category:'Cables', brand:'Loop', costPrice:95, sellingPrice:249, discountPrice:null, stock:38, minStock:10, unit:'pc', description:'Durable USB-C to USB-C cable', supplier:'Loop Accessories', active:true},
    {id:'p6', name:'Shield Case — White', sku:'CS-SH-WHT', barcode:'885001000006', category:'Cases', brand:'Shield', costPrice:180, sellingPrice:490, discountPrice:390, stock:12, minStock:5, unit:'pc', description:'Shock-resistant protective phone case', supplier:'Shield Works', active:true},
    {id:'p7', name:'Clear Glass Protector', sku:'SP-GL-CLR', barcode:'885001000007', category:'Screen Protectors', brand:'ClearGuard', costPrice:80, sellingPrice:290, discountPrice:null, stock:0, minStock:8, unit:'pc', description:'Clear hybrid glass screen protector', supplier:'ClearGuard', active:true},
    {id:'p8', name:'Fold Phone Stand', sku:'AC-ST-FLD', barcode:'885001000008', category:'Accessories', brand:'DeskMate', costPrice:140, sellingPrice:390, discountPrice:null, stock:17, minStock:5, unit:'pc', description:'Compact folding phone stand', supplier:'DeskMate', active:true}
  ];
  const customers = [
    {id:'c1', name:'Mali K.', phone:'081-234-6789', email:'mali@example.com', address:'Bangkok', notes:'Prefers digital receipt'},
    {id:'c2', name:'Narin P.', phone:'089-144-2380', email:'narin@example.com', address:'Nonthaburi', notes:''},
    {id:'c3', name:'Suda T.', phone:'086-552-0103', email:'suda@example.com', address:'Bangkok', notes:'Business customer'},
    {id:'c4', name:'Walk-in customer', phone:'', email:'', address:'', notes:'Default counter sale'}
  ];
  const staff = [
    {id:'s1', name:'Araya S.', role:'Admin', email:'araya@northstar.demo', active:true},
    {id:'s2', name:'Kiet W.', role:'Manager', email:'kiet@northstar.demo', active:true},
    {id:'s3', name:'Mina R.', role:'Cashier', email:'mina@northstar.demo', active:true}
  ];
  const orders = [
    {id:'o1', orderNumber:'NS-2601001', customerId:'c1', cashier:'Mina R.', subtotal:1788, discount:0, tax:125.16, total:1913.16, paymentMethod:'QR Payment', amountReceived:1913.16, changeAmount:0, status:'Completed', refundedTotal:0, createdAt:atDay(0,10,30),
     items:[{productId:'p2', productName:'GaN Fast Charger 30W', sku:'CH-GAN-30', quantity:1, unitPrice:690, discount:0, lineTotal:690},
            {productId:'p3', productName:'AirBeat TWS Earbuds', sku:'EP-AB-TWS', quantity:1, unitPrice:1098, discount:0, lineTotal:1098}]},
    {id:'o2', orderNumber:'NS-2601002', customerId:'c4', cashier:'Mina R.', subtotal:1249, discount:100, tax:80.43, total:1229.43, paymentMethod:'Cash', amountReceived:1500, changeAmount:270.57, status:'Completed', refundedTotal:0, createdAt:atDay(0,11,45),
     items:[{productId:'p5', productName:'Braided USB-C Cable 1m', sku:'CB-USBC-1M', quantity:2, unitPrice:249, discount:0, lineTotal:498},
            {productId:'p8', productName:'Fold Phone Stand', sku:'AC-ST-FLD', quantity:1, unitPrice:390, discount:0, lineTotal:390},
            {productId:'p6', productName:'Shield Case — White', sku:'CS-SH-WHT', quantity:1, unitPrice:361, discount:0, lineTotal:361}]},
    {id:'o3', orderNumber:'NS-2601003', customerId:'c2', cashier:'Kiet W.', subtotal:15880, discount:500, tax:1076.60, total:16456.60, paymentMethod:'Card', amountReceived:16456.60, changeAmount:0, status:'Completed', refundedTotal:0, createdAt:atDay(1,15,20),
     items:[{productId:'p1', productName:'Nova X1 128GB', sku:'PH-NX1-128', quantity:1, unitPrice:14900, discount:0, lineTotal:14900},
            {productId:'p4', productName:'PowerGo 10K', sku:'PB-PG-10K', quantity:1, unitPrice:980, discount:0, lineTotal:980}]},
    {id:'o4', orderNumber:'NS-2601004', customerId:'c3', cashier:'Mina R.', subtotal:1280, discount:0, tax:89.60, total:1369.60, paymentMethod:'Bank Transfer', amountReceived:1369.60, changeAmount:0, status:'Completed', refundedTotal:0, createdAt:atDay(2,13,10),
     items:[{productId:'p3', productName:'AirBeat TWS Earbuds', sku:'EP-AB-TWS', quantity:1, unitPrice:1090, discount:100, lineTotal:990},
            {productId:'p7', productName:'Clear Glass Protector', sku:'SP-GL-CLR', quantity:1, unitPrice:290, discount:0, lineTotal:290}]}
  ];
  const expenses = [
    {id:'e1', name:'Store supplies', category:'Supplies', amount:840, paymentMethod:'Cash', note:'Packaging and receipt rolls', date:atDay(1,9,0)},
    {id:'e2', name:'Electricity', category:'Electricity', amount:3200, paymentMethod:'Bank Transfer', note:'Monthly utility bill', date:atDay(3,9,0)},
    {id:'e3', name:'Local delivery', category:'Transportation', amount:460, paymentMethod:'Cash', note:'Same-day stock pickup', date:atDay(0,9,0)},
    {id:'e4', name:'Social ads', category:'Marketing', amount:1500, paymentMethod:'Card', note:'Weekend campaign', date:atDay(4,9,0)}
  ];
  const movements = [
    {id:'m1', productId:'p1', type:'sale', quantity:-1, previousStock:9, newStock:8, reference:'NS-2601003', note:'Sale completed', createdAt:atDay(1,15,20)},
    {id:'m2', productId:'p4', type:'sale', quantity:-1, previousStock:5, newStock:4, reference:'NS-2601003', note:'Sale completed', createdAt:atDay(1,15,20)},
    {id:'m3', productId:'p7', type:'sale', quantity:-1, previousStock:1, newStock:0, reference:'NS-2601004', note:'Sale completed', createdAt:atDay(2,13,10)},
    {id:'m4', productId:'p5', type:'stock_in', quantity:20, previousStock:18, newStock:38, reference:'STK-26041', note:'Supplier delivery', createdAt:atDay(5,10,0)},
    {id:'m5', productId:'p3', type:'adjust_in', quantity:1, previousStock:5, newStock:6, reference:'ADJ-26009', note:'Count correction', createdAt:atDay(4,10,0)}
  ];
  const db = {
    settings: { storeName:'Mercury Mobile Accessories', address:'Central Bangkok', phone:'02-555-0188', currency:'THB', lang:'my', taxRate:7, receiptSize:'80mm', invoicePrefix:'' },
    products: products, customers: customers, staff: staff, orders: orders, expenses: expenses, movements: movements, refunds: [], refundItems: [],
    suppliers: [], purchaseOrders: [], purchaseOrderItems: []
  };
  /* Never synced: stamp every seed row dirty (base null), exactly like
     the migration does — otherwise the first pull's stale drop-absent
     deletes the seed as "not on the server" and the first flush never
     re-sends it (enqueueDirtyRows only sees _dirty rows). */
  [products, customers, staff, orders, expenses, movements].forEach(function(rows){
    rows.forEach(function(r){ r._base_updated_at = null; r._dirty = 1; });
  });
  db.settings._base_updated_at = null;
  db.settings._dirty = 1;
  return db;
}

/* Collections added after the first release (suppliers, purchase orders)
   do not exist in a DB saved by an older build — fill them in so every
   reader can use DB.suppliers / DB.purchaseOrders without a guard. */
function ensureCollections(db){
  if(!db) return db;
  if(!Array.isArray(db.suppliers)) db.suppliers = [];
  if(!Array.isArray(db.purchaseOrders)) db.purchaseOrders = [];
  if(!Array.isArray(db.purchaseOrderItems)) db.purchaseOrderItems = [];
  if(!Array.isArray(db.refunds)) db.refunds = [];
  if(!Array.isArray(db.refundItems)) db.refundItems = [];
  if(!Array.isArray(db.movements)) db.movements = [];
  if(db.settings && typeof db.settings.invoicePrefix !== 'string') db.settings.invoicePrefix = '';
  return db;
}

function persistLocal(){
  try{ localStorage.setItem(KEY, JSON.stringify(DB)); }catch(e){ logSwallowed('persistLocal', e); }
}

/* ================= Stage 5b — IndexedDB (Dexie) + outbox ================= */
/* The local database. The in-memory DB object stays the render source;
   these stores are where it is persisted (one row at a time — no more
   whole-blob rewrites) and where the outbox queue lives. Store names are
   the server table names; rows are the LOCAL camelCase shape plus two
   local-only fields that are never sent to the server: _base_updated_at
   (the server updated_at as of the last pull — the conflict detector)
   and _dirty (1 = changed locally since the last flush). */
const DEXIE_VERSION = '4.0.7'; /* vendored dexie.min.js, same directory */
let USE_IDB = false;           /* false until the migration has run (or failed, = localStorage fallback) */
let idbMigrationDone = false;

const idb = new Dexie('posHtmlDb');
/* 1.0.23 (LATENT-9): version 2 — the outbox indexes named shopId /
   createdAt, fields no entry ever carries (writers use shop_id /
   created_at), so those indexes were permanently empty. Dexie applies
   an index-only version bump automatically on open. */
idb.version(2).stores({
  products: 'id, category, _dirty',
  categories: 'id',
  customers: 'id, _dirty',
  staff: 'id, authUid, _dirty',
  suppliers: 'id, _dirty',
  branches: 'id',
  orders: 'id, status, createdAt',
  order_items: 'id, orderId',
  payments: 'id, orderId',
  expenses: 'id, branchId, _dirty',
  inventory_movements: 'id, productId, createdAt',
  stock_balances: 'id, [branchId+productId]',
  purchase_orders: 'id, supplierId, status, _dirty',
  purchase_order_items: 'id, purchaseOrderId, _dirty',
  refunds: 'id, orderId, status',
  refund_items: 'id, refundId',
  shops: 'id',
  shop_members: '[shopId+userId], userId',
  profiles: 'id',
  app_settings: 'shopId',
  audit_logs: 'id, [shopId+createdAt]',
  outbox: '++seq, status, shop_id, created_at',
  tombstones: '[table+rowId], deletedAt, shopId',
  sync_meta: 'name',
  sync_log: '++id, createdAt, status',
  conflicts: '++id, createdAt, table'
});

/* Local array name <-> store name. Orders embed their items locally
   (no order_items array); movements live in DB.movements. */
const STORE_FOR_ARRAY = { products:'products', customers:'customers', staff:'staff', orders:'orders', expenses:'expenses', movements:'inventory_movements', refunds:'refunds', refundItems:'refund_items', suppliers:'suppliers', purchaseOrders:'purchase_orders', purchaseOrderItems:'purchase_order_items' };
const ARRAY_FOR_STORE = { products:'products', customers:'customers', staff:'staff', orders:'orders', expenses:'expenses', inventory_movements:'movements', refunds:'refunds', refund_items:'refundItems', suppliers:'suppliers', purchase_orders:'purchaseOrders', purchase_order_items:'purchaseOrderItems' };

/* A Dexie write that ran out of device storage must never be silent:
   the user is told plainly and the change is logged, never dropped
   without a word. */
function handleIdbError(e){
  /* 1.0.23 (LATENT-5): a failed Dexie write used to resolve as if the
     save had succeeded (the callers never see the error) — and only a
     quota failure was even told to the user. Any write failure is now
     named on screen and in the sync log, so a diverging in-memory DB
     is never silent. */
  const msg = (e && (e.name || e.message)) || '';
  if(/QuotaExceeded/i.test(msg) || (e && e.name === 'QuotaExceededError')){
    toast(t('sync.quota'));
    logSyncEvent(null, 'quota', String(msg).slice(0, 200));
  } else {
    toast(t('sync.failed'));
    logSyncEvent(null, 'idb_error', String(msg).slice(0, 200));
    console.warn('[idb] write failed', e);
  }
}

/* Open the database. Resolves true when IndexedDB works on this device,
   false when it does not (private mode, disabled storage, corrupt DB) —
   the app then keeps working on the localStorage path. */
function openIdb(){
  if(!window.Dexie) return Promise.resolve(false);
  return idb.open().then(function(){ USE_IDB = true; return true; }).catch(function(e){
    console.warn('[idb] open failed, staying on localStorage', e);
    USE_IDB = false;
    return false;
  });
}

/* One-time migration: localStorage posHtml.v1 -> IndexedDB. Runs once,
   before the first sync. Every imported row gets _base_updated_at = null
   and _dirty = 1 (never delta-synced — the first flush re-sends the
   dirty rows as upserts after the pull). The Stage-4 held-sale outbox
   (posHtmlOutbox.v1) is adopted as Dexie outbox rpc entries, so a sale
   held offline before this version still flushes. On any mismatch the
   transaction rolls back, USE_IDB stays false and the app keeps working
   on localStorage with a toast; the migration retries on the next open.
   Returns a promise of true (migrated or nothing to migrate) / false. */
function migrateLocalToIdb(){
  return idb.sync_meta.get('migration').then(function(done){
    if(done){ idbMigrationDone = true; return true; }
    const blob = load();
    const held = loadOutbox();
    if(!blob && !held.length){
      return idb.sync_meta.put({ name: 'migration', at: Date.now(), counts: null, skipped: true }).then(function(){ idbMigrationDone = true; return true; });
    }
    const counts = {};
    const db = blob || seedData();
    const stamp = function(rows){ return (rows || []).map(function(r){ const c = Object.assign({}, r); c._base_updated_at = null; c._dirty = 1; return c; }); };
    return idb.transaction('rw', idb.tables, function(){
      const puts = [];
      Object.keys(STORE_FOR_ARRAY).forEach(function(arr){
        const store = STORE_FOR_ARRAY[arr];
        const rows = stamp(db[arr] || []);
        counts[arr] = rows.length;
        if(rows.length) puts.push(idb.table(store).bulkPut(rows));
      });
      /* Settings: one row, keyed by the active shop (or 'local' before
         the first sign-in — the pull re-keys it to the shop). */
      const settingsRow = Object.assign({ shopId: (activeShopId || 'local') }, db.settings || {});
      settingsRow._base_updated_at = null; settingsRow._dirty = 1;
      puts.push(idb.table('app_settings').put(settingsRow));
      counts.settings = 1;
      /* Adopt the Stage-4 held sales (localStorage outbox) as real
         outbox entries — same payload, same idempotency key. */
      held.forEach(function(h){
        /* 1.0.23 (LATENT-4): the fallback writer (save(), !USE_IDB) can
           also hold movement RPCs — adopt them as their own rpc/kind,
           not as complete_sale. */
        puts.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'rpc', table: null, row_id: null, payload: h.payload, rpc: h.rpc || 'complete_sale', idempotency_key: h.key, localOrderId: h.localOrderId || null, localMovementId: h.localMovementId || null, kind: h.kind || 'sale', status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: h.createdAt || Date.now() }));
      });
      counts.heldSales = held.length;
      return Promise.all(puts);
    }).then(function(){
      /* Verify: counts per store vs the blob's array lengths. */
      const checks = Object.keys(STORE_FOR_ARRAY).map(function(arr){
        return idb.table(STORE_FOR_ARRAY[arr]).count().then(function(n){
          if(n !== counts[arr]) throw new Error('migration count mismatch ' + arr + ': ' + n + ' != ' + counts[arr]);
        });
      });
      return Promise.all(checks);
    }).then(function(){
      /* 1.0.23 (LATENT-2): the 'migration' marker used to be written
         INSIDE the transaction, before this verification — a failed
         verification left the marker behind, so the next open loaded
         the incomplete IndexedDB copy and never retried. The marker is
         written only after the counts verify. */
      return idb.sync_meta.put({ name: 'migration', at: Date.now(), counts: counts });
    }).then(function(){
      /* Keep the old blob as the rollback (.bak) until the first green
         sync deletes it (sync.js: after the first successful post-
         migration sync). The original key stays until then too. */
      try{ localStorage.setItem(KEY + '.bak', localStorage.getItem(KEY) || JSON.stringify(db)); }catch(e){ logSwallowed('migrationBackup', e); }
      try{ localStorage.removeItem(OUTBOX_KEY); }catch(e){ logSwallowed('migrationOutbox', e); }
      idbMigrationDone = true;
      USE_IDB = true;
      return true;
    }).catch(function(e){
      console.warn('[idb] migration failed, staying on localStorage', e);
      USE_IDB = false;
      toast(t('sync.migrationFailed'));
      logSyncEvent(null, 'migration_failed', String((e && e.message) || e).slice(0, 200));
      return false;
    });
  }).catch(function(){
    USE_IDB = false;
    return false;
  });
}

/* Load the in-memory DB from the IndexedDB stores (after a successful
   migration). Rows keep their _dirty / _base_updated_at fields. */
function loadFromIdb(){
  const reads = Object.keys(STORE_FOR_ARRAY).map(function(arr){
    return idb.table(STORE_FOR_ARRAY[arr]).toArray().then(function(rows){ return [arr, rows]; });
  });
  return Promise.all(reads).then(function(pairs){
    const db = { settings: null, products: [], customers: [], staff: [], orders: [], expenses: [], movements: [], refunds: [], refundItems: [], suppliers: [], purchaseOrders: [], purchaseOrderItems: [] };
    pairs.forEach(function(p){ db[p[0]] = p[1]; });
    return idb.table('app_settings').toArray().then(function(settingsRows){
      /* 1.0.23 (LATENT-3): at boot activeShopId is null (the shop is
         resolved after init), so the find always missed and
         settingsRows[0] — an arbitrary shop's row — was used. Prefer
         the saved shop id; only fall back to the single row when there
         is exactly one shop's settings on the device. */
      const wantShop = activeShopId || loadLocalShopId();
      const row = settingsRows.find(function(r){ return r.shopId === wantShop; }) || (settingsRows.length === 1 ? settingsRows[0] : null);
      /* Empty stores (fresh install, or a migration that found nothing):
         null tells init() to fall back to localStorage / the demo seed. */
      const hadRows = settingsRows.length > 0 || pairs.some(function(p){ return p[1].length > 0; });
      if(!hadRows) return null;
      if(row){ const s = Object.assign({}, row); delete s.shopId; delete s._base_updated_at; delete s._dirty; db.settings = s; }
      if(!db.settings) db.settings = seedData().settings;
      return ensureCollections(db);
    });
  });
}

/* Persist the whole in-memory DB to the stores (bare save() fallback and
   the paths that replace the dataset: restore, demo reset, foreign-shop
   discard, rekey). Rows already in DB are written as-is. */
function idbPutAll(db){
  db = db || DB;
  if(!db) return Promise.resolve();
  return idb.transaction('rw', idb.tables, function(){
    const puts = [];
    Object.keys(STORE_FOR_ARRAY).forEach(function(arr){
      const rows = db[arr] || [];
      puts.push(idb.table(STORE_FOR_ARRAY[arr]).clear().then(function(){ return rows.length ? idb.table(STORE_FOR_ARRAY[arr]).bulkPut(rows) : null; }));
    });
    const settingsRow = Object.assign({ shopId: (activeShopId || 'local') }, db.settings || {});
    puts.push(idb.table('app_settings').put(settingsRow));
    return Promise.all(puts);
  });
}

/* Write changed rows to the stores + enqueue their outbox entries in ONE
   transaction — a crash between the row write and the enqueue can never
   happen. changes: [{op, table, row, rowId, payload, conflict, rpc,
   args, idempotency_key, kind, localOrderId, localMovementId, reason}]
   op: 'upsert' (store row + outbox upsert) | 'put' (store row only, a
   server-confirmed mirror) | 'delete' (remove row + tombstone + outbox
   delete) | 'rpc' (outbox rpc entry only) | 'reset' (outbox reset entry).
   Bare save() (no changes) persists the whole DB — the mirror-write
   sites (sale success, refund refresh, staff link) have no delta to
   enqueue, but their rows must still reach the disk. */
function save(changes){
  if(!USE_IDB){
    /* Migration failed / IndexedDB unavailable: local-only. The data is
       safe in localStorage; the migration retries on the next open. */
    /* 1.0.23 (LATENT-4): rpc entries used to vanish here — no outbox
       entry was ever created, so a Pending sale had no flush path.
       Hold them in the legacy outbox key (the migration adopts it, now
       for any rpc kind, not just sales). Upsert/delete rows are already
       in the localStorage blob and re-stamp _dirty on migration. */
    (changes || []).forEach(function(ch){
      if(!ch || ch.op !== 'rpc') return;
      try{
        const raw = JSON.parse(localStorage.getItem(OUTBOX_KEY) || 'null');
        const d = (raw && Array.isArray(raw.items)) ? raw : { shopId: activeShopId || loadLocalShopId(), items: [] };
        d.items.push({ payload: ch.args || ch.payload || null, key: ch.idempotency_key || null, rpc: ch.rpc, kind: ch.kind || null, localOrderId: ch.localOrderId || null, localMovementId: ch.localMovementId || null, createdAt: Date.now() });
        localStorage.setItem(OUTBOX_KEY, JSON.stringify(d));
      }catch(e){ logSwallowed('legacyOutbox', e); }
    });
    persistLocal();
    retryPendingPhotos();
    return Promise.resolve();
  }
  if(!changes || !changes.length){
    return idbPutAll().then(function(){ scheduleFlush(); retryPendingPhotos(); }).catch(function(e){ handleIdbError(e); });
  }
  return idb.transaction('rw', idb.tables, function(){
    const ops = [];
    changes.forEach(function(ch){
      if(!ch) return;
      if(ch.op === 'upsert' && ch.row){
        /* Mark the LIVE row dirty too (not just the stored copy): the
           pull's conflict check reads the in-memory row. */
        ch.row._dirty = 1;
        const row = Object.assign({}, ch.row);
        ops.push(idb.table(ch.table).put(row));
        ops.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'upsert', table: ch.table, row_id: ch.rowId || row.id, payload: ch.payload || null, conflict: ch.conflict || 'id', rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() }));
      } else if(ch.op === 'upsert'){
        /* Upsert with no local row (e.g. the stock_balances zero row
           for a new product): nothing to store, just the outbox entry. */
        ops.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'upsert', table: ch.table, row_id: ch.rowId || null, payload: ch.payload || null, conflict: ch.conflict || 'id', rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() }));
      } else if(ch.op === 'put' && ch.row){
        ops.push(idb.table(ch.table).put(Object.assign({}, ch.row)));
      } else if(ch.op === 'delete'){
        ops.push(idb.table(ch.table).delete(ch.rowId));
        ops.push(idb.table('tombstones').put({ table: ch.table, rowId: String(ch.rowId), shopId: activeShopId || null, branchId: activeBranchId || null, deletedAt: new Date().toISOString(), deletedBy: authUid() }));
        /* 1.0.23 (LATENT-8): drop any earlier upsert entries for this
           row (any status) — a failed upsert retried after the delete
           would otherwise resurrect the row on the server. */
        ops.push(idb.table('outbox').toArray().then(function(all){
          const seqs = (all || []).filter(function(e){ return e.op === 'upsert' && e.table === ch.table && String(e.row_id) === String(ch.rowId); }).map(function(e){ return e.seq; });
          return seqs.length ? idb.table('outbox').bulkDelete(seqs) : null;
        }));
        ops.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'delete', table: ch.table, row_id: ch.rowId, payload: null, conflict: null, rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() }));
      } else if(ch.op === 'rpc'){
        ops.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'rpc', table: null, row_id: null, payload: ch.args || ch.payload || null, rpc: ch.rpc, idempotency_key: ch.idempotency_key || null, kind: ch.kind || null, localOrderId: ch.localOrderId || null, localMovementId: ch.localMovementId || null, localProductId: ch.localProductId || null, localBranchId: ch.localBranchId || null, localPoId: ch.localPoId || null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() }));
      } else if(ch.op === 'reset'){
        ops.push(idb.table('outbox').add({ shop_id: activeShopId || null, branch_id: activeBranchId || null, op: 'reset', table: null, row_id: null, payload: { reason: ch.reason || 'restore' }, rpc: null, idempotency_key: null, status: 'pending', attempts: 0, last_error: '', last_attempt_at: null, created_at: Date.now() }));
      }
    });
    return Promise.all(ops);
  }).then(function(){
    /* Await the reservation rebuild before resolving: callers that render
       after save() (e.g. the sale path) must see the fresh cache, or the
       grid shows the pre-sale stock while the receipt is open. */
    return updateReservationCache().then(function(){
      scheduleFlush();
      retryPendingPhotos();
    });
  }).catch(function(e){ handleIdbError(e); });
}

/* ================= local reservation (design §9) ================= */
/* Displayed availability = stock − Σ quantities of this device's PENDING
   complete_sale entries. The reservation is DERIVED from the outbox, not
   stored — restarting the app rebuilds it exactly. Kept in memory for
   the sync render path; rebuilt from the outbox at boot and after every
   enqueue / flush change. */
let pendingReservations = {}; /* productId -> qty reserved */
function rebuildReservations(){
  if(!USE_IDB) return Promise.resolve();
  /* 1.0.23 (LATENT-7): blocked entries reserve stock too — a suspended
     member's pending sales used to free their reservation, so the same
     stock could be sold again and both sales would fail on reactivation. */
  return idb.table('outbox').where('status').anyOf(['pending', 'blocked']).toArray().then(function(entries){
    const map = {};
    entries.forEach(function(e){
      if(e.op === 'rpc' && e.rpc === 'complete_sale' && e.payload && Array.isArray(e.payload.p_items)){
        e.payload.p_items.forEach(function(it){
          if(it.product_id) map[it.product_id] = (map[it.product_id] || 0) + (Number(it.quantity) || 0);
        });
      }
    });
    pendingReservations = map;
  }).catch(function(e){ logSwallowed('reservations', e); pendingReservations = {}; });
}
function updateReservationCache(){ return rebuildReservations(); }
function reservedQty(productId){ return pendingReservations[productId] || 0; }
/* Available stock for display / add-to-cart: the ledger stock minus what
   this device's pending sales already claimed. */
function availableStock(p){ return Math.max(0, (p ? (p.stock || 0) : 0) - reservedQty(p ? p.id : null)); }

function load(){
  try{
    const raw = localStorage.getItem(KEY);
    if(raw){ const d = JSON.parse(raw); if(d && d.products && d.settings) return ensureCollections(d); }
  }catch(e){}
  return null;
}

/* ================= Supabase cloud sync (plain fetch, no libraries) ================= */
/* Offline-first: localStorage is the source of truth on this device; the cloud is
   a shared copy. If Supabase is unreachable, everything keeps working locally
   and the next save retries the push. */

const SB_URL = 'https://lvvulqjawnowqhiulmow.supabase.co';

const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx2dnVscWphd25vd3FoaXVsbW93Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU1MzU2MDksImV4cCI6MjExMTExMTYwOX0.nB-3sc9m938ZC6tex0xUsOB69hQyj3dwmb9v2deavFA';

/* Tables the pull fetches (server-owned tables are READ here — the app
   never writes them directly; writes go through the outbox in sync.js).
   'movements' is gone: the table was renamed to inventory_movements in
   Stage 4 (04o). */
/* Refunds are server-owned like orders and inventory_movements (Stage 5a):
   the app pulls them for display and never writes them — refunds are
   created only through the RPCs in refunds.js. */
const SB_TABLES = ['products','customers','staff','orders','expenses','inventory_movements','refunds','refund_items','suppliers','purchase_orders','purchase_order_items','app_settings'];

function sbHeaders(json){
  const h = { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + (authSession ? authSession.access_token : SB_KEY) };
  if(json) h['Content-Type'] = 'application/json';
  return h;
}

/* Call a Supabase RPC (POST /rest/v1/rpc/<fn>). The function returns its
   value as JSON (a text return comes back as a JSON string). */
function sbRpc(fn, params){
  if(!authSession) return Promise.reject(new Error('no session'));
  return fetch(SB_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: sbHeaders(true),
    body: JSON.stringify(params || {})
  }).then(function(r){
    if(r.status === 401) handleAuthError(401);
    else if(r.status === 403) handleAuthError(403);
    if(!r.ok) return r.text().then(function(t){ throw new Error('rpc ' + fn + ' ' + r.status + ' ' + (t || '')); });
    /* Void RPCs (suspend_member, reactivate_member, set_member_role,
       …) answer 204 No Content with an EMPTY body — r.json() on that
       throws "Unexpected end of JSON input" even though the change
       already committed (2026-11-29: every Suspend/Reactivate tap
       errored this way while the server had already flipped the
       row). Read text first; an empty body means success with no
       value. */
    return r.text().then(function(t){ return t ? JSON.parse(t) : null; });
  });
}

/* ================= Stage 5d — audit log ================= */
/* Best-effort audit write via the log_audit() RPC (SECURITY DEFINER;
   identity is derived server-side — the app never sends a user id, and a
   forged shop id is rejected, not rewritten). NEVER blocks the business
   action and NEVER throws: call it after the action succeeds, never
   await it in a way that blocks the UI, and never include passwords,
   tokens, codes, or photo data URIs in any argument (design §9).
   - No session / no active shop yet (e.g. login before the membership
     resolves): nothing to write with — skip silently.
   - Network failure (the fetch rejects): enqueue {op:'rpc',
     fn:'log_audit'} in the outbox via save() — flushRpc replays it with
     the same args, so occurred_at (the ORIGINAL action time) is
     preserved. A 401 is treated the same way: the entry stays pending
     and flushes after the next sign-in.
   - Hard failure (the server answered 400/403/404/409/422 — forbidden,
     suspended, unknown action, or log_audit not deployed yet): do NOT
     enqueue (it would fail forever); write to the failed-sync log and
     move on. No toast — a failed audit write is an admin problem, not a
     cashier problem (design §6.2).
   The one accepted loss: auth.logout — the row is written before the
   session is cleared, and if that call fails there is no session left
   to retry with. */
function logAudit(action, entity, entityId, previous, next, details, occurredAt){
  try{
    if(!authSession || !activeShopId) return Promise.resolve();
    var body = { p_shop_id: activeShopId, p_branch_id: activeBranchId || null, p_action: action,
                 p_entity: entity || null, p_entity_id: (entityId == null ? null : String(entityId)),
                 p_previous: previous || null, p_new: next || null,
                 p_details: details || null,
                 p_occurred_at: occurredAt ? new Date(occurredAt).toISOString() : new Date().toISOString() };
    return fetch(SB_URL + '/rest/v1/rpc/log_audit', {
      method: 'POST', headers: sbHeaders(true),
      body: JSON.stringify(body)
    }).then(function(r){
      if(r.ok) return;
      /* The server answered with a failure: read the status, then treat
         it as hard — except 401 (dead session: queue it, it flushes
         after the next sign-in) and 429/5xx (transient: queue it). */
      return r.text().then(function(){
        if(r.status === 401 || r.status === 429 || r.status >= 500){
          return save([{ op: 'rpc', rpc: 'log_audit', args: body, kind: 'audit' }]).catch(function(e){ logSwallowed('logAuditQueue', e); });
        }
        if(typeof logSyncEvent === 'function') logSyncEvent({ op: 'rpc', rpc: 'log_audit' }, 'failed', 'audit ' + r.status + ' ' + action);
      });
    }).catch(function(){
      /* Network failure (or a save() failure above is already swallowed):
         queue for retry — occurred_at is already in the body. A fetch
         rejection means the request never reached the server. */
      try{ return save([{ op: 'rpc', rpc: 'log_audit', args: body, kind: 'audit' }]).catch(function(e2){ logSwallowed('logAuditQueue', e2); }); }catch(e){ return Promise.resolve(); }
    });
  }catch(e){ return Promise.resolve(); }
}

/* Shallow copy of a product row for an audit snapshot — photoPending
   (a local data URI, 30–70 KB of base64) is NEVER audited (design §9);
   photo stays as the public URL string or null. */
function productSnapshot(p){
  if(!p) return null;
  var c = Object.assign({}, p);
  delete c.photoPending;
  delete c._dirty;
  delete c._base_updated_at;
  return c;
}

/* ================= Stage 5c — report RPCs ================= */
/* Call a report function (report_dashboard, report_sales_daily, …) through
   sbRpc and normalise the failure: the caller gets an Error with .code
   'AUTH' (401 / no session — the login redirect already fired), 'FORBIDDEN'
   (the server's role check refused — never retry, never fall back to local
   data, never show a partial table) or 'OFFLINE' (the request never
   reached the server — the caller may use the local mirror instead).
   A report function returns a SETOF, so PostgREST answers an ARRAY of rows
   (one row for report_dashboard / report_daily_close); reportRpc returns
   that array untouched — callers unwrap it. */
function reportRpc(fn, args){
  return sbRpc(fn, args).catch(function(e){
    const err = new Error(rpcErrorMessage(e) || String((e && e.message) || e));
    const code = rpcErrorCode(e);
    /* FORBIDDEN covers the server's role refusals (FORBIDDEN) and the
       membership errors (NOT_A_MEMBER / NO_BRANCH_ASSIGNED /
       NO_STAFF_LINK): the caller must show the access message, never a
       local fallback. A 4xx/5xx the server DID answer is 'ERROR' — the
       server was reached, so the offline mirror must not stand in for
       it. Only a request that never reached the server is 'OFFLINE'. */
    if(code === 'FORBIDDEN' || code === 'NOT_A_MEMBER' || code === 'NO_BRANCH_ASSIGNED' || code === 'NO_STAFF_LINK' || /FORBIDDEN/.test(err.message)) err.code = 'FORBIDDEN';
    else if(!authSession || (e && e.message === 'no session') || /\b401\b/.test(err.message)) err.code = 'AUTH';
    else if(isNetworkError(e)) err.code = 'OFFLINE';
    else err.code = 'ERROR';
    err.serverCode = code;
    err.cause = e;
    throw err;
  });
}
/* One row out of a report RPC result (PostgREST returns an array; a void
   answer is null). */
function reportRow(res){ return Array.isArray(res) ? (res[0] || null) : res; }

/* Pull one table, ALWAYS scoped to this shop. There is no unfiltered
   fallback: if the shop is not resolved (offline, or resolution failed),
   the pull fails closed — the app keeps its local data and never fetches
   rows it has no right to see. */
/* Page a PostgREST list until a short page. One response caps at
   1000 rows (C-3) and nothing in the app paged before 1.0.20, so a
   busy shop's oldest orders silently vanished from the local mirror.
   `order` must make the paging stable — callers pass it in the URL. */
function fetchPagedJson(url){
  function page(offset){
    return fetch(url + '&limit=1000&offset=' + offset, { headers: sbHeaders(false) })
      .then(function(r){
        if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
        if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
        if(!r.ok) throw new Error('sb ' + r.status);
        return r.json();
      }).then(function(rows){
        rows = rows || [];
        if(rows.length < 1000) return rows;
        if(offset === 0) console.warn('paging ' + url.split('?')[0] + ' past 1000 rows');
        return page(offset + 1000).then(function(rest){ return rows.concat(rest); });
      });
  }
  return page(0);
}

/* Upsert rows, asking PostgREST for the written rows back
   (Prefer: return=representation) so the caller can read the server's
   updated_at for the _base_updated_at bookkeeping. Returns a promise of
   the written rows (or [] when the server answers minimal). */
function sbUpsertReturn(table, rows, conflict){
  if(!authSession) return Promise.resolve([]);
  if(!rows.length) return Promise.resolve([]);
  return fetch(SB_URL + '/rest/v1/' + table + '?on_conflict=' + encodeURIComponent(conflict || 'id'), {
    method: 'POST',
    headers: Object.assign(sbHeaders(true), { 'Prefer': 'resolution=merge-duplicates,return=representation' }),
    body: JSON.stringify(rows)
  }).then(function(r){
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    if(!r.ok) return r.text().then(function(t){ throw new Error('sb ' + r.status + ' ' + (t || '').slice(0, 200)); });
    return r.text().then(function(t){ try{ return t ? JSON.parse(t) : []; }catch(e){ return []; } });
  });
}

function sbUpsert(table, rows, conflict){
  if(!authSession) return Promise.resolve();
  if(!rows.length) return Promise.resolve();
  return fetch(SB_URL + '/rest/v1/' + table + '?on_conflict=' + encodeURIComponent(conflict || 'id'), {
    method: 'POST',
    headers: Object.assign(sbHeaders(true), { 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows)
  }).then(function(r){
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    /* 1.0.15: keep the server's message in the error — the table + status
       alone cannot name the cause (e.g. WHICH check constraint failed). */
    if(!r.ok) return r.text().then(function(t){ throw new Error('sb ' + r.status + ' ' + (t || '').slice(0, 200)); });
  });
}
/* The `photo` column on products holds the public Storage URL of the photo
   (SQL: alter table products add column if not exists photo text;). Until
   that runs, PostgREST rejects the upsert with 400 PGRST204 "Could not find
   the 'photo' column". Retry once WITHOUT photo and remember unsupported
   for this session, so a missing column can never break the products sync.
   Re-detected on the next app start, so photo URLs start syncing once the
   SQL is run. */

let PHOTO_SUPPORTED = true;

/* Products upsert with the written rows back (see sbUpsertReturn). */
function sbUpsertProductsReturn(rows){
  if(!authSession) return Promise.resolve([]);
  if(!rows.length) return Promise.resolve([]);
  const send = function(list){
    return fetch(SB_URL + '/rest/v1/products?on_conflict=id', {
      method: 'POST',
      headers: Object.assign(sbHeaders(true), { 'Prefer': 'resolution=merge-duplicates,return=representation' }),
      body: JSON.stringify(list)
    });
  };
  const stripPhoto = function(list){ return list.map(function(r){ const c = Object.assign({}, r); delete c.photo; return c; }); };
  const parse = function(r){
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    if(!r.ok) return r.text().then(function(t){ throw new Error('sb ' + r.status + ' ' + (t || '').slice(0, 200)); });
    return r.text().then(function(t){ try{ return t ? JSON.parse(t) : []; }catch(e){ return []; } });
  };
  if(!PHOTO_SUPPORTED) return send(stripPhoto(rows)).then(parse);
  return send(rows).then(function(r){
    if(r.ok) return parse(r);
    /* 1.0.23 (LATENT-6): a 401/403 on the first attempt used to throw a
       bare 'sb 401' without handleAuthError — the dead session stayed
       in place with no login redirect. */
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    return r.text().then(function(txt){
      if(r.status === 400 && txt && txt.indexOf('photo') >= 0){
        PHOTO_SUPPORTED = false;
        return send(stripPhoto(rows)).then(parse);
      }
      throw new Error('sb ' + r.status + ' ' + (txt || '').slice(0, 200));
    });
  });
}

function sbUpsertProducts(rows){
  if(!authSession) return Promise.resolve();
  if(!rows.length) return Promise.resolve();
  const send = function(list){
    return fetch(SB_URL + '/rest/v1/products?on_conflict=id', {
      method: 'POST',
      headers: Object.assign(sbHeaders(true), { 'Prefer': 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify(list)
    });
  };
  const stripPhoto = function(list){ return list.map(function(r){ const c = Object.assign({}, r); delete c.photo; return c; }); };
  if(!PHOTO_SUPPORTED) return send(stripPhoto(rows)).then(function(r){
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    if(!r.ok) return r.text().then(function(t){ throw new Error('sb ' + r.status + ' ' + (t || '').slice(0, 200)); });
  });
  return send(rows).then(function(r){
    if(r.ok) return;
    if(r.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
    if(r.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
    return r.text().then(function(txt){
      if(r.status === 400 && txt && txt.indexOf('photo') >= 0){
        PHOTO_SUPPORTED = false;
        return send(stripPhoto(rows)).then(function(r2){
          /* 1.0.23 (LATENT-6): same handleAuthError gap on the retry. */
          if(r2.status === 401){ handleAuthError(401); throw new Error('sb 401'); }
          if(r2.status === 403){ handleAuthError(403); throw new Error('sb 403'); }
          if(!r2.ok) return r2.text().then(function(t2){ throw new Error('sb ' + r2.status + ' ' + (t2 || '').slice(0, 200)); });
        });
      }
      throw new Error('sb ' + r.status + ' ' + (txt || '').slice(0, 200));
    });
  });
}

/* Product photos in Supabase Storage (bucket `product-photos`, public).
   Setup the user runs once (dashboard + SQL):
     1. Dashboard → Storage → New bucket `product-photos`, Public.
     2. Storage policies on storage.objects for authenticated users
        (insert / update / delete where bucket_id = 'product-photos'),
        plus a public read policy.
     3. alter table products add column if not exists photo text;
   Until the bucket/policies exist, uploads fail and the photo stays local
   as a pending data URI (p.photoPending) — retried on the next app start
   and on the next save. The DB column only ever receives a public URL
   (or null), never a data URI. */

const PHOTO_BUCKET = 'product-photos';

function storagePhotoUrl(path){ return SB_URL + '/storage/v1/object/public/' + PHOTO_BUCKET + '/' + path; }

function photoPathFromUrl(url){
  const pre = SB_URL + '/storage/v1/object/public/' + PHOTO_BUCKET + '/';
  return (url && url.indexOf(pre) === 0) ? url.slice(pre.length) : '';
}

function sbStorageDelete(path){
  if(!authSession || !path) return Promise.resolve();
  return fetch(SB_URL + '/storage/v1/object/' + PHOTO_BUCKET + '/' + path, {
    method: 'DELETE', headers: sbHeaders(false)
  }).catch(function(e){ logSwallowed('storageDelete', e); });
}

function dataUriToBlob(uri){
  return fetch(uri).then(function(r){ return r.blob(); });
}
/* Upload one product's pending photo. On success the old object is deleted,
   p.photo becomes the public URL and the pending data URI is cleared, then
   the URL is pushed to the cloud. On failure the pending photo stays local
   for a later retry. Never throws. */

let photoRetryRunning = false;

const photoUploading = {}; /* product id -> true while its upload is in flight */

function uploadProductPhoto(p){
  if(!p || !p.photoPending || !authSession || photoUploading[p.id]) return Promise.resolve(false);
  photoUploading[p.id] = true;
  const oldUrl = p.photo || '';
  const path = p.id + '-' + Date.now().toString(36) + Math.floor(Math.random()*1296).toString(36) + '.jpg';
  return dataUriToBlob(p.photoPending).then(function(blob){
    return fetch(SB_URL + '/storage/v1/object/' + PHOTO_BUCKET + '/' + path, {
      method: 'POST',
      headers: Object.assign(sbHeaders(false), { 'Content-Type': 'image/jpeg' }),
      body: blob
    }).then(function(r){ if(!r.ok) throw new Error('upload ' + r.status); });
  }).then(function(){
    const oldPath = photoPathFromUrl(oldUrl);
    if(oldPath && oldPath !== path) sbStorageDelete(oldPath);
    p.photo = storagePhotoUrl(path);
    p.photoPending = '';
    /* The new photo URL is a product change: persist + enqueue the
       product upsert (the flush sends it). */
    save([{ op: 'upsert', table: 'products', row: p, payload: toProductRow(p) }]);
    if(curView === 'pos' || curView === 'products' || curView === 'inventory') renderCurrent();
    return true;
  }).catch(function(e){ logSwallowed('photoUpload', e); return false; })
  .then(function(ok){ delete photoUploading[p.id]; return ok; });
}
/* Retry every pending photo upload (next app start, next save). Sequential,
   one at a time; a no-op when offline, signed out, or nothing is pending. */

function retryPendingPhotos(){
  if(photoRetryRunning || !authSession || !DB) return;
  const pending = DB.products.filter(function(p){ return p.photoPending && !photoUploading[p.id]; });
  if(!pending.length) return;
  photoRetryRunning = true;
  let chain = Promise.resolve();
  pending.forEach(function(p){
    chain = chain.then(function(){ return uploadProductPhoto(p); });
  });
  chain.then(function(){ photoRetryRunning = false; });
}

function toISO(ms){ return new Date(ms || Date.now()).toISOString(); }

function fromTS(s){ return s ? new Date(s).getTime() : 0; }

/* local (camelCase) -> Supabase row (snake_case) */

/* Stamp the shop (and, on branch-scoped rows, the active branch) on a row
   before it goes to the cloud. owner_id is still stamped too: the column
   exists on the legacy tables (it was the pre-Stage-2 migration key).
   The Stage-2 new tables have no owner_id column, so their mappers strip
   it with dropCols() — sending it fails the upsert with 400 PGRST204.
   updated_at is set on every upsert so delta sync can tell what changed. */
function withShop(row, branchScoped){
  const u = authUid();
  if(u) row.owner_id = u;
  if(activeShopId) row.shop_id = activeShopId;
  /* Branch is stamped only when the row does not already carry one.
     Before 1.0.20 every push re-stamped the CURRENT branch, so an
     expense or PO created on branch A silently moved to branch B
     when edited while on B. Rows keep their own branch; new rows
     (no branch yet) still get the current one. */
  if(branchScoped && activeBranchId && !row.branch_id) row.branch_id = activeBranchId;
  row.updated_at = new Date().toISOString();
  return row;
}

function toProductRow(p){
  const row = withShop({ id:p.id, name:p.name, sku:p.sku || null, barcode:p.barcode || null, category:p.category, brand:p.brand || null, selling_price:p.sellingPrice || 0, discount_price:(p.discountPrice == null ? null : p.discountPrice), stock:p.stock || 0, min_stock:p.minStock || 0, unit:p.unit || 'pc', description:p.description || null, supplier:p.supplier || null, supplier_id:(p.supplierId || null), active:(p.active !== false), photo:((p.photo && p.photo.indexOf('data:') === 0) ? null : (p.photo || null)) }, false);
  /* Defence in depth: a cashier never sends a cost price (they cannot save
     a product at all — §3 — and the push skips products for them; this
     makes sure a stale local cost can never overwrite the cloud value). */
  if(can('cost_prices')) row.cost_price = p.costPrice || 0;
  return row;
}

function toCustomerRow(c){ return withShop({ id:c.id, name:c.name, phone:c.phone || null, email:c.email || null, address:c.address || null, notes:c.notes || null }, false); }

function toStaffRow(m){ return withShop({ id:m.id, name:m.name, role:m.role, email:m.email || null, active:(m.active !== false), auth_uid:m.authUid || null, branch_id:m.branchId || null }, false); }

function toOrderRow(o){ return withShop({ id:o.id, order_number:o.orderNumber, customer_id:o.customerId || null, cashier:o.cashier || null, staff_id:o.staffId || null, subtotal:o.subtotal || 0, discount:o.discount || 0, tax:o.tax || 0, total:o.total || 0, payment_method:o.paymentMethod || null, amount_received:o.amountReceived || 0, change_amount:o.changeAmount || 0, status:o.status || 'Completed', items:o.items || [], created_at:toISO(o.createdAt) }, true); }

function toExpenseRow(e){ return withShop({ id:e.id, name:e.name, category:e.category, amount:e.amount || 0, payment_method:e.paymentMethod || null, note:e.note || null, date:toISO(e.date), branch_id:(e.branchId || null) }, true); }

/* The local mirror of inventory_movements (server-owned): the app reads
   it for display and never writes it — stock changes go through the RPCs.
   staff_id / unit_cost / related_movement_id arrived with Stage 4 (04m). */
function toMovementRow(m){ return withShop({ id:m.id, product_id:m.productId, type:m.type, quantity:m.quantity || 0, previous_stock:(m.previousStock == null ? null : m.previousStock), new_stock:(m.newStock == null ? null : m.newStock), reference:m.reference || null, note:m.note || null, staff_id:(m.staffId || null), unit_cost:(m.unitCost == null ? null : m.unitCost), related_movement_id:(m.relatedMovementId || null), created_at:toISO(m.createdAt) }, true); }

function toSupplierRow(s){ return dropCols(withShop({ id:s.id, name:s.name, phone:s.phone || null, email:s.email || null, address:s.address || null, notes:s.notes || null, active:(s.active !== false) }, false), ['owner_id']); }

function toPurchaseOrderRow(po){ return dropCols(withShop({ id:po.id, po_number:po.poNumber, supplier_id:(po.supplierId || null), status:po.status || 'draft', order_date:toISO(po.orderDate), expected_date:(po.expectedDate || null), received_date:(po.receivedDate ? toISO(po.receivedDate) : null), total:po.total || 0, notes:po.notes || null, created_by:(po.createdBy || null), branch_id:(po.branchId || null) }, true), ['owner_id']); }

function toPurchaseOrderItemRow(it){ return dropCols(withShop({ id:it.id, purchase_order_id:it.purchaseOrderId, product_id:it.productId || null, product_name:it.productName, quantity:it.quantity || 0, unit_cost:it.unitCost || 0, received_qty:it.receivedQty || 0, line_total:it.lineTotal || 0 }, false), ['owner_id', 'updated_at']); }

/* Drop keys the target table does not have. withShop() stamps owner_id +
   updated_at on every row, but the Stage-2 new tables were created
   without them (suppliers + purchase_orders: no owner_id;
   purchase_order_items: neither). Sending an unknown column makes
   PostgREST reject the upsert with 400 PGRST204 and aborts the whole
   push — this was the 2026-11-29 "Sync failed" (suppliers · 400 ·
   PGRST204 owner_id), even though jobs 1–5 had already synced. */
function dropCols(row, keys){ keys.forEach(function(k){ delete row[k]; }); return row; }
/* The shop's settings live in app_settings now (one row per shop, keyed by
   shop_id — upserted on shop_id, so no id is needed). The legacy `settings`
   table is frozen: the app never writes it again. No next_order_seq here —
   app_settings has no such column, and order numbers come from the server. */
function toAppSettingsRow(db){ const s = db.settings; return { shop_id: activeShopId, store_name:s.storeName, address:s.address || null, phone:s.phone || null, currency:s.currency || 'THB', lang:s.lang || 'my', tax_rate:(s.taxRate == null ? 0 : s.taxRate), receipt_size:s.receiptSize || '80mm', invoice_prefix:((s.invoicePrefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || null), updated_at:new Date().toISOString() }; }

/* Supabase row (snake_case) -> local (camelCase) */

function fromProductRow(r){ return { id:r.id, name:r.name, sku:r.sku || '', barcode:r.barcode || '', category:r.category, brand:r.brand || '', costPrice:Number(r.cost_price) || 0, sellingPrice:Number(r.selling_price) || 0, discountPrice:(r.discount_price == null ? null : Number(r.discount_price)), stock:Number(r.stock) || 0, minStock:Number(r.min_stock) || 0, unit:r.unit || 'pc', description:r.description || '', supplier:r.supplier || '', supplierId:r.supplier_id || '', active:(r.active !== false), photo:((r.photo && r.photo.indexOf('data:') === 0) ? '' : (r.photo || '')) }; }

function fromCustomerRow(r){ return { id:r.id, name:r.name, phone:r.phone || '', email:r.email || '', address:r.address || '', notes:r.notes || '' }; }

function fromStaffRow(r){ return { id:r.id, name:r.name, role:r.role, email:r.email || '', active:(r.active !== false), authUid:r.auth_uid || '', branchId:r.branch_id || null }; }

function fromOrderRow(r){ return { id:r.id, orderNumber:r.order_number, customerId:r.customer_id || '', cashier:r.cashier || '', staffId:r.staff_id || null, subtotal:Number(r.subtotal) || 0, discount:Number(r.discount) || 0, tax:Number(r.tax) || 0, total:Number(r.total) || 0, refundedTotal:Number(r.refunded_total) || 0, paymentMethod:r.payment_method || '', amountReceived:Number(r.amount_received) || 0, changeAmount:Number(r.change_amount) || 0, status:r.status || 'Completed', items:r.items || [], createdAt:fromTS(r.created_at) }; }

function fromRefundRow(r){ return { id:r.id, shopId:r.shop_id || '', kind:r.kind || 'refund', status:r.status || 'pending', refundNumber:r.refund_number || '', orderId:r.order_id || '', subtotal:Number(r.subtotal) || 0, discount:Number(r.discount) || 0, tax:Number(r.tax) || 0, total:Number(r.total) || 0, refundMethod:r.refund_method || '', reason:r.reason || '', note:r.note || '', restock:(r.restock !== false), requestedBy:r.requested_by || null, approvedBy:r.approved_by || null, approvedAt:(r.approved_at ? fromTS(r.approved_at) : null), rejectedReason:r.rejected_reason || '', createdAt:fromTS(r.created_at) }; }

function fromRefundItemRow(r){ return { id:r.id, refundId:r.refund_id || '', orderItemId:r.order_item_id || '', productId:r.product_id || null, productName:r.product_name || '', quantity:Number(r.quantity) || 0, unitPrice:Number(r.unit_price) || 0, lineTotal:Number(r.line_total) || 0 }; }

function fromExpenseRow(r){ return { id:r.id, name:r.name, category:r.category, amount:Number(r.amount) || 0, paymentMethod:r.payment_method || '', note:r.note || '', date:fromTS(r.date), branchId:r.branch_id || null }; }

function fromMovementRow(r){ return { id:r.id, productId:r.product_id, type:r.type, quantity:Number(r.quantity) || 0, previousStock:(r.previous_stock == null ? null : Number(r.previous_stock)), newStock:(r.new_stock == null ? null : Number(r.new_stock)), reference:r.reference || '', note:r.note || '', staffId:r.staff_id || null, unitCost:(r.unit_cost == null ? null : Number(r.unit_cost)), relatedMovementId:r.related_movement_id || null, createdAt:fromTS(r.created_at) }; }

function fromSupplierRow(r){ return { id:r.id, name:r.name, phone:r.phone || '', email:r.email || '', address:r.address || '', notes:r.notes || '', active:(r.active !== false) }; }

function fromPurchaseOrderRow(r){ return { id:r.id, poNumber:r.po_number, supplierId:r.supplier_id || null, status:r.status || 'draft', orderDate:fromTS(r.order_date), expectedDate:(r.expected_date || ''), receivedDate:(r.received_date ? fromTS(r.received_date) : null), total:Number(r.total) || 0, notes:r.notes || '', createdBy:r.created_by || null, branchId:r.branch_id || null }; }

function fromPurchaseOrderItemRow(r){ return { id:r.id, purchaseOrderId:r.purchase_order_id, productId:r.product_id || null, productName:r.product_name, quantity:Number(r.quantity) || 0, unitCost:Number(r.unit_cost) || 0, receivedQty:Number(r.received_qty) || 0, lineTotal:Number(r.line_total) || 0 }; }

/* Stage 5b: cloudHasRows / cloudToLocal (the cloud-wins whole-database
   replace) are deleted. The pull MERGES now — see sync.js pullAll /
   mergeTable. Nothing in the app may replace the local database with
   the cloud copy any more (audit C-1). */
