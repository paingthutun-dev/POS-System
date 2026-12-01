/* refunds.js — Stage 5a (1.0.12). Refund + void UI and RPC calls (STEP 6).
   The server is the only writer: refunds are created ONLY through the
   RPCs (request_refund / create_refund / approve_refund / reject_refund /
   void_order); the app never upserts refunds/refund_items and never
   adjusts local stock for a refund — the RPC restocks exactly once, and
   the next pull brings the server's order + stock back. Refunds are
   online-only: offline the buttons toast and do nothing (no held-refund
   outbox; Stage 5b owns offline). */
'use strict';

/* ================= shared helpers ================= */

/* Net sales rule (STEP 6 design §4 / app-changes §4.1) — the ONE rule
   Dashboard, Excel and customer lifetime totals all use: a Completed
   order counts at full total, a PartiallyRefunded order at
   total − refunded_total, everything else (Refunded, Voided, Cancelled,
   Pending) at 0. */
function netOrderTotal(o){
  if(!o) return 0;
  /* A held (Pending) sale counts at full total — the goods changed hands,
     it just hasn't reached the server yet. The Dashboard and the Excel
     still leave Pending out of sales entirely (their own filters), so it
     is never counted as a sale until it syncs. */
  if(o.status === 'Completed' || o.status === 'Pending') return o.total || 0;
  if(o.status === 'PartiallyRefunded') return Math.max(0, (o.total || 0) - (o.refundedTotal || 0));
  return 0;
}

/* Approved refunds (kind 'refund' or 'void') in a time window — the
   "Refunds" line on the Dashboard and the Excel Summary. Pending and
   rejected requests move no money and are never counted. */
function refundsInPeriod(fromMs, toMs){
  return (DB.refunds || []).filter(function(r){
    return r.status === 'approved' && (r.kind === 'refund' || r.kind === 'void') &&
      r.createdAt >= fromMs && r.createdAt < toMs;
  });
}

/* The fixed reason list (refund-design §1.5). The value stored in the
   database is the canonical English text; the picker shows the
   localised label, and receipts map the stored text back. */
const REFUND_REASONS = [
  { key: 'refunds.reasonDefective', value: 'Defective / damaged' },
  { key: 'refunds.reasonWrongItem', value: 'Wrong item delivered' },
  { key: 'refunds.reasonChangedMind', value: 'Customer changed mind' },
  { key: 'refunds.reasonNotAsDescribed', value: 'Not as described' },
  { key: 'refunds.reasonLate', value: 'Late / no longer needed' },
  { key: 'refunds.reasonOther', value: 'Other' }
];
function tRefundReason(text){
  const found = REFUND_REASONS.find(function(r){ return r.value === text; });
  return found ? t(found.key) : (text || '');
}

/* A user's display name from their auth uid: the current user (membership
   staff name or sign-up display name), otherwise the linked staff row.
   Returns null when unknown — the receipt omits the name instead of
   showing a UUID. */
function staffNameForUid(uid){
  if(!uid) return null;
  if(authUid() && uid === authUid()){
    const m = loadMembership();
    return (m && m.staffName) || (authSession && authSession.displayName) || null;
  }
  const st = DB.staff.find(function(x){ return x.authUid === uid; });
  return st ? st.name : null;
}

/* Map a refund/void RPC failure to what the user sees. Shared codes
   (NOT_AUTHENTICATED / FORBIDDEN / INVALID_SHOP / INVALID_BRANCH /
   network) fall through to mapRpcError(); refund-specific codes get
   their own message. Raw server text is never shown. */
function mapRefundError(e, ctx){
  const code = rpcErrorCode(e);
  switch(code){
    case 'QUANTITY_ALREADY_REFUNDED': return t('refunds.alreadyRefundedQty');
    case 'ORDER_NOT_REFUNDABLE': return t('refunds.orderNotRefundable');
    case 'ORDER_VOIDED': return (ctx === 'void') ? t('refunds.alreadyVoided') : t('refunds.orderNotRefundable');
    case 'VOID_TOO_LATE': return t('refunds.voidTooLate');
    case 'VOID_HAS_REFUNDS': return t('refunds.voidHasRefunds');
    case 'REFUND_WINDOW_EXCEEDED': return t('refunds.windowExceeded');
    case 'SELF_APPROVAL': return t('refunds.selfApproval');
    case 'REFUND_NOT_PENDING': return t('refunds.notPending');
    case 'INVALID_METHOD': case 'INVALID_PAYMENT_METHOD': return t('refunds.invalidMethod');
    case 'INVALID_REASON': return t('refunds.reasonRequired');
    case 'INVALID_ITEM': return t('refunds.noItems');
    case 'ORDER_NOT_FOUND': return t('refunds.orderGone');
    case 'REFUND_NOT_FOUND': return t('refunds.refundGone');
    case 'REFUND_MATH': return t('refunds.mathError');
    case 'ORDER_ITEMS_MISSING': return t('refunds.orderNoItems');
    case 'IDEMPOTENCY_KEY_REQUIRED': return t('refunds.tryAgain');
    default: return mapRpcError(e);
  }
}

function refundableOrder(order){
  return order && (order.status === 'Completed' || order.status === 'PartiallyRefunded');
}

function orderRefunds(orderId){
  return (DB.refunds || []).filter(function(r){ return r.orderId === orderId; });
}

function orderVoidNumber(orderId){
  const v = (DB.refunds || []).find(function(r){ return r.orderId === orderId && r.kind === 'void'; });
  return v ? v.refundNumber : '';
}

function tRefundStatus(s){
  return s === 'pending' ? t('refunds.pending') : s === 'approved' ? t('refunds.approved') : s === 'rejected' ? t('refunds.rejected') : s;
}

function refundBadge(s){
  return s === 'pending' ? 'warn' : s === 'approved' ? 'good' : 'bad';
}

/* After a refund/void RPC succeeds, the server holds the truth (order
   status, refunded_total, stock). Re-pull so the local lists show it.
   Background only — the receipt already shows the server's reply, and a
   failed pull never blocks the user (the next save/pull retries).
   Stage 5b: the pull MERGES now (it never replaces local data), so no
   flush-first is needed — the outbox flushes on its own schedule. */
function refreshRefundsAfterRpc(){
  if(!authSession) return;
  pullAll().then(function(){
    renderCurrent();
  }).catch(function(){ /* the next pull retries; nothing to show */ });
}

/* ================= refund summary (RPC JSON <-> local rows) ================= */

/* refund_summary() reply (snake_case) -> one camelCase shape used by the
   receipt. Used for create/approve/reject/void replies and for history
   taps (via summaryFromLocal, same shape). */
function normalizeRefundSummary(s){
  return {
    id: s.refund_id || '', kind: s.kind || 'refund', status: s.status || 'approved',
    refundNumber: s.refund_number || '', orderId: s.order_id || '',
    orderNumber: s.order_number || '', orderStatus: s.order_status || '',
    orderTotal: Number(s.order_total) || 0,
    orderCreatedAt: s.order_created_at ? Date.parse(s.order_created_at) : 0,
    subtotal: Number(s.subtotal) || 0, discount: Number(s.discount) || 0,
    tax: Number(s.tax) || 0, total: Number(s.total) || 0,
    refundMethod: s.refund_method || '', reason: s.reason || '', note: s.note || '',
    restock: s.restock !== false, requestedBy: s.requested_by || null,
    approvedBy: s.approved_by || null, approvedAt: s.approved_at || null,
    rejectedReason: s.rejected_reason || '',
    createdAt: s.created_at ? Date.parse(s.created_at) : Date.now(),
    items: (s.items || []).map(function(it){
      return { productName: it.product_name || '', quantity: Number(it.quantity) || 0,
        unitPrice: Number(it.unit_price) || 0, lineTotal: Number(it.line_total) || 0 };
    })
  };
}

/* Same shape from the local pull (DB.refunds + DB.refund_items) — for
   tapping a row in the Refunds history. Never rendered from local cart
   math: the rows are the server's own. */
function summaryFromLocal(ref){
  const order = DB.orders.find(function(o){ return o.id === ref.orderId; });
  const items = (DB.refundItems || []).filter(function(ri){ return ri.refundId === ref.id; }).map(function(ri){
    return { productName: ri.productName, quantity: ri.quantity, unitPrice: ri.unitPrice, lineTotal: ri.lineTotal };
  });
  return {
    id: ref.id, kind: ref.kind, status: ref.status, refundNumber: ref.refundNumber,
    orderId: ref.orderId, orderNumber: order ? order.orderNumber : '',
    orderStatus: order ? order.status : '', orderTotal: order ? order.total : 0,
    orderCreatedAt: order ? order.createdAt : 0,
    subtotal: ref.subtotal, discount: ref.discount, tax: ref.tax, total: ref.total,
    refundMethod: ref.refundMethod, reason: ref.reason, note: ref.note,
    restock: ref.restock, requestedBy: ref.requestedBy, approvedBy: ref.approvedBy,
    approvedAt: ref.approvedAt, rejectedReason: ref.rejectedReason,
    createdAt: ref.createdAt, items: items
  };
}

/* ================= refund receipt ================= */

function refundReceiptHtml(s){
  const shop = DB.settings;
  const isVoid = s.kind === 'void';
  const order = DB.orders.find(function(o){ return o.id === s.orderId; });
  const lines = s.items.map(function(it){
    return '<div class="receipt-item"><div class="ri-main"><span>' + esc(it.productName) + ' × ' + it.quantity + '</span><strong>' + money(it.lineTotal) + '</strong></div>' +
      '<small>' + money(it.unitPrice) + ' × ' + it.quantity + '</small></div>';
  }).join('');
  /* A pending request has no final amounts yet (the row stores 0 until
     execution) — show the estimated total from its lines, labelled as an
     estimate. Never show a 0 total as if it were the refund. */
  const isPending = s.status === 'pending';
  const estTotal = round2(s.items.reduce(function(a, it){ return a + (it.lineTotal || 0); }, 0));
  const total = isPending ? estTotal : s.total;
  const origMethod = order ? order.paymentMethod : '';
  const override = origMethod && s.refundMethod && s.refundMethod !== origMethod;
  const reqName = staffNameForUid(s.requestedBy);
  const appName = staffNameForUid(s.approvedBy);
  return '<div class="receipt-paper w80">' +
    '<h3>' + esc(shop.storeName) + '</h3><p>' + esc(shop.address) + '<br>' + esc(shop.phone) + '</p>' +
    '<div class="receipt-meta"><span><strong>' + esc(t(isVoid ? 'refunds.voidReceipt' : 'refunds.refundReceipt')) + '</strong></span>' +
    '<span>' + esc(isVoid ? 'VO' : 'RF') + ': ' + esc(s.refundNumber) + '</span>' +
    '<span>' + esc(t('receipt.date')) + ': ' + fmtDate(s.createdAt) + '</span>' +
    '<span>' + esc(t('refunds.originalInvoice')) + ': ' + esc(s.orderNumber) + (s.orderCreatedAt ? ' · ' + fmtDay(s.orderCreatedAt) : '') + '</span>' +
    (reqName ? '<span>' + esc(t('refunds.requestedBy')) + ': ' + esc(reqName) + '</span>' : '') +
    (appName ? '<span>' + esc(t('refunds.approvedBy')) + ': ' + esc(appName) + '</span>' : '') + '</div>' +
    lines +
    '<div class="receipt-summary">' +
    (isPending ? '' :
      '<div class="receipt-line"><span>' + esc(t('receipt.subtotal')) + '</span><span>' + money(s.subtotal) + '</span></div>' +
      (s.discount > 0 ? '<div class="receipt-line"><span>' + esc(t('receipt.discount')) + '</span><span>−' + money(s.discount) + '</span></div>' : '') +
      '<div class="receipt-line"><span>' + esc(t('receipt.tax')) + '</span><span>' + money(s.tax) + '</span></div>') +
    '<div class="receipt-total"><span>' + esc(t('receipt.total')) + '</span><strong>' + money(total) + '</strong></div>' +
    '<div class="receipt-line"><span>' + esc(t('refunds.method')) + '</span><span>' + esc(s.refundMethod ? tPay(s.refundMethod) : '—') + (override ? ' (' + esc(t('refunds.originalMethod')) + ': ' + esc(tPay(origMethod)) + ')' : '') + '</span></div>' +
    '<div class="receipt-line"><span>' + esc(t('refunds.reason')) + '</span><span>' + esc(tRefundReason(s.reason)) + '</span></div>' +
    (s.note ? '<div class="receipt-line"><span>' + esc(t('common.note')) + '</span><span>' + esc(s.note) + '</span></div>' : '') +
    (s.rejectedReason ? '<div class="receipt-line"><span>' + esc(t('refunds.reject')) + '</span><span>' + esc(s.rejectedReason) + '</span></div>' : '') +
    '<div class="receipt-line"><span>' + esc(t('refunds.stockReturned')) + '</span><span>' + esc(s.restock ? '✓' : '—') + '</span></div></div>' +
    (isPending ? '<p class="thanks">' + esc(t('refunds.estimate')) + '</p>' : '<p class="thanks">' + esc(t('receipt.thanks')) + '</p>') + '</div>';
}

function showRefundReceipt(s){
  const isVoid = s.kind === 'void';
  openModal(
    '<header><h2>' + esc(t(isVoid ? 'refunds.voidReceipt' : 'refunds.refundReceipt')) + ' · ' + esc(s.refundNumber) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    (s.status === 'pending' ? '<div class="pending-banner"><strong>' + esc(t('refunds.pending')) + '</strong><p>' + esc(t('refunds.estimate')) + '</p></div>' : '') +
    '<div id="receiptView">' + refundReceiptHtml(s) + '</div>' +
    '<div class="receipt-actions"><button class="btn" type="button" id="rrPrint">🖨 ' + esc(t('receipt.print')) + '</button>' +
    (s.refundMethod === 'Cash' && can('refund_void') ? '<button class="btn" type="button" id="rrDrawer">💵 ' + esc(t('drawer.open')) + '</button>' : '') +
    '<button class="btn" type="button" data-close>' + esc(t('common.close')) + '</button></div>'
  );
  document.getElementById('rrPrint').addEventListener('click', function(){
    document.getElementById('printArea').innerHTML = refundReceiptHtml(s);
    window.print();
  });
  const dr = document.getElementById('rrDrawer');
  if(dr) dr.addEventListener('click', openDrawerManual);
}

/* ================= receipt modal — refund / void buttons ================= */

/* Buttons under the sale receipt's actions (called from showReceipt in
   sales.js). Manager+: Refund + Void (same-day only). Cashier: Request
   refund. Nothing for a non-refundable status. */
function receiptRefundButtons(order){
  if(!refundableOrder(order)) return '';
  let h = '';
  if(can('refund_void')) h += '<button class="btn" type="button" id="rcRefund">' + esc(t('orders.refund')) + '</button>';
  else h += '<button class="btn" type="button" id="rcRefund">' + esc(t('refunds.request')) + '</button>';
  if(can('refund_void') && order.status === 'Completed' && isToday(order.createdAt))
    h += '<button class="btn danger" type="button" id="rcVoid">' + esc(t('refunds.void')) + '</button>';
  return h;
}

function bindReceiptRefundButtons(order){
  const rb = document.getElementById('rcRefund');
  if(rb) rb.addEventListener('click', function(){
    if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
    if(can('refund_void')){
      if(deny('refund_void')) return;
      openRefundSheet(order, 'create');
    } else {
      if(deny('sell')) return;
      openRefundSheet(order, 'request');
    }
  });
  const vb = document.getElementById('rcVoid');
  if(vb) vb.addEventListener('click', function(){
    if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
    if(deny('refund_void')) return;
    openVoidSheet(order);
  });
}

/* "Refunds" block under a sale receipt's totals (from the local pull —
   no extra fetch on open), plus the "Refunded so far" line. */
function receiptRefundBlock(order){
  const refs = orderRefunds(order.id);
  if(!refs.length) return '';
  const rows = refs.slice().sort(function(a, b){ return a.createdAt - b.createdAt; }).map(function(r){
    return '<div class="receipt-line"><span>' + esc(r.refundNumber) + ' · ' + esc(tRefundStatus(r.status)) + '</span><span>' + money(r.status === 'pending'
      ? (DB.refundItems || []).filter(function(ri){ return ri.refundId === r.id; }).reduce(function(a, ri){ return a + (ri.lineTotal || 0); }, 0)
      : r.total) + '</span></div>';
  }).join('');
  const soFar = (order.refundedTotal || 0) > 0
    ? '<div class="receipt-line"><span>' + esc(t('refunds.refundedSoFar')) + '</span><span>' + money(order.refundedTotal) + ' / ' + money(order.total) + '</span></div>' : '';
  return '<div class="refund-block"><div class="refund-block-title">' + esc(t('refunds.title')) + '</div>' + rows + soFar + '</div>';
}

/* ================= refund sheet ================= */

/* Client-side amount preview — the SAME formula as the server's
   refund_calc_line() (gross − pro-rata discount share + tax share).
   Labelled "Estimate": the RPC's total is final. When the selection
   covers ALL remaining refundable quantities, the server's
   full-remainder rule forces the total to exactly
   order.total − refunded_total, so the preview shows that instead. */
function refundLineCalc(order, unitPrice, qty){
  const gross = round2(unitPrice * qty);
  const disc = (order.subtotal > 0) ? round2(gross * order.discount / order.subtotal) : 0;
  const taxable = round2(gross - disc);
  const tax = ((order.subtotal - order.discount) > 0) ? round2(taxable * order.tax / (order.subtotal - order.discount)) : 0;
  return { gross: gross, discount: disc, tax: tax, lineTotal: round2(taxable + tax) };
}

function refundEstimate(order, lines){
  const picked = lines.filter(function(l){ return l.qty > 0; });
  if(!picked.length) return 0;
  const remaining = lines.filter(function(l){ return l.refundable_qty > 0; });
  if(remaining.length && remaining.every(function(l){ return l.qty === l.refundable_qty; }))
    return round2(Math.max(0, order.total - (order.refundedTotal || 0)));
  return round2(picked.reduce(function(s, l){ return s + refundLineCalc(order, l.unit_price, l.qty).lineTotal; }, 0));
}

let refundSheet = null; /* {order, mode, key, items:[{...refundable_items row, qty}], loading} */

function openRefundSheet(order, mode){
  if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
  if(mode === 'create' && deny('refund_void')) return;
  if(mode === 'request' && deny('sell')) return;
  /* The receipt modal closes first — the two modals never stack. The
     sheet opens immediately with a loading line; the caps come from
     refundable_items() and fill the steppers when they arrive. */
  closeModal();
  refundSheet = { order: order, mode: mode, key: uuidv4(), items: null };
  renderRefundSheet();
  sbRpc('refundable_items', { p_shop_id: activeShopId, p_order_id: order.id }).then(function(res){
    if(!refundSheet || refundSheet.order.id !== order.id) return;
    refundSheet.items = (res.items || []).map(function(it){
      return { order_item_id: it.order_item_id, product_id: it.product_id, product_name: it.product_name,
        unit_price: Number(it.unit_price) || 0, ordered_qty: Number(it.ordered_qty) || 0,
        refunded_qty: Number(it.refunded_qty) || 0, refundable_qty: Number(it.refundable_qty) || 0, qty: 0 };
    });
    renderRefundSheet();
  }).catch(function(err){
    refundSheet = null;
    closeModal();
    if(isNetworkError(err)) toast(t('refunds.noConnection'));
    else toast(mapRefundError(err));
    renderCurrent();
  });
}

function renderRefundSheet(){
  const sh = refundSheet;
  if(!sh) return;
  const order = sh.order;
  const isMgr = sh.mode === 'create';
  /* Method picker: the refund goes back by the original method. A
     Manager+ may override, only to Cash. A cashier sees the method as
     read-only text. A legacy order with no recorded method can only be
     refunded in Cash (the server rejects anything else against a NULL
     original). */
  const origMethod = order.paymentMethod || '';
  let methodHtml;
  if(isMgr){
    const opts = [];
    if(origMethod) opts.push(origMethod);
    if(origMethod !== 'Cash') opts.push('Cash');
    methodHtml = '<select id="rfMethod">' + opts.map(function(m){ return '<option value="' + esc(m) + '">' + esc(tPay(m)) + '</option>'; }).join('') + '</select>' +
      (origMethod && origMethod !== 'Cash' ? '<p class="muted" style="margin:6px 0 0">' + esc(t('refunds.cashOverride')) + '</p>' : '');
  } else {
    methodHtml = '<div class="summary-box"><div><span>' + esc(t('refunds.method')) + '</span><strong>' + esc(origMethod ? tPay(origMethod) : '—') + '</strong></div></div>';
  }
  const reasonOpts = '<option value="" disabled selected>—</option>' + REFUND_REASONS.map(function(r){
    return '<option value="' + esc(r.value) + '">' + esc(t(r.key)) + '</option>';
  }).join('');
  let itemsHtml;
  if(!sh.items){
    itemsHtml = '<div class="empty"><p>' + esc(t('sync.syncing')) + '</p></div>';
  } else if(!sh.items.length){
    itemsHtml = '<div class="empty"><p>' + esc(t('refunds.alreadyRefunded')) + '</p></div>';
  } else {
    itemsHtml = sh.items.map(function(it){
      const gone = it.refundable_qty <= 0;
      return '<div class="list-row' + (gone ? ' dimmed' : '') + '"><div class="grow"><strong>' + esc(it.product_name) + '</strong>' +
        '<small>' + money(it.unit_price) + ' · ' + esc(t('refunds.orderedRefunded', { ordered: it.ordered_qty, refunded: it.refunded_qty })) +
        (gone ? ' · ' + esc(t('refunds.alreadyRefunded')) : '') + '</small></div>' +
        '<span class="stepper"><button type="button" data-rf-dec="' + esc(it.order_item_id) + '" aria-label="' + esc(t('cart.decQty')) + '" ' + (gone ? 'disabled' : '') + '>−</button>' +
        '<input type="number" value="' + it.qty + '" min="0" max="' + it.refundable_qty + '" data-rf-qty="' + esc(it.order_item_id) + '" aria-label="Qty" ' + (gone ? 'disabled' : '') + '>' +
        '<button type="button" data-rf-inc="' + esc(it.order_item_id) + '" aria-label="' + esc(t('cart.incQty')) + '" ' + (gone ? 'disabled' : '') + '>＋</button></span></div>';
    }).join('') +
    '<div style="text-align:right;margin-top:8px"><button class="btn ghost" type="button" id="rfAll">' + esc(t('refunds.refundAll')) + '</button></div>';
  }
  openModal(
    '<header><h2>' + esc(t(isMgr ? 'orders.refund' : 'refunds.request')) + ' · ' + esc(order.orderNumber) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    '<div id="rfItems">' + itemsHtml + '</div>' +
    '<div class="summary-box" style="margin-top:12px"><div><span>' + esc(t('refunds.estimate')) + '</span><strong id="rfEstimate">' + money(0) + '</strong></div></div>' +
    fieldHtml(t('refunds.reason'), '<select id="rfReason">' + reasonOpts + '</select>') +
    fieldHtml(t('common.note'), '<input type="text" id="rfNote" placeholder="">') +
    '<label style="display:flex;gap:10px;align-items:flex-start;font-size:13px;font-weight:650;cursor:pointer;margin-bottom:14px"><input type="checkbox" id="rfRestock" checked style="width:18px;height:18px;margin-top:1px;flex:none"> <span>' + esc(t('refunds.restock')) + '</span></label>' +
    fieldHtml(t('refunds.method'), methodHtml) +
    '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
    '<button class="btn primary" type="button" id="rfSubmit">' + esc(t(isMgr ? 'refunds.refundNow' : 'refunds.requestRefund')) + '</button></div>'
  );
  /* Stepper bindings (re-attached on every render). */
  document.querySelectorAll('[data-rf-inc]').forEach(function(b){
    b.addEventListener('click', function(){ refundSheetQty(b.dataset.rfInc, 1); });
  });
  document.querySelectorAll('[data-rf-dec]').forEach(function(b){
    b.addEventListener('click', function(){ refundSheetQty(b.dataset.rfDec, -1); });
  });
  document.querySelectorAll('[data-rf-qty]').forEach(function(inp){
    inp.addEventListener('change', function(){ refundSheetSetQty(inp.dataset.rfQty, parseInt(inp.value, 10)); });
  });
  const allBtn = document.getElementById('rfAll');
  if(allBtn) allBtn.addEventListener('click', function(){
    if(!sh.items) return;
    sh.items.forEach(function(it){ it.qty = it.refundable_qty; });
    renderRefundSheet();
  });
  document.getElementById('rfSubmit').addEventListener('click', submitRefundSheet);
  updateRefundEstimate();
}

function refundSheetQty(orderItemId, delta){
  const sh = refundSheet;
  if(!sh || !sh.items) return;
  const it = sh.items.find(function(x){ return x.order_item_id === orderItemId; });
  if(!it) return;
  it.qty = Math.max(0, Math.min(it.refundable_qty, (it.qty || 0) + delta));
  const inp = document.querySelector('[data-rf-qty="' + orderItemId + '"]');
  if(inp) inp.value = it.qty;
  updateRefundEstimate();
}

function refundSheetSetQty(orderItemId, qty){
  const sh = refundSheet;
  if(!sh || !sh.items) return;
  const it = sh.items.find(function(x){ return x.order_item_id === orderItemId; });
  if(!it) return;
  it.qty = Math.max(0, Math.min(it.refundable_qty, Math.floor(qty) || 0));
  const inp = document.querySelector('[data-rf-qty="' + orderItemId + '"]');
  if(inp) inp.value = it.qty;
  updateRefundEstimate();
}

function updateRefundEstimate(){
  const sh = refundSheet;
  const el = document.getElementById('rfEstimate');
  if(!sh || !el) return;
  el.textContent = money(sh.items ? refundEstimate(sh.order, sh.items) : 0);
}

function submitRefundSheet(){
  const sh = refundSheet;
  if(!sh || !sh.items) return;
  const btn = document.getElementById('rfSubmit');
  if(btn && btn.disabled) return; /* double-tap guard — and the idempotency key is the backstop */
  const items = sh.items.filter(function(l){ return l.qty > 0; }).map(function(l){
    return { order_item_id: l.order_item_id, quantity: l.qty };
  });
  if(!items.length){ toast(t('refunds.noItems')); return; }
  const reason = (document.getElementById('rfReason') || {}).value || '';
  if(!reason){ toast(t('refunds.reasonRequired')); return; }
  const note = ((document.getElementById('rfNote') || {}).value || '').trim();
  if(reason === 'Other' && !note){ toast(t('refunds.noteRequired')); return; }
  const restock = document.getElementById('rfRestock') ? document.getElementById('rfRestock').checked : true;
  const methodEl = document.getElementById('rfMethod');
  const method = methodEl ? methodEl.value : (sh.order.paymentMethod || null);
  if(btn) btn.disabled = true;
  const fn = sh.mode === 'request' ? 'request_refund' : 'create_refund';
  sbRpc(fn, {
    p_shop_id: activeShopId, p_order_id: sh.order.id, p_items: items,
    p_reason: reason, p_note: note || null, p_restock: restock,
    p_method: method || null, p_idempotency_key: sh.key
  }).then(function(summary){
    const s = normalizeRefundSummary(summary);
    refundSheet = null;
    closeModal();
    refreshRefundsAfterRpc();
    showRefundReceipt(s);
    toast(t(sh.mode === 'request' ? 'refunds.requestSent' : 'refunds.refundDone'));
  }).catch(function(err){
    if(btn) btn.disabled = false;
    /* Network failure: keep the sheet open — a retry reuses the SAME
       idempotency key, so a refund that went through is returned
       instead of created twice. A business error never retries. */
    if(isNetworkError(err)){ toast(t('refunds.noConnection')); return; }
    const code = rpcErrorCode(err);
    if(code === 'QUANTITY_ALREADY_REFUNDED'){
      /* Someone refunded the same units meanwhile — re-fetch the caps
         and re-cap the steppers, keeping the sheet open. */
      toast(mapRefundError(err));
      sbRpc('refundable_items', { p_shop_id: activeShopId, p_order_id: sh.order.id }).then(function(res){
        if(!refundSheet) return;
        (res.items || []).forEach(function(ri){
          const it = sh.items.find(function(x){ return x.order_item_id === ri.order_item_id; });
          if(it){ it.refunded_qty = Number(ri.refunded_qty) || 0; it.refundable_qty = Number(ri.refundable_qty) || 0; it.qty = Math.min(it.qty, it.refundable_qty); }
        });
        renderRefundSheet();
      }).catch(function(){});
      return;
    }
    if(code === 'ORDER_NOT_REFUNDABLE' || code === 'ORDER_VOIDED'){
      toast(mapRefundError(err));
      refundSheet = null;
      closeModal();
      refreshRefundsAfterRpc();
      return;
    }
    toast(mapRefundError(err));
  });
}

/* ================= void sheet ================= */

function openVoidSheet(order){
  if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
  if(deny('refund_void')) return;
  closeModal();
  if(!isToday(order.createdAt)){
    /* Same-day guard in the UI (the RPC enforces it too): after the day
       closes, corrections must leave a trail — refund it instead. */
    openModal(
      '<header><h2>' + esc(t('refunds.voidTitle')) + ' · ' + esc(order.orderNumber) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
      '<p>' + esc(t('refunds.voidTooLate')) + '</p>' +
      '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
      '<button class="btn primary" type="button" id="voidToRefund">' + esc(t('orders.refund')) + '</button></div>'
    );
    document.getElementById('voidToRefund').addEventListener('click', function(){
      closeModal();
      openRefundSheet(order, 'create');
    });
    return;
  }
  openModal(
    '<header><h2>' + esc(t('refunds.voidTitle')) + ' · ' + esc(order.orderNumber) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    '<p>' + esc(t('refunds.voidConfirm')) + '</p>' +
    '<div class="summary-box"><div><span>' + esc(t('receipt.total')) + '</span><strong>' + money(order.total) + '</strong></div>' +
    '<div><span>' + esc(t('receipt.date')) + '</span><strong>' + fmtDate(order.createdAt) + '</strong></div></div>' +
    fieldHtml(t('refunds.reason'), '<input type="text" id="voidReason">') +
    '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
    '<button class="btn danger" type="button" id="voidSubmit">' + esc(t('refunds.void')) + '</button></div>'
  );
  document.getElementById('voidSubmit').addEventListener('click', function(){
    const btn = document.getElementById('voidSubmit');
    if(btn.disabled) return;
    const reason = (document.getElementById('voidReason') || {}).value.trim();
    if(!reason){ toast(t('refunds.reasonRequired')); return; }
    btn.disabled = true;
    sbRpc('void_order', {
      p_shop_id: activeShopId, p_order_id: order.id,
      p_reason: reason, p_idempotency_key: uuidv4()
    }).then(function(summary){
      closeModal();
      refreshRefundsAfterRpc();
      showRefundReceipt(normalizeRefundSummary(summary));
      toast(t('refunds.voidDone'));
    }).catch(function(err){
      if(btn) btn.disabled = false;
      if(isNetworkError(err)){ toast(t('refunds.noConnection')); return; }
      const code = rpcErrorCode(err);
      if(code === 'VOID_TOO_LATE' || code === 'VOID_HAS_REFUNDS'){
        toast(mapRefundError(err, 'void'));
        closeModal();
        openRefundSheet(order, 'create');
        return;
      }
      if(code === 'ORDER_NOT_REFUNDABLE' || code === 'ORDER_VOIDED'){
        toast(mapRefundError(err, 'void'));
        closeModal();
        refreshRefundsAfterRpc();
        return;
      }
      toast(mapRefundError(err, 'void'));
    });
  });
}

/* ================= pending approvals (Orders view) ================= */

function pendingRefunds(){
  return (DB.refunds || []).filter(function(r){ return r.status === 'pending' && r.kind === 'refund'; })
    .sort(function(a, b){ return a.createdAt - b.createdAt; });
}

/* One row per pending request — refund number, original invoice,
   requested-by name, estimated total (the stored refund_items line
   totals — a pending row itself stores 0 until execution), Approve /
   Reject. Approve is disabled for the requester: the server forbids
   self-approval, and the UI mirrors it. The panel renders only for
   Manager+ and only when requests exist. */
function renderPendingApprovalsHtml(){
  if(!can('refund_void')) return '';
  const list = pendingRefunds();
  if(!list.length) return '';
  return '<div class="panel" style="margin-bottom:14px"><div class="panel-head"><div><h2>' + esc(t('refunds.pendingApprovals')) + '</h2></div></div>' +
    list.map(function(r){
      const order = DB.orders.find(function(o){ return o.id === r.orderId; });
      const est = (DB.refundItems || []).filter(function(ri){ return ri.refundId === r.id; })
        .reduce(function(a, ri){ return a + (ri.lineTotal || 0); }, 0);
      const reqName = staffNameForUid(r.requestedBy);
      const isSelf = r.requestedBy && authUid() && r.requestedBy === authUid();
      return '<div class="list-row"><div class="grow"><strong>' + esc(r.refundNumber) + '</strong>' +
        '<small>' + esc(order ? order.orderNumber : '') + (reqName ? ' · ' + esc(reqName) : '') + '</small></div>' +
        '<div class="amt">' + money(est) + '</div>' +
        '<button class="btn primary" type="button" data-approve-refund="' + r.id + '"' + (isSelf ? ' disabled title="' + esc(t('refunds.selfApproval')) + '"' : '') + '>' + esc(t('refunds.approve')) + '</button>' +
        '<button class="btn" type="button" data-reject-refund="' + r.id + '">' + esc(t('refunds.reject')) + '</button></div>';
    }).join('') + '</div>';
}

function bindPendingApprovals(){
  document.querySelectorAll('[data-approve-refund]').forEach(function(b){
    b.addEventListener('click', function(){
      if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
      if(deny('refund_void')) return;
      if(b.disabled) return;
      b.disabled = true;
      /* No restock override here: the request's restock choice stands
         (approve_refund keeps it when p_restock is null). The manager
         chooses restock on the refund sheet when executing directly. */
      sbRpc('approve_refund', { p_shop_id: activeShopId, p_refund_id: b.dataset.approveRefund, p_restock: null }).then(function(summary){
        refreshRefundsAfterRpc();
        showRefundReceipt(normalizeRefundSummary(summary));
        toast(t('refunds.approveDone'));
      }).catch(function(err){
        b.disabled = false;
        if(isNetworkError(err)){ toast(t('refunds.noConnection')); return; }
        toast(mapRefundError(err));
        refreshRefundsAfterRpc();
      });
    });
  });
  document.querySelectorAll('[data-reject-refund]').forEach(function(b){
    b.addEventListener('click', function(){ openRejectSheet(b.dataset.rejectRefund); });
  });
}

function openRejectSheet(refundId){
  if(!navigator.onLine){ toast(t('refunds.needsInternet')); return; }
  if(deny('refund_void')) return;
  const ref = (DB.refunds || []).find(function(r){ return r.id === refundId; });
  openModal(
    '<header><h2>' + esc(t('refunds.reject')) + ' · ' + esc(ref ? ref.refundNumber : '') + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    fieldHtml(t('refunds.reason'), '<input type="text" id="rejectReason">') +
    '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
    '<button class="btn danger" type="button" id="rejectSubmit">' + esc(t('refunds.reject')) + '</button></div>'
  );
  document.getElementById('rejectSubmit').addEventListener('click', function(){
    const btn = document.getElementById('rejectSubmit');
    if(btn.disabled) return;
    const reason = (document.getElementById('rejectReason') || {}).value.trim();
    if(!reason){ toast(t('refunds.reasonRequired')); return; }
    btn.disabled = true;
    sbRpc('reject_refund', { p_shop_id: activeShopId, p_refund_id: refundId, p_reason: reason }).then(function(){
      closeModal();
      refreshRefundsAfterRpc();
      toast(t('refunds.rejectDone'));
    }).catch(function(err){
      if(btn) btn.disabled = false;
      if(isNetworkError(err)){ toast(t('refunds.noConnection')); return; }
      toast(mapRefundError(err));
      refreshRefundsAfterRpc();
    });
  });
}

/* ================= refunds history (Orders | Refunds toggle) ================= */

let ordersTab = 'orders';
let ordersTabsBound = false;

function bindOrdersTabs(){
  if(ordersTabsBound) return;
  ordersTabsBound = true;
  document.querySelectorAll('[data-ordertab]').forEach(function(b){
    b.addEventListener('click', function(){
      ordersTab = b.dataset.ordertab;
      document.querySelectorAll('[data-ordertab]').forEach(function(x){ x.classList.toggle('active', x === b); });
      document.getElementById('ordersPanel').classList.toggle('hidden', ordersTab !== 'orders');
      document.getElementById('refundsPanel').classList.toggle('hidden', ordersTab !== 'refunds');
      if(ordersTab === 'refunds') renderRefundList();
    });
  });
  ['refundDateFilter', 'refundMethodFilter', 'refundStatusFilter'].forEach(function(id){
    const el = document.getElementById(id);
    if(el) el.addEventListener('change', renderRefundList);
  });
}

function renderRefundList(){
  const el = document.getElementById('refundList');
  if(!el) return;
  const dateF = (document.getElementById('refundDateFilter') || {}).value || '';
  const methodF = (document.getElementById('refundMethodFilter') || {}).value || 'all';
  const statusF = (document.getElementById('refundStatusFilter') || {}).value || 'all';
  const list = (DB.refunds || []).slice().sort(function(a, b){ return b.createdAt - a.createdAt; }).filter(function(r){
    if(dateF && fmtDay(r.createdAt) !== dateF) return false;
    if(methodF !== 'all' && (r.refundMethod || '') !== methodF) return false;
    if(statusF !== 'all' && r.status !== statusF) return false;
    return true;
  });
  el.innerHTML = list.length ? list.map(function(r){
    const order = DB.orders.find(function(o){ return o.id === r.orderId; });
    const reqName = staffNameForUid(r.requestedBy);
    /* A pending request stores 0 until execution — show its estimated
       total from the stored refund_items line totals. */
    const total = r.status === 'pending'
      ? (DB.refundItems || []).filter(function(ri){ return ri.refundId === r.id; }).reduce(function(a, ri){ return a + (ri.lineTotal || 0); }, 0)
      : r.total;
    return '<button type="button" class="list-row" data-refund="' + r.id + '" style="width:100%;background:transparent;border-left:0;border-right:0;border-top:0;text-align:left;cursor:pointer">' +
      '<div class="grow"><strong>' + esc(r.refundNumber) + '</strong><small>' + esc(order ? order.orderNumber : '') + ' · ' + fmtDate(r.createdAt) + ' · ' + esc(r.refundMethod ? tPay(r.refundMethod) : '—') + (reqName ? ' · ' + esc(reqName) : '') + '</small></div>' +
      '<span class="badge ' + refundBadge(r.status) + '">' + esc(tRefundStatus(r.status)) + '</span>' +
      '<div class="amt">' + money(total) + '</div></button>';
  }).join('') : '<div class="empty"><h3>' + esc(t('refunds.noRefunds')) + '</h3></div>';
  el.querySelectorAll('[data-refund]').forEach(function(b){
    b.addEventListener('click', function(){
      const ref = (DB.refunds || []).find(function(x){ return x.id === b.dataset.refund; });
      if(ref) showRefundReceipt(summaryFromLocal(ref));
    });
  });
}
