/* reports.js — split from pos-system.html 1.0.5 (mechanical split, no logic changes). Dashboard, orders history, expenses, Excel export. */
'use strict';

function xlsxCrc32(bytes){
  if(!xlsxCrc32.table){
    const tb = new Uint32Array(256);
    for(let n = 0; n < 256; n++){
      let c = n;
      for(let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      tb[n] = c >>> 0;
    }
    xlsxCrc32.table = tb;
  }
  let crc = 0xFFFFFFFF;
  for(let i = 0; i < bytes.length; i++) crc = xlsxCrc32.table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function xlsxZip(files){
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  files.forEach(function(f){
    const nameBytes = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = xlsxCrc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);   // UTF-8 filenames
    lh.setUint16(8, 0, true);        // method: STORED
    lh.setUint16(10, 0, true);
    lh.setUint16(12, 0x21, true);    // 1980-01-01
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nameBytes, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true);
    ch.setUint16(14, 0x21, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint16(30, 0, true);
    ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true);
    ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  });
  const cdSize = central.reduce(function(s, b){ return s + b.byteLength; }, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(4, 0, true);
  eocd.setUint16(6, 0, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  eocd.setUint16(20, 0, true);
  parts.push.apply(parts, central);
  parts.push(eocd.buffer);
  return new Blob(parts, {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
/* Excel serial date (epoch 1899-12-30, local time). */

function xlsxDateSerial(ts){
  const d = new Date(ts);
  const day = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 86400000);
  const frac = (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  return day + frac;
}

function xlsxCol(n){
  let s = '';
  n++;
  while(n > 0){ const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function xlsxCellXml(ref, cell, shared){
  if(cell.t === 's'){
    let idx = shared.map[cell.v];
    if(idx === undefined){ idx = shared.list.length; shared.map[cell.v] = idx; shared.list.push(cell.v); }
    shared.count = (shared.count || 0) + 1;
    return '<c r="' + ref + '" t="s"' + (cell.s ? ' s="' + cell.s + '"' : '') + '><v>' + idx + '</v></c>';
  }
  return '<c r="' + ref + '"' + (cell.s ? ' s="' + cell.s + '"' : '') + '><v>' + cell.v + '</v></c>';
}

function xlsxSheetXml(cols, rows, shared){
  let xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' + xlsxCol(cols.length - 1) + rows.length + '"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>' +
    cols.map(function(c, i){ return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + c.w + '" customWidth="1"/>'; }).join('') +
    '</cols><sheetData>';
  rows.forEach(function(row, ri){
    xml += '<row r="' + (ri + 1) + '">';
    row.forEach(function(cell, ci){
      if(cell == null) return;
      xml += xlsxCellXml(xlsxCol(ci) + (ri + 1), cell, shared);
    });
    xml += '</row>';
  });
  return xml + '</sheetData></worksheet>';
}

const XLSX_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
'<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts>' +
'<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
'<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
'<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
'<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
'<cellXfs count="8">' +
'<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="2" fontId="1" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
'<xf numFmtId="1" fontId="1" fillId="0" borderId="0" xfId="0"/>' +
'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
/* ================= Stage 5c — Excel / CSV / Print (generalised) ================= */
/* The hand-rolled writer (xlsxCrc32 / xlsxZip / xlsxSheetXml, above) is
   unchanged — only the SHEET BUILDER is generalised (design §4.1): the
   old buildSalesXlsx hardcoded three sheets for one month. It is replaced
   by xlsxWorkbook() (any list of sections) + buildReportXlsx(); the
   monthly Sales + Summary + Expenses file is now built from the server
   report rows (Summary) + the local mirror (Sales detail, Expenses), so
   there is never a second, diverging local-only export. No new library. */

function xS(v, st){ return {t:'s', v:String(v == null ? '' : v), s:st || 0}; }
function xN(v, st){ return {t:'n', v:round2(v || 0), s:st || 0}; }
function xD(ts, st){ return {t:'n', v:xlsxDateSerial(ts), s:st}; }

/* sections: [{name, cols:[{w}], rows:[[cell|null]]}]. Returns a Blob. */
function xlsxWorkbook(sections){
  const shared = {list:[], map:{}, count:0};
  const files = [
    {name:'[Content_Types].xml', data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sections.map(function(s, i){ return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'},
    {name:'_rels/.rels', data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
    {name:'xl/workbook.xml', data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sections.map(function(s, i){ return '<sheet name="' + esc(s.name).replace(/["&<>]/g, '') + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>'},
    {name:'xl/_rels/workbook.xml.rels', data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sections.map(function(s, i){ return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sections.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId' + (sections.length + 2) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'},
    {name:'xl/styles.xml', data:XLSX_STYLES}
  ];
  sections.forEach(function(sec, i){
    files.push({name:'xl/worksheets/sheet' + (i + 1) + '.xml', data:xlsxSheetXml(sec.cols, sec.rows, shared)});
  });
  const sst = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + shared.count + '" uniqueCount="' + shared.list.length + '">' +
    shared.list.map(function(s){ return '<si><t xml:space="preserve">' + esc(s) + '</t></si>'; }).join('') + '</sst>';
  files.push({name:'xl/sharedStrings.xml', data:sst});
  return xlsxZip(files);
}

/* One sheet per report section; multi-section reports (P&L, monthly) get
   one sheet per section. Sections carry plain {label, value} rows or full
   cell rows — buildReportXlsx takes ready cell rows. */
function buildReportXlsx(sections){ return xlsxWorkbook(sections); }

/* Monthly Sales workbook (REP-17): Sales + Summary + Expenses.
   - Sales detail: the local mirror, Completed orders only, the selected
     month in the DEVICE timezone (a Partially/fully Refunded order is not
     a sale in this file — its refund lives in the Refund report).
   - Summary: the report_sales_monthly row for the month (server numbers:
     Net Sales, Tax, Collected, Refunds, COGS, Gross Profit, Expenses, Net
     Profit) + Gross Sales from the P&L lines when available.
   - Expenses: the local mirror, the selected month in the device tz. */
function buildMonthlySalesXlsx(monthVal, monthRow, plLines){
  const parts = (monthVal || '').split('-');
  const y = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
  if(!y || !m || m < 1 || m > 12) return null;
  const inMonth = function(ts){ return tzDateStr(ts).slice(0, 7) === monthVal; };
  const orders = DB.orders.filter(function(o){ return o.status === 'Completed' && inMonth(o.createdAt); })
    .sort(function(a, b){ return a.createdAt - b.createdAt || (a.orderNumber < b.orderNumber ? -1 : 1); });
  const monthExpenses = DB.expenses.filter(function(e){ return inMonth(e.date); }).sort(function(a, b){ return a.date - b.date; });
  const salesRows = [[xS(t('orders.xDate'), 1), xS(t('orders.xOrderNo'), 1), xS(t('orders.xProduct'), 1), xS(t('orders.xSku'), 1), xS(t('orders.xQty'), 1), xS(t('orders.xUnitPrice'), 1), xS(t('orders.xDiscount'), 1), xS(t('orders.xLineTotal'), 1), xS(t('orders.xPayment'), 1), xS(t('orders.xCashier'), 1), xS(t('orders.xCustomer'), 1)]];
  let totalQty = 0, totalLine = 0;
  orders.forEach(function(o){
    const cust = custById(o.customerId);
    (o.items || []).forEach(function(it){
      salesRows.push([xD(o.createdAt, 3), xS(o.orderNumber), xS(it.productName), xS(it.sku || ''), xN(it.quantity, 6), xN(it.unitPrice, 4), xN(it.discount || 0, 4), xN(it.lineTotal, 4), xS(tPay(o.paymentMethod)), xS(o.cashier || ''), xS(cust ? cust.name : t('common.walkIn'))]);
      totalQty += it.quantity || 0;
      totalLine = round2(totalLine + (it.lineTotal || 0));
    });
  });
  salesRows.push([xS(t('orders.xTotal'), 1), null, null, null, xN(totalQty, 7), null, null, xN(totalLine, 5), null, null, null]);
  /* Summary — server numbers first (REP-01–04 chain), then the local
     by-day / by-payment breakdown for the same Completed orders. */
  const mr = monthRow || {};
  const plVal = function(no){
    if(!plLines) return null;
    const r = plLines.find(function(x){ return x.line_no === no; });
    return r ? Number(r.amount) || 0 : null;
  };
  const sumRows = [];
  const gross = plVal(1);
  if(gross != null) sumRows.push([xS(t('orders.xSalesTotal'), 1), null, xN(gross, 5)]);
  sumRows.push([xS(t('reports.refundsTotal'), 1), null, xN(mr.refunds_total, 5)]);
  sumRows.push([xS(t('reports.netSales'), 1), null, xN(mr.net_sales, 5)]);
  sumRows.push([xS(t('reports.tax'), 1), null, xN(mr.tax_net, 5)]);
  sumRows.push([xS(t('reports.collected'), 1), null, xN(mr.total_collected, 5)]);
  sumRows.push([xS(t('reports.cogs'), 1), null, xN(mr.cogs_net, 5)]);
  sumRows.push([xS(t('reports.grossProfit'), 1), null, xN(mr.gross_profit, 5)]);
  sumRows.push([xS(t('reports.expenses'), 1), null, xN(mr.expenses_total, 5)]);
  sumRows.push([xS(t('reports.netProfit'), 1), null, xN(mr.net_profit, 5)]);
  sumRows.push([null, null, null]);
  const byDay = {}, byPay = {};
  /* Grand-total basis (post-test fix, Flag 1): the daily rows below sum
     o.total (order totals INCL. tax), so the grand-total row must sum the
     SAME basis — totalOrders, not totalLine (line totals, ex-tax). The
     Sales sheet total keeps totalLine: its detail rows ARE line totals,
     so that sheet already reconciles. Headline server lines above are
     untouched. */
  let totalOrders = 0;
  orders.forEach(function(o){
    const key = tzDateStr(o.createdAt);
    byDay[key] = byDay[key] || {count:0, total:0};
    byDay[key].count++; byDay[key].total = round2(byDay[key].total + (o.total || 0));
    totalOrders = round2(totalOrders + (o.total || 0));
    byPay[o.paymentMethod] = byPay[o.paymentMethod] || {count:0, total:0};
    byPay[o.paymentMethod].count++; byPay[o.paymentMethod].total = round2(byPay[o.paymentMethod].total + (o.total || 0));
  });
  sumRows.push([xS(t('orders.xDate'), 1), xS(t('orders.xOrders'), 1), xS(t('orders.xTotal'), 1)]);
  Object.keys(byDay).sort().forEach(function(k){
    sumRows.push([xD(new Date(k + 'T00:00:00').getTime(), 2), xN(byDay[k].count, 6), xN(byDay[k].total, 4)]);
  });
  sumRows.push([null, null, null]);
  sumRows.push([xS(t('orders.xByPayment'), 1), xS(t('orders.xOrders'), 1), xS(t('orders.xTotal'), 1)]);
  PAY_METHODS.forEach(function(pm){
    if(!byPay[pm]) return;
    sumRows.push([xS(tPay(pm)), xN(byPay[pm].count, 6), xN(byPay[pm].total, 4)]);
  });
  sumRows.push([null, null, null]);
  sumRows.push([xS(t('orders.xGrandTotal'), 1), xN(orders.length, 7), xN(totalOrders, 5)]);
  const expTotal = round2(monthExpenses.reduce(function(s, e){ return s + (e.amount || 0); }, 0));
  const expRows = [[xS(t('orders.xDate'), 1), xS(t('orders.xName'), 1), xS(t('orders.xCategory'), 1), xS(t('orders.xAmount'), 1), xS(t('orders.xPayment'), 1), xS(t('orders.xNote'), 1)]];
  monthExpenses.forEach(function(e){
    expRows.push([xD(e.date, 3), xS(e.name), xS(tExpCat(e.category)), xN(e.amount, 4), xS(tPay(e.paymentMethod)), xS(e.note || '')]);
  });
  expRows.push([xS(t('orders.xTotal'), 1), null, null, xN(expTotal, 5), null, null]);
  return xlsxWorkbook([
    {name:'Sales', cols:[{w:19},{w:13},{w:28},{w:13},{w:7},{w:12},{w:11},{w:13},{w:14},{w:12},{w:16}], rows:salesRows},
    {name:'Summary', cols:[{w:22},{w:10},{w:16}], rows:sumRows},
    {name:'Expenses', cols:[{w:19},{w:26},{w:16},{w:13},{w:14},{w:26}], rows:expRows}
  ]);
}

function curMonthStr(){
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

/* The Orders view keeps its month picker + Excel button, but the button
   now OPENS the Monthly Sales Report with that month (design §4.1) — the
   same file, the same three sheets, now computed from the server report
   instead of the local blob. Exporting happens from the report. */
function exportMonthExcel(){
  if(deny('reports')) return false;
  openMonthlySalesReport();
  return true;
}

/* ================= CSV (new, small — no library) ================= */
/* UTF-8 BOM + RFC-4180 quoting. One file per report, same rows as the
   on-screen table (plus the totals row when the table has one). */
function csvEscape(v){
  const s = String(v == null ? '' : v);
  return (/[",\n\r]/.test(s)) ? ('"' + s.replace(/"/g, '""') + '"') : s;
}
function downloadCsv(filename, labels, rows){
  const lines = [labels.map(csvEscape).join(',')];
  (rows || []).forEach(function(r){ lines.push(r.map(csvEscape).join(',')); });
  downloadBlob(filename, new Blob(['\uFEFF' + lines.join('\r\n')], {type:'text/csv;charset=utf-8'}));
}

/* ================= Print (reuses the receipt print pattern) ================= */
/* Fills #printArea with the report (title, shop, period, filter summary,
   table, totals, staleness line), black on white, then window.print().
   The app chrome is hidden by the existing @media print rules. */
function printReportHtml(title, periodText, filterText, tableHtml, staleText){
  const shop = (DB && DB.settings && DB.settings.storeName) || '';
  return '<div class="print-report"><h2 style="margin:0 0 4px">' + esc(title) + '</h2>' +
    '<p style="margin:0 0 2px">' + esc(shop) + '</p>' +
    '<p style="margin:0 0 2px">' + esc(periodText) + '</p>' +
    (filterText ? '<p style="margin:0 0 2px">' + esc(filterText) + '</p>' : '') +
    '<p style="margin:0 0 12px">' + esc(staleText || '') + '</p>' +
    tableHtml + '</div>';
}
function printCurrentReportHtml(html){
  const area = document.getElementById('printArea');
  if(!area) return false;
  area.innerHTML = html;
  window.print();
  return true;
}

/* ================= Stage 5c — Dashboard (one report_dashboard() call) ================= */
/* The old dashboard computed everything from the local DB blob with the
   old formula (monthSales − current costPrice × qty − expenses, Completed
   only). It now renders ONE report_dashboard() call: Net Sales ex tax,
   snapshot COGS, Partially/fully Refunded orders counted, Top Products
   ranked by net revenue. Offline (or server unreachable) it falls back to
   the old local computation with a visible offline banner and NO profit
   widgets — a wrong profit is never shown rather than none. Cashiers
   never open this view (VIEW_PERMS dashboard = 'reports'), but the
   server still returns NULL profit/stock-value for them, and the render
   hides those widgets whenever a value is NULL. */

let dashBranch = null; /* null = all branches */
let dashBranchBound = false;

function dashNum(v){ return Number(v || 0); }
function dashJson(v){
  if(!v) return [];
  if(Array.isArray(v)) return v;
  try{ const p = JSON.parse(v); return Array.isArray(p) ? p : []; }catch(e){ return []; }
}
function dashTime(ts){
  const d = new Date(ts || Date.now());
  return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
}
function setDashStale(text, amber){
  const el = document.getElementById('dashStale');
  if(el){ el.textContent = text; el.classList.toggle('stale-amber', !!amber); }
}
function setDashPendingLine(){
  pendingSalesCount().then(function(n){
    if(n <= 0) return;
    const el = document.getElementById('dashStale');
    if(el) el.textContent += ' · ' + t('reports.pendingSales', {count: n});
  });
}
/* Pending offline sales are never counted in any total — how many
   complete_sale entries this device still holds (pending + blocked). */
function pendingSalesCount(){
  if(!USE_IDB || typeof idb === 'undefined') return Promise.resolve(0);
  return idb.table('outbox').where('status').anyOf(['pending', 'blocked']).toArray().then(function(es){
    return es.filter(function(e){ return e.op === 'rpc' && e.rpc === 'complete_sale'; }).length;
  }).catch(function(){ return 0; });
}

function buildDashBranchFilter(){
  const sel = document.getElementById('dashBranch');
  if(!sel) return;
  const multi = (typeof shopBranchesCache !== 'undefined' && shopBranchesCache.length > 1);
  sel.parentElement.classList.toggle('hidden', !multi);
  if(!multi) return;
  const cur = sel.value || '';
  sel.innerHTML = '<option value="">' + esc(t('reports.allBranches')) + '</option>' +
    shopBranchesCache.map(function(b){ return '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>'; }).join('');
  sel.value = cur;
  if(!dashBranchBound){
    dashBranchBound = true;
    sel.addEventListener('change', function(){ dashBranch = sel.value || null; renderDashboard(); });
  }
}

function renderDashboard(){
  buildDashBranchFilter();
  const showOffline = function(){
    setDashStale(t('dashboard.offlineBanner') + (lastSyncAt ? ' · ' + t('reports.asOf', {time: dashTime(lastSyncAt)}) : ''), true);
    setDashPendingLine();
  };
  return reportRpc('report_dashboard', {p_shop_id: activeShopId, p_branch_id: dashBranch || null, p_tz: deviceTz()}).then(function(res){
    const dash = reportRow(res);
    if(!dash){ showOffline(); renderDashboardLocal(); return; }
    renderDashboardFromReport(dash);
    setDashStale(t('dashboard.synced', {time: dashTime(dash.as_of)}), false);
    setDashPendingLine();
    const warn = document.getElementById('dashEstWarn');
    if(warn){
      const n = dashNum(dash.estimated_cost_lines);
      warn.classList.toggle('hidden', !(n > 0));
      if(n > 0) warn.textContent = t('reports.estimatedCost', {count: n});
    }
    updateSyncBanner();
  }).catch(function(e){
    if(e.code === 'FORBIDDEN'){
      setDashStale(t('reports.forbidden'), true);
      const el = document.getElementById('topProducts');
      if(el) el.innerHTML = '<div class="empty"><p>' + esc(t('reports.forbidden')) + '</p></div>';
      return;
    }
    if(e.code === 'AUTH') return; /* the login redirect already fired */
    /* OFFLINE / ERROR: the local mirror, labelled as this device's data,
       and no profit widgets (local COGS is known-wrong). */
    showOffline();
    renderDashboardLocal();
    updateSyncBanner();
  });
}

function setMetric(id, value){ const el = document.getElementById(id); if(el) el.textContent = value; }
function showMetricCard(id, show){ const el = document.getElementById(id); if(el) el.classList.toggle('hidden', !show); }

function renderDashboardFromReport(d){
  setMetric('mToday', money(dashNum(d.today_net_sales)));
  setMetric('mTodayOrders', t('dashboard.ordersToday', {count: dashNum(d.today_orders)}));
  const todaySub = document.getElementById('mTodaySub');
  if(todaySub) todaySub.textContent = t('reports.collected') + ' ' + money(dashNum(d.today_collected)) + ' · ' + t('reports.tax') + ' ' + money(dashNum(d.today_tax));
  setMetric('mWeek', money(dashNum(d.week_net_sales)));
  setMetric('mWeekOrders', t('dashboard.ordersToday', {count: dashNum(d.week_orders)}));
  const weekSub = document.getElementById('mWeekSub');
  if(weekSub) weekSub.textContent = t('reports.collected') + ' ' + money(dashNum(d.week_collected)) + ' · ' + t('reports.tax') + ' ' + money(dashNum(d.week_tax));
  setMetric('mMonth', money(dashNum(d.month_net_sales)));
  setMetric('mMonthOrders', t('dashboard.ordersMonth', {count: dashNum(d.month_orders_completed) + dashNum(d.month_orders_partial) + dashNum(d.month_orders_refunded)}));
  setMetric('mMonthRefunds', money(dashNum(d.month_refunds_total)));
  setMetric('mYear', money(dashNum(d.year_net_sales)));
  setMetric('mYearOrders', t('dashboard.ordersToday', {count: dashNum(d.year_orders)}));
  const yearSub = document.getElementById('mYearSub');
  if(yearSub) yearSub.textContent = t('reports.collected') + ' ' + money(dashNum(d.year_collected)) + ' · ' + t('reports.tax') + ' ' + money(dashNum(d.year_tax));
  setMetric('mOrders', String(dashNum(d.month_orders_completed) + dashNum(d.month_orders_partial) + dashNum(d.month_orders_refunded)));
  setMetric('mOrdersSub', dashNum(d.month_orders_completed) + ' ' + t('orders.completed') + ' · ' + dashNum(d.month_orders_partial) + ' ' + t('orders.partiallyRefunded') + ' · ' + dashNum(d.month_orders_refunded) + ' ' + t('orders.refunded'));
  setMetric('mExp', money(dashNum(d.month_expenses)));
  setMetric('mExpCount', t('dashboard.expenseCount', {count: dashNum(d.month_expense_count)}));
  /* Profit widgets hide when the server returns NULL (cashier) — and the
     margin line hides when there is no net sales to divide by. */
  const hasProfit = (d.month_gross_profit != null);
  showMetricCard('metricGross', hasProfit);
  showMetricCard('metricNet', hasProfit);
  if(hasProfit){
    setMetric('mGross', money(dashNum(d.month_gross_profit)));
    setMetric('mGrossSub', d.month_gross_margin != null ? t('dashboard.margin', {pct: dashNum(d.month_gross_margin)}) : '');
    setMetric('mNet', money(dashNum(d.month_net_profit)));
    setMetric('mNetSub', t('reports.refundsTotal') + ' ' + money(dashNum(d.month_refunds_total)));
  }
  /* Top products (net revenue order, margin hidden when NULL) + Top
     categories, both straight from the report. */
  const tops = dashJson(d.top_products);
  document.getElementById('topProducts').innerHTML = tops.length ? tops.map(function(x){
    return '<div><div><strong>' + esc(x.name || '') + '</strong><small>' + esc(x.sku || '') + '</small></div><strong>' + t('dashboard.unitsSold', {count: dashNum(x.net_qty)}) + ' · ' + money(dashNum(x.net_revenue)) + (x.margin != null ? '<br><small>' + t('reports.margin') + ' ' + money(dashNum(x.margin)) + '</small>' : '') + '</strong></div>';
  }).join('') : '<div class="empty"><p>' + esc(t('dashboard.noSales')) + '</p></div>';
  const cats = dashJson(d.top_categories);
  const catEl = document.getElementById('topCategories');
  if(catEl) catEl.innerHTML = cats.length ? cats.map(function(x){
    return '<div><div><strong>' + esc(x.category || '') + '</strong></div><strong>' + money(dashNum(x.net_revenue)) + (x.margin != null ? '<br><small>' + t('reports.margin') + ' ' + money(dashNum(x.margin)) + '</small>' : '') + '</strong></div>';
  }).join('') : '<div class="empty"><p>' + esc(t('dashboard.noSales')) + '</p></div>';
  /* Low stock list from the report (top 6, lowest first) + stock value. */
  const low = dashJson(d.low_stock);
  setMetric('lowStockNote', t('dashboard.lowCount', {count: dashNum(d.low_stock_count)}) + ' · ' + dashNum(d.out_of_stock_count) + ' ' + t('inventory.out'));
  document.getElementById('lowStockList').innerHTML = low.length ? low.map(function(p){
    const st = dashNum(p.stock);
    return '<div><div><strong>' + esc(p.name || '') + '</strong><small>' + esc(p.sku || '') + '</small></div><span class="badge ' + (st === 0 ? 'bad' : 'warn') + '">' + t('dashboard.left', {count: st}) + '</span></div>';
  }).join('') : '<div class="empty"><h3>' + esc(t('dashboard.stockOk')) + '</h3><p>' + esc(t('dashboard.stockOkDetail')) + '</p></div>';
  const sv = document.getElementById('lowStockValue');
  if(sv) sv.textContent = (d.stock_value != null) ? (t('dashboard.stockValue') + ': ' + money(dashNum(d.stock_value)) + ' (' + dashNum(d.stock_units) + ')') : '';
  renderRecentSales();
  updatePosSubtitle();
}

/* Recent sales are not part of report_dashboard — the latest sales on
   this device's mirror (non-voided, newest first). */
function renderRecentSales(){
  const el = document.getElementById('recentSales');
  if(!el) return;
  const recent = DB.orders.filter(function(o){ return o.status === 'Completed' || o.status === 'PartiallyRefunded' || o.status === 'Refunded'; })
    .sort(function(a, b){ return b.createdAt - a.createdAt; }).slice(0, 5);
  el.innerHTML = recent.length ? recent.map(function(o){
    const cust = custById(o.customerId);
    return '<div><div><strong>' + esc(o.orderNumber || '') + '</strong><small>' + fmtDate(o.createdAt) + ' · ' + esc(cust ? cust.name : t('common.walkIn')) + '</small></div><strong>' + money(netOrderTotal(o)) + '</strong></div>';
  }).join('') : '<div class="empty"><p>' + esc(t('dashboard.noSales')) + '</p></div>';
}

/* Offline fallback: the pre-5c local computation (today / month net,
   refunds, expenses, top products by net revenue, local low-stock scan).
   Profit widgets stay hidden — local COGS uses today's costPrice, which
   the audit proved wrong, so no profit number is shown at all. */
function renderDashboardLocal(){
  const done = DB.orders.filter(function(o){ return o.status === 'Completed' || o.status === 'PartiallyRefunded'; });
  const today = done.filter(function(o){ return tzDateStr(o.createdAt) === tzToday(); });
  const month = done.filter(function(o){ return tzDateStr(o.createdAt).slice(0, 7) === tzToday().slice(0, 7); });
  const expMonth = DB.expenses.filter(function(e){ return tzDateStr(e.date).slice(0, 7) === tzToday().slice(0, 7); });
  const expTotal = expMonth.reduce(function(s, e){ return s + e.amount; }, 0);
  const monthRefunds = round2(refundsInPeriod(new Date(tzMonthStart() + 'T00:00:00').getTime(), Date.now()).reduce(function(s, r){ return s + (r.total || 0); }, 0));
  setMetric('mToday', money(today.reduce(function(s, o){ return s + netOrderTotal(o); }, 0)));
  setMetric('mTodayOrders', t('dashboard.ordersToday', {count: today.length}));
  const ts = document.getElementById('mTodaySub'); if(ts) ts.textContent = '';
  setMetric('mWeek', '—');
  setMetric('mWeekOrders', '—');
  const ws = document.getElementById('mWeekSub'); if(ws) ws.textContent = '';
  setMetric('mMonth', money(month.reduce(function(s, o){ return s + netOrderTotal(o); }, 0)));
  setMetric('mMonthOrders', t('dashboard.ordersMonth', {count: month.length}));
  setMetric('mMonthRefunds', money(monthRefunds));
  setMetric('mYear', '—');
  setMetric('mYearOrders', '—');
  const ys = document.getElementById('mYearSub'); if(ys) ys.textContent = '';
  setMetric('mOrders', String(month.length));
  setMetric('mOrdersSub', '');
  setMetric('mExp', money(expTotal));
  setMetric('mExpCount', t('dashboard.expenseCount', {count: expMonth.length}));
  showMetricCard('metricGross', false);
  showMetricCard('metricNet', false);
  const warn = document.getElementById('dashEstWarn');
  if(warn) warn.classList.add('hidden');
  /* Top products by NET REVENUE (not quantity — the 5c ranking), local. */
  const rev = {};
  month.forEach(function(o){
    const kept = (o.total > 0) ? netOrderTotal(o) / o.total : 0;
    (o.items || []).forEach(function(it){
      const k = it.productId;
      rev[k] = rev[k] || {p: prodById(k), q: 0, r: 0};
      rev[k].q += it.quantity; rev[k].r = round2(rev[k].r + kept * (it.lineTotal || 0));
    });
  });
  const top = Object.keys(rev).map(function(k){ return rev[k]; }).filter(function(x){ return x.p; })
    .sort(function(a, b){ return b.r - a.r; }).slice(0, 5);
  document.getElementById('topProducts').innerHTML = top.length ? top.map(function(x){
    return '<div><div><strong>' + esc(x.p.name) + '</strong><small>' + esc(x.p.sku) + '</small></div><strong>' + t('dashboard.unitsSold', {count: x.q}) + ' · ' + money(x.r) + '</strong></div>';
  }).join('') : '<div class="empty"><p>' + esc(t('dashboard.noSales')) + '</p></div>';
  const catEl = document.getElementById('topCategories');
  if(catEl) catEl.innerHTML = '<div class="empty"><p>' + esc(t('dashboard.noSales')) + '</p></div>';
  const low = DB.products.filter(function(p){ return p.active && availableStock(p) <= effMinStock(p); }).sort(function(a, b){ return availableStock(a) - availableStock(b); });
  setMetric('lowStockNote', t('dashboard.lowCount', {count: low.length}));
  document.getElementById('lowStockList').innerHTML = low.length ? low.slice(0, 6).map(function(p){
    const avail = availableStock(p);
    return '<div><div><strong>' + esc(p.name) + '</strong><small>' + esc(p.sku) + '</small></div><span class="badge ' + (avail === 0 ? 'bad' : 'warn') + '">' + t('dashboard.left', {count: avail}) + '</span></div>';
  }).join('') : '<div class="empty"><h3>' + esc(t('dashboard.stockOk')) + '</h3><p>' + esc(t('dashboard.stockOkDetail')) + '</p></div>';
  const sv = document.getElementById('lowStockValue');
  if(sv) sv.textContent = '';
  renderRecentSales();
  updatePosSubtitle();
}

/* ================= POS ================= */

function renderOrders(){
  /* The Excel export is a report: hidden for cashiers (the handler is
     guarded too — hiding alone is never the check). */
  const expBtn = document.getElementById('exportExcelBtn');
  if(expBtn) expBtn.style.display = can('reports') ? '' : 'none';
  const expMonth = document.getElementById('exportMonth');
  if(expMonth) expMonth.style.display = can('reports') ? '' : 'none';
  bindOrdersTabs();
  document.getElementById('pendingApprovals').innerHTML = renderPendingApprovalsHtml();
  bindPendingApprovals();
  if(ordersTab === 'refunds') renderRefundList();
  const q = (document.getElementById('orderSearch').value || '').trim().toLowerCase();
  const f = document.getElementById('orderStatusFilter').value;
  const list = DB.orders.filter(function(o){
    const cust = custById(o.customerId);
    if(f !== 'all' && o.status !== f) return false;
    if(q && (o.orderNumber + ' ' + (cust ? cust.name : '') + ' ' + o.paymentMethod).toLowerCase().indexOf(q) < 0) return false;
    return true;
  });
  document.getElementById('ordersDetail').textContent = t('orders.detail', {count: DB.orders.length});
  document.getElementById('orderList').innerHTML = list.length ? list.map(function(o){
    const cust = custById(o.customerId);
    const badge = o.status === 'Completed' ? 'good' : o.status === 'PartiallyRefunded' ? 'warn' : o.status === 'Refunded' ? 'warn' : o.status === 'Pending' ? 'warn' : 'bad';
    return '<button type="button" class="list-row" data-order="' + o.id + '" style="width:100%;background:transparent;border-left:0;border-right:0;border-top:0;text-align:left;cursor:pointer">' +
      '<div class="grow"><strong>' + (o.orderNumber ? esc(o.orderNumber) : esc(t('sync.pendingSale'))) + '</strong><small>' + fmtDate(o.createdAt) + ' · ' + esc(cust ? cust.name : t('common.walkIn')) + ' · ' + esc(tPay(o.paymentMethod)) + '</small></div>' +
      '<span class="badge ' + badge + '">' + esc(tStatus(o.status)) + '</span>' +
      '<div class="amt">' + money(netOrderTotal(o)) + (o.status === 'PartiallyRefunded' ? '<br><small><s>' + money(o.total) + '</s></small>' : '') + '</div></button>';
  }).join('') : '<div class="empty"><h3>' + esc(t('orders.noOrders')) + '</h3><button class="btn primary" type="button" id="emptyNewSale">' + esc(t('orders.emptyAction')) + '</button></div>';
  const ens = document.getElementById('emptyNewSale');
  if(ens) ens.addEventListener('click', function(){ goView('pos'); });
  document.querySelectorAll('[data-order]').forEach(function(b){
    b.addEventListener('click', function(){ showReceipt(b.dataset.order, false); });
  });
}

/* ================= customers ================= */

function renderExpenses(){
  const month = DB.expenses.filter(function(e){ return isThisMonth(e.date); });
  const total = month.reduce(function(s,e){ return s + e.amount; }, 0);
  document.getElementById('expensesDetail').textContent = t('expenses.detail', {amount: money(total)});
  const list = DB.expenses.slice().sort(function(a,b){ return b.date - a.date; });
  const expEl = document.getElementById('expenseList');
  if(!list.length){
    expEl.innerHTML = '<div class="empty"><h3>' + esc(t('expenses.empty')) + '</h3><p>' + esc(t('expenses.emptyDetail')) + '</p><button class="btn primary" type="button" id="emptyAddExpense">' + esc(t('expenses.addFirst')) + '</button></div>';
    const eb = document.getElementById('emptyAddExpense');
    if(eb) eb.addEventListener('click', function(){ openExpenseForm(); });
  } else {
  expEl.innerHTML = list.map(function(e){
    return '<div class="list-row"><div class="avatar" style="border-radius:8px;background:#fdf0d3;color:var(--warn)">💸</div>' +
      '<div class="grow"><strong>' + esc(e.name) + '</strong><small>' + esc(tExpCat(e.category)) + ' · ' + fmtDay(e.date) + (e.note ? ' · ' + esc(e.note) : '') + '</small></div>' +
      '<div class="amt">' + money(e.amount) + '</div>' +
      (can('expenses_manage') ? '<button class="btn icon-btn" type="button" data-del-expense="' + e.id + '" aria-label="Delete">✕</button>' : '') + '</div>';
  }).join('');
  }
  document.querySelectorAll('[data-del-expense]').forEach(function(b){
    b.addEventListener('click', function(){
      if(deny('expenses_manage')) return;
      const deletedExp = DB.expenses.find(function(x){ return x.id === b.dataset.delExpense; });
      openConfirmSheet({ title: t('confirm.deleteExpense'),
        body: t('confirm.deleteExpenseBody', {name: deletedExp ? deletedExp.name : '', amount: deletedExp ? money(deletedExp.amount) : ''}),
        onConfirm: function(){
          /* Stage 5d: capture the row BEFORE it is filtered out. */
          const deletedSnap = deletedExp ? Object.assign({}, deletedExp) : null;
          DB.expenses = DB.expenses.filter(function(x){ return x.id !== b.dataset.delExpense; });
          save([{ op: 'delete', table: 'expenses', rowId: b.dataset.delExpense }]);
          logAudit('expense.deleted', 'expenses', b.dataset.delExpense, deletedSnap, null, null);
          renderExpenses(); toast(t('expenses.deleted'));
        }
      });
    });
  });
}

function openExpenseForm(){
  const catOpts = EXP_CATS.map(function(c){ return '<option value="' + esc(c) + '">' + esc(tExpCat(c)) + '</option>'; }).join('');
  const payOpts = PAY_METHODS.map(function(m){ return '<option value="' + esc(m) + '">' + esc(tPay(m)) + '</option>'; }).join('');
  const today = fmtDay(Date.now());
  openModal(
    '<header><h2>' + esc(t('expenses.add')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    fieldHtml(t('expenses.name'), '<input type="text" id="efName">') +
    '<div class="form-grid">' +
    fieldHtml(t('common.category'), '<select id="efCat">' + catOpts + '</select>') +
    fieldHtml(t('common.amount'), '<input type="number" id="efAmount" min="0" step="any">') +
    fieldHtml(t('common.date'), '<input type="date" id="efDate" value="' + today + '">') +
    fieldHtml(t('checkout.paymentMethod'), '<select id="efPay">' + payOpts + '</select>') +
    '</div>' +
    fieldHtml(t('common.note'), '<input type="text" id="efNote">') +
    '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
    '<button class="btn primary" type="button" id="efSave">' + esc(t('expenses.save')) + '</button></div>'
  );
  document.getElementById('efSave').addEventListener('click', function(){
    const saveBtn = document.getElementById('efSave');
    busyBtn(saveBtn, true, '…');
    clearFieldError('efName'); clearFieldError('efAmount');
    const name = document.getElementById('efName').value.trim();
    const amount = parseFloat(document.getElementById('efAmount').value);
    let firstBad = null;
    if(!name){ markFieldRequired('efName', t('expenses.name')); firstBad = firstBad || document.getElementById('efName'); }
    if(!(amount > 0)){ markFieldRequired('efAmount', t('common.amount')); firstBad = firstBad || document.getElementById('efAmount'); }
    if(firstBad){ busyBtn(saveBtn, false); firstBad.focus(); return; }
    const dv = document.getElementById('efDate').value;
    const newExp = {
      id: uid('e'), name: name, category: document.getElementById('efCat').value,
      amount: round2(amount), paymentMethod: document.getElementById('efPay').value,
      note: document.getElementById('efNote').value.trim(),
      date: dv ? new Date(dv + 'T12:00:00').getTime() : Date.now()
    };
    DB.expenses.push(newExp);
    save([{ op: 'upsert', table: 'expenses', row: newExp, payload: toExpenseRow(newExp) }]);
    /* Stage 5d: expense.created with the full new row. */
    logAudit('expense.created', 'expenses', newExp.id, null, Object.assign({}, newExp), null);
    closeModal(); renderExpenses(); flashSavedRow('expenseList', 'data-del-expense', newExp.id);
  });
}

/* ================= Stage 5c — Reports view ================= */
/* Six tabs (REP-20): Dashboard / Sales / Products / Stock / Customers /
   Audit Log. The Audit Log tab is a STAGE 5d REAL VIEWER (renderAuditTab
   below) — direct PostgREST SELECT on audit_logs, keyset-paginated,
   online-only; hidden from cashiers (AUD-11). The Customers tab is an
   empty state: the customer report is explicitly NOT in this step
   (app-changes §9). The 12 reports live under the first four tabs.
   Role gating (design §7 role table + STEP 3 matrix, confirmed by the
   coordinator 2026-11-30 finding C): Owner / Admin / Manager see the FULL
   report list. Only CASHIERS are forbidden from Profit & Loss, Inventory
   Valuation and Branch Comparison (managerPlus in the registry below) and
   get cost-hidden, own-sales-only rows; the UI hides those three for
   cashiers and a FORBIDDEN from the server is shown, never retried, never
   fallen back to local data. Daily Close has NO permission gate by design
   (all members; the server forces a cashier to their own branch). The
   SQL's has_permission('reports') / ('cost_prices') checks (owner / admin /
   manager) match this exactly. (REP-10 in the STEP 11 catalog, which
   expects admin FORBIDDEN, is superseded by this decision — the test agent
   owns the catalog.) Also the SQL's actual function names are
   report_sales_daily / report_profit_loss / report_inventory_valuation /
   report_stock_movements / report_payment_methods / report_cashier_performance
   (the design doc's report_daily_sales / report_pl_profit /
   report_sales_by_* / report_tax_summary / report_slow_stock names do not
   exist in 01_report_views.sql) — the registry below uses the SQL names. */

const REPORT_TABS = [
  {id:'dashboard', labelKey:'reports.dashboardTab'},
  {id:'sales', labelKey:'reports.salesTab'},
  {id:'products', labelKey:'reports.productsTab'},
  {id:'stock', labelKey:'reports.stockTab'},
  {id:'customers', labelKey:'reports.customersTab'},
  {id:'audit', labelKey:'reports.auditLog'}
];

/* cols: {k, labelKey, kind:'money'|'int'|'text'|'date'|'pct', sum, cost}.
   cost columns are dropped for cashiers (the server NULLs them on the
   product report; on the time-series reports the SQL still returns COGS,
   so the app hides those columns for cashiers — see the build log). */
const REPORTS = [
  {id:'daily', tab:'dashboard', titleKey:'reports.dailySales', rpc:'report_sales_daily', def:'today', cashier:true, dailyClose:true, cols:[
    {k:'report_date', labelKey:'reports.date', kind:'date'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int', sum:true},
    {k:'net_sales', labelKey:'reports.netSales', kind:'money', sum:true},
    {k:'tax_net', labelKey:'reports.tax', kind:'money', sum:true},
    {k:'total_collected', labelKey:'reports.collected', kind:'money', sum:true},
    {k:'refunds_total', labelKey:'reports.refundsTotal', kind:'money', sum:true},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', sum:true, cost:true},
    {k:'gross_profit', labelKey:'reports.grossProfit', kind:'money', sum:true, cost:true}]},
  {id:'monthly', tab:'dashboard', titleKey:'reports.monthlySales', rpc:'report_sales_monthly', def:'month', cashier:true, cols:[
    {k:'report_month', labelKey:'reports.month', kind:'text'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int', sum:true},
    {k:'net_sales', labelKey:'reports.netSales', kind:'money', sum:true},
    {k:'tax_net', labelKey:'reports.tax', kind:'money', sum:true},
    {k:'total_collected', labelKey:'reports.collected', kind:'money', sum:true},
    {k:'refunds_total', labelKey:'reports.refundsTotal', kind:'money', sum:true},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', sum:true, cost:true},
    {k:'gross_profit', labelKey:'reports.grossProfit', kind:'money', sum:true, cost:true},
    {k:'expenses_total', labelKey:'reports.expenses', kind:'money', sum:true},
    {k:'net_profit', labelKey:'reports.netProfit', kind:'money', sum:true, cost:true}]},
  {id:'yearly', tab:'dashboard', titleKey:'reports.yearlySales', rpc:'report_sales_yearly', def:'year', cashier:true, cols:[
    {k:'report_year', labelKey:'reports.year', kind:'int'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int', sum:true},
    {k:'net_sales', labelKey:'reports.netSales', kind:'money', sum:true},
    {k:'tax_net', labelKey:'reports.tax', kind:'money', sum:true},
    {k:'total_collected', labelKey:'reports.collected', kind:'money', sum:true},
    {k:'refunds_total', labelKey:'reports.refundsTotal', kind:'money', sum:true},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', sum:true, cost:true},
    {k:'gross_profit', labelKey:'reports.grossProfit', kind:'money', sum:true, cost:true},
    {k:'expenses_total', labelKey:'reports.expenses', kind:'money', sum:true},
    {k:'net_profit', labelKey:'reports.netProfit', kind:'money', sum:true, cost:true}]},
  {id:'pl', tab:'dashboard', titleKey:'reports.profitLoss', rpc:'report_profit_loss', def:'month', cashier:false, managerPlus:true, statement:true, cols:[
    {k:'label', labelKey:'reports.total', kind:'text'},
    {k:'amount', labelKey:'reports.amount', kind:'money'}]},
  {id:'branch', tab:'dashboard', titleKey:'reports.branchCompare', rpc:'report_branch_comparison', def:'month', cashier:false, managerPlus:true, noClientTotals:true, filters:{dates:true, branch:false, staff:false, method:false}, cols:[
    {k:'branch_name', labelKey:'reports.branch', kind:'text'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int'},
    {k:'net_sales', labelKey:'reports.netSales', kind:'money'},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', cost:true},
    {k:'gross_profit', labelKey:'reports.grossProfit', kind:'money', cost:true},
    {k:'expenses_total', labelKey:'reports.expenses', kind:'money'},
    {k:'net_profit', labelKey:'reports.netProfit', kind:'money', cost:true},
    {k:'total_collected', labelKey:'reports.collected', kind:'money'}]},
  {id:'payment', tab:'sales', titleKey:'reports.paymentMethod', rpc:'report_payment_methods', def:'month', cashier:true, filters:{dates:true, branch:true, staff:true, method:false}, cols:[
    {k:'method', labelKey:'reports.method', kind:'text'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int', sum:true},
    {k:'charged', labelKey:'reports.charged', kind:'money', sum:true},
    {k:'refunds_total', labelKey:'reports.refundsTotal', kind:'money', sum:true},
    {k:'net_collected', labelKey:'reports.netCollected', kind:'money', sum:true}]},
  {id:'refund', tab:'sales', titleKey:'reports.refund', rpc:'report_refunds', def:'month', cashier:true, offline:'online-only', voids:true, cols:[
    {k:'refund_number', labelKey:'reports.refundNo', kind:'text'},
    {k:'order_number', labelKey:'reports.orderNo', kind:'text'},
    {k:'status', labelKey:'reports.status', kind:'text'},
    {k:'total', labelKey:'reports.total', kind:'money', sum:true},
    {k:'refund_method', labelKey:'reports.method', kind:'text'},
    {k:'reason', labelKey:'reports.reason', kind:'text'},
    {k:'restock', labelKey:'reports.restock', kind:'text'},
    {k:'requested_by_name', labelKey:'reports.requestedBy', kind:'text'},
    {k:'approved_by_name', labelKey:'reports.approvedBy', kind:'text'},
    {k:'created_at', labelKey:'reports.createdAt', kind:'date'}]},
  {id:'cashier', tab:'sales', titleKey:'reports.cashierPerf', rpc:'report_cashier_performance', def:'month', cashier:true, filters:{dates:true, branch:true, staff:false, method:false}, cols:[
    {k:'staff_name', labelKey:'reports.staffName', kind:'text'},
    {k:'role', labelKey:'reports.role', kind:'text'},
    {k:'orders_count', labelKey:'reports.orders', kind:'int', sum:true},
    {k:'net_sales', labelKey:'reports.netSales', kind:'money', sum:true},
    {k:'total_collected', labelKey:'reports.collected', kind:'money', sum:true},
    {k:'refunds_total', labelKey:'reports.refundsTotal', kind:'money', sum:true},
    {k:'net_qty', labelKey:'reports.netQty', kind:'int', sum:true}]},
  {id:'product', tab:'products', titleKey:'reports.productSales', rpc:'report_product_sales', def:'month', cashier:true, cols:[
    {k:'product_name', labelKey:'reports.product', kind:'text'},
    {k:'sku', labelKey:'reports.sku', kind:'text'},
    {k:'category', labelKey:'reports.category', kind:'text'},
    {k:'qty_sold', labelKey:'reports.qtySold', kind:'int', sum:true},
    {k:'qty_refunded', labelKey:'reports.qtyRefunded', kind:'int', sum:true},
    {k:'net_qty', labelKey:'reports.netQty', kind:'int', sum:true},
    {k:'net_revenue', labelKey:'reports.revenue', kind:'money', sum:true},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', sum:true, cost:true},
    {k:'margin', labelKey:'reports.margin', kind:'money', sum:true, cost:true},
    {k:'margin_pct', labelKey:'reports.margin', kind:'pct', cost:true}]},
  {id:'category', tab:'products', titleKey:'reports.categorySales', rpc:'report_category_sales', def:'month', cashier:false, cols:[
    {k:'category', labelKey:'reports.category', kind:'text'},
    {k:'net_qty', labelKey:'reports.netQty', kind:'int', sum:true},
    {k:'net_revenue', labelKey:'reports.revenue', kind:'money', sum:true},
    {k:'cogs_net', labelKey:'reports.cogs', kind:'money', sum:true, cost:true},
    {k:'margin', labelKey:'reports.margin', kind:'money', sum:true, cost:true},
    {k:'margin_pct', labelKey:'reports.margin', kind:'pct', cost:true}]},
  {id:'valuation', tab:'stock', titleKey:'reports.valuation', rpc:'report_inventory_valuation', def:'month', cashier:false, managerPlus:true, noDates:true, noClientTotals:true, filters:{dates:false, branch:true, staff:false, method:false}, cols:[
    {k:'product_name', labelKey:'reports.product', kind:'text'},
    {k:'sku', labelKey:'reports.sku', kind:'text'},
    {k:'category', labelKey:'reports.category', kind:'text'},
    {k:'branch_name', labelKey:'reports.branch', kind:'text'},
    {k:'stock', labelKey:'reports.stock', kind:'int', sum:true},
    {k:'min_stock', labelKey:'reports.minStock', kind:'int'},
    {k:'unit_cost', labelKey:'reports.unitCost', kind:'money', cost:true},
    {k:'stock_value', labelKey:'reports.stockValue', kind:'money', sum:true, cost:true}]},
  {id:'movement', tab:'stock', titleKey:'reports.stockMovement', rpc:'report_stock_movements', def:'month', cashier:true, filters:{dates:true, branch:true, staff:false, method:false}, cols:[
    {k:'created_at', labelKey:'reports.createdAt', kind:'date'},
    {k:'product_name', labelKey:'reports.product', kind:'text'},
    {k:'type', labelKey:'reports.type', kind:'text'},
    {k:'quantity', labelKey:'reports.quantity', kind:'int', sum:true},
    {k:'previous_stock', labelKey:'reports.stock', kind:'int'},
    {k:'new_stock', labelKey:'reports.stock', kind:'int'},
    {k:'reference', labelKey:'reports.reference', kind:'text'},
    {k:'note', labelKey:'reports.note', kind:'text'},
    {k:'staff_name', labelKey:'reports.staffName', kind:'text'},
    {k:'unit_cost', labelKey:'reports.unitCost', kind:'money', cost:true}]}
];

let reportTab = 'dashboard';
let reportId = null;
let reportFilters = { from:'', to:'', branch:'', staff:'', method:'' };
let reportNeedsRun = false;
let reportRunning = false;
let reportLast = null; /* {defId, key, rows, source, staleText, dailyClose} */
let reportValuationFilter = 'all';
let reportCounted = {}; /* day -> counted cash entered in the Daily Close box */
let reportsBound = false;

function currentReportDef(){ return REPORTS.find(function(r){ return r.id === reportId; }) || null; }
function isCashierRole(){ return activeRole() === 'cashier'; }
function reportVisible(r){
  const role = activeRole();
  if(!role) return true; /* no resolved role yet — fail open locally; the server still enforces */
  if(r.managerPlus && role === 'cashier') return false; /* finding C: admin sees full reports */
  if(role === 'cashier' && !r.cashier) return false;
  return true;
}
function visibleCols(def){
  return def.cols.filter(function(c){ return !(c.cost && isCashierRole()); });
}
function reportDefaultRange(def){
  if(def.def === 'today') return {from: tzToday(), to: tzToday()};
  if(def.def === 'year') return {from: tzYearStart(), to: tzToday()};
  return {from: tzMonthStart(), to: tzToday()};
}
function reportFiltersFor(def){
  return def.filters || {dates:true, branch:true, staff:true, method:true};
}
function reportKey(def){
  return def.id + '|' + reportFilters.from + '|' + reportFilters.to + '|' + reportFilters.branch + '|' + reportFilters.staff + '|' + reportFilters.method;
}

function renderReports(){
  /* Stage 5d: cashiers never see the Audit Log tab (AUD-11) — and the
     API denies their SELECT anyway; the hiding is not the security. A
     stale audit tab (e.g. after a role change) falls back to Dashboard. */
  if(reportTab === 'audit' && isCashierRole()){
    reportTab = 'dashboard';
    const first = REPORTS.find(function(r){ return r.tab === 'dashboard' && reportVisible(r); });
    reportId = first ? first.id : null;
    if(reportId){ const rg = reportDefaultRange(first); reportFilters.from = rg.from; reportFilters.to = rg.to; }
    reportNeedsRun = !!reportId;
  }
  const titleEl = document.getElementById('reportsTitle');
  if(titleEl) titleEl.textContent = isCashierRole() ? t('reports.mySales') : t('reports.title');
  /* Tabs */
  const tabsEl = document.getElementById('reportTabs');
  if(tabsEl) tabsEl.innerHTML = REPORT_TABS.filter(function(tb){ return !(tb.id === 'audit' && isCashierRole()); }).map(function(tb){
    return '<button type="button" data-reporttab="' + tb.id + '" class="btn' + (reportTab === tb.id ? ' active' : '') + '" role="tab">' + esc(t(tb.labelKey)) + '</button>';
  }).join('');
  tabsEl.querySelectorAll('[data-reporttab]').forEach(function(b){
    b.addEventListener('click', function(){
      reportTab = b.dataset.reporttab;
      const first = REPORTS.find(function(r){ return r.tab === reportTab && reportVisible(r); });
      reportId = first ? first.id : null;
      if(reportId){ const rg = reportDefaultRange(first); reportFilters.from = rg.from; reportFilters.to = rg.to; }
      reportNeedsRun = !!reportId;
      renderReports();
    });
  });
  /* 1.0.34: the tabs were just re-rendered (the glider span was wiped
     with innerHTML) — re-place the droplet under the active tab. */
  positionDropGlider(tabsEl, true);
  /* Placeholder tabs: empty state, no picker, no filter bar, no exports. */
  const filterPanel = document.getElementById('reportFilterPanel');
  const content = document.getElementById('reportContent');
  const def = currentReportDef();
  if(reportTab === 'audit'){
    if(filterPanel) filterPanel.classList.add('hidden');
    setReportPickerChrome(false);
    setReportExportVisible(false);
    renderAuditTab();
    return;
  }
  if(reportTab === 'customers'){
    if(filterPanel) filterPanel.classList.add('hidden');
    setReportPickerChrome(false);
    setReportExportVisible(false);
    if(content) content.innerHTML = '<div class="empty"><h3>' + esc(t('reports.customersTab')) + '</h3><p>' + esc(t('reports.customersEmpty')) + '</p></div>';
    return;
  }
  if(filterPanel) filterPanel.classList.remove('hidden');
  setReportPickerChrome(true);
  /* Picker: the visible reports of this tab. */
  const list = REPORTS.filter(function(r){ return r.tab === reportTab && reportVisible(r); });
  const picker = document.getElementById('reportPicker');
  if(picker) picker.innerHTML = list.length ? list.map(function(r){
    return '<button type="button" data-report="' + r.id + '" class="' + (reportId === r.id ? 'active' : '') + '">' + esc(t(r.titleKey)) + '</button>';
  }).join('') : '<div class="empty"><p>' + esc(t('reports.noData')) + '</p></div>';
  picker.querySelectorAll('[data-report]').forEach(function(b){
    b.addEventListener('click', function(){ selectReport(b.dataset.report); });
  });
  if(!def){
    if(list.length){ selectReport(list[0].id); return; }
    if(content) content.innerHTML = '<div class="empty"><p>' + esc(t('reports.pickReport')) + '</p></div>';
    setReportExportVisible(false);
    return;
  }
  bindReportFilters(def);
  if(reportNeedsRun){ runReport(); return; }
  if(reportLast && reportLast.key === reportKey(def)){
    renderReportResult(def, reportLast.rows, reportLast.source, reportLast.staleText, reportLast.dailyClose);
    return;
  }
  runReport();
}

function selectReport(id){
  const def = REPORTS.find(function(r){ return r.id === id; });
  if(!def || !reportVisible(def)) return;
  reportId = id;
  const rg = reportDefaultRange(def);
  reportFilters.from = rg.from; reportFilters.to = rg.to;
  reportFilters.branch = ''; reportFilters.staff = ''; reportFilters.method = '';
  reportNeedsRun = true;
  renderReports();
}

function bindReportFilters(def){
  const f = reportFiltersFor(def);
  const fromEl = document.getElementById('repFrom');
  const toEl = document.getElementById('repTo');
  const branchEl = document.getElementById('repBranch');
  const staffEl = document.getElementById('repStaff');
  const methodEl = document.getElementById('repMethod');
  document.getElementById('repFromWrap').classList.toggle('hidden', !f.dates);
  document.getElementById('repToWrap').classList.toggle('hidden', !f.dates);
  document.getElementById('repBranchWrap').classList.toggle('hidden', !f.branch || !((typeof shopBranchesCache !== 'undefined' && shopBranchesCache.length > 1)) || isCashierRole());
  document.getElementById('repStaffWrap').classList.toggle('hidden', !f.staff || isCashierRole());
  document.getElementById('repMethodWrap').classList.toggle('hidden', !f.method);
  if(fromEl) fromEl.value = reportFilters.from || '';
  if(toEl) toEl.value = reportFilters.to || '';
  if(branchEl){
    branchEl.innerHTML = '<option value="">' + esc(t('reports.allBranches')) + '</option>' +
      ((typeof shopBranchesCache !== 'undefined') ? shopBranchesCache.map(function(b){ return '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>'; }).join('') : '');
    branchEl.value = reportFilters.branch || '';
  }
  if(staffEl){
    staffEl.innerHTML = '<option value="">' + esc(t('reports.allStaff')) + '</option>' +
      DB.staff.map(function(m){ return '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>'; }).join('');
    staffEl.value = reportFilters.staff || '';
  }
  if(methodEl){
    methodEl.innerHTML = '<option value="">' + esc(t('common.all')) + '</option>' +
      PAY_METHODS.map(function(m){ return '<option value="' + esc(m) + '">' + esc(tPay(m)) + '</option>'; }).join('');
    methodEl.value = reportFilters.method || '';
  }
  if(reportsBound) return;
  reportsBound = true;
  if(fromEl) fromEl.addEventListener('change', function(){ reportFilters.from = fromEl.value; reportNeedsRun = true; runReport(); });
  if(toEl) toEl.addEventListener('change', function(){ reportFilters.to = toEl.value; reportNeedsRun = true; runReport(); });
  if(branchEl) branchEl.addEventListener('change', function(){ reportFilters.branch = branchEl.value; reportNeedsRun = true; runReport(); });
  if(staffEl) staffEl.addEventListener('change', function(){ reportFilters.staff = staffEl.value; reportNeedsRun = true; runReport(); });
  if(methodEl) methodEl.addEventListener('change', function(){ reportFilters.method = methodEl.value; reportNeedsRun = true; runReport(); });
  document.querySelectorAll('#repPresets [data-preset]').forEach(function(b){
    b.addEventListener('click', function(){
      const p = b.dataset.preset;
      if(p === 'today'){ reportFilters.from = tzToday(); reportFilters.to = tzToday(); }
      else if(p === 'week'){ reportFilters.from = tzWeekStart(); reportFilters.to = tzToday(); }
      else if(p === 'month'){ reportFilters.from = tzMonthStart(); reportFilters.to = tzToday(); }
      else if(p === 'year'){ reportFilters.from = tzYearStart(); reportFilters.to = tzToday(); }
      reportNeedsRun = true; renderReports();
    });
  });
  const xl = document.getElementById('reportExcelBtn');
  if(xl) xl.addEventListener('click', function(){ exportCurrentReportExcel(); });
  const cv = document.getElementById('reportCsvBtn');
  if(cv) cv.addEventListener('click', function(){ exportCurrentReportCsv(); });
  const pr = document.getElementById('reportPrintBtn');
  if(pr) pr.addEventListener('click', function(){ printCurrentReport(); });
}

function setReportExportVisible(show){
  ['reportExcelBtn', 'reportCsvBtn', 'reportPrintBtn'].forEach(function(id){
    const el = document.getElementById(id);
    if(el) el.classList.toggle('hidden', !show);
  });
}

/* Stage 5d fix: #reportContent lives INSIDE #reportPickerWrap, so hiding
   the wrap (as the 5c placeholder branches did) hides the content too —
   the Audit viewer and the Customers empty state rendered invisibly.
   The wrap itself therefore ALWAYS stays visible; only the picker chrome
   (the "Choose a report" head + the report buttons) is hidden on the
   tabs that have no picker. */
function setReportPickerChrome(show){
  const wrap = document.getElementById('reportPickerWrap');
  if(wrap){
    wrap.classList.remove('hidden');
    const head = wrap.querySelector('.panel-head');
    if(head) head.classList.toggle('hidden', !show);
  }
  const pk = document.getElementById('reportPicker');
  if(pk) pk.classList.toggle('hidden', !show);
}

function buildReportArgs(def){
  /* p_tz: the DEVICE IANA zone (Paing's decision — the timezone follows
     the device, Thailand = Thai time, Yangon = Yangon time). Sent on
     every date-bucketing call so the server buckets by the calling
     device's day; null would fall back to the shop timezone. */
  const args = {p_shop_id: activeShopId, p_tz: deviceTz()};
  const f = reportFiltersFor(def);
  if(def.id === 'branch'){
    args.p_from = reportFilters.from || null;
    args.p_to = reportFilters.to || null;
    return args;
  }
  if(def.id === 'valuation'){
    args.p_branch_id = (f.branch && reportFilters.branch) ? reportFilters.branch : null;
    /* No dates in this function, so no p_tz: an arg the SQL function does
       not declare would fail the PostgREST call. */
    delete args.p_tz;
    return args;
  }
  if(f.branch) args.p_branch_id = reportFilters.branch || null;
  if(def.id === 'movement'){
    args.p_product_id = null; args.p_type = null;
    args.p_from = reportFilters.from || null; args.p_to = reportFilters.to || null;
    return args;
  }
  args.p_from = reportFilters.from || null;
  args.p_to = reportFilters.to || null;
  if(f.staff) args.p_staff_id = reportFilters.staff || null;
  if(f.method) args.p_method = reportFilters.method || null;
  return args;
}

function runReport(){
  const def = currentReportDef();
  if(!def || !reportVisible(def)){ renderReportForbidden(); return; }
  if(reportRunning) return;
  reportRunning = true;
  reportNeedsRun = false;
  const content = document.getElementById('reportContent');
  if(content) content.innerHTML = '<div class="empty"><p>…</p></div>';
  setReportExportVisible(false);
  reportRpc(def.rpc, buildReportArgs(def)).then(function(res){
    reportRunning = false;
    const rows = Array.isArray(res) ? res : [];
    const stale = t('dashboard.synced', {time: syncTime()});
    reportLast = {defId: def.id, key: reportKey(def), rows: rows, source: 'online', staleText: stale, dailyClose: null};
    renderReportResult(def, rows, 'online', stale, null);
    if(def.dailyClose) loadDailyClose('online');
  }).catch(function(e){
    reportRunning = false;
    if(e.code === 'FORBIDDEN'){ renderReportForbidden(); return; }
    if(e.code === 'AUTH') return; /* login redirect already fired */
    if(e.code === 'OFFLINE'){ runReportOffline(def); return; }
    const c = document.getElementById('reportContent');
    if(c) c.innerHTML = '<div class="empty"><p>' + esc(t('sale.generic')) + '</p></div>';
  });
}

function runReportOffline(def){
  /* Refunds stay online-only (§7): a stale refund table is worse than
     no table — show the note instead of numbers. */
  if(def.offline === 'online-only'){
    const c = document.getElementById('reportContent');
    if(c) c.innerHTML = '<div class="empty"><p>' + esc(t('reports.refundsNeedConnection')) + '</p></div>';
    setReportStaleLine(t('reports.asOf', {time: lastSyncAt ? dashTime(lastSyncAt) : '—'}), true);
    setReportExportVisible(false);
    return;
  }
  if(!DB.orders.length && !DB.products.length){
    const c = document.getElementById('reportContent');
    if(c) c.innerHTML = '<div class="empty"><p>' + esc(t('reports.noSyncedData')) + '</p></div>';
    setReportExportVisible(false);
    return;
  }
  const rows = computeReportLocal(def);
  const stale = t('reports.asOf', {time: lastSyncAt ? dashTime(lastSyncAt) : '—'});
  reportLast = {defId: def.id, key: reportKey(def), rows: rows, source: 'offline', staleText: stale, dailyClose: null};
  renderReportResult(def, rows, 'offline', stale, null);
  if(def.dailyClose) loadDailyClose('offline');
}

function setReportStaleLine(text, amber){
  const el = document.getElementById('repStaleLine');
  if(el){ el.textContent = text; el.classList.toggle('stale-amber', !!amber); }
  const head = document.getElementById('reportsStale');
  if(head) head.textContent = text || '—';
  pendingSalesCount().then(function(n){
    if(n > 0 && el) el.textContent += ' · ' + t('reports.pendingSales', {count: n});
  });
}

function renderReportForbidden(){
  const c = document.getElementById('reportContent');
  if(c) c.innerHTML = '<div class="empty"><p>' + esc(t('reports.forbidden')) + '</p></div>';
  setReportExportVisible(false);
  setReportStaleLine('', false);
}

function fmtReportCell(col, v){
  if(v == null || v === '') return '';
  if(col.kind === 'money') return money(Number(v) || 0);
  if(col.kind === 'int') return String(Math.round(Number(v) || 0));
  if(col.kind === 'pct') return (Number(v) || 0) + '%';
  if(col.kind === 'date') return String(v).slice(0, 10);
  return String(v);
}
function reportTotalsRow(cols, rows){
  if(!cols.some(function(c){ return c.sum; })) return null;
  return cols.map(function(c){
    if(!c.sum) return '';
    const s = rows.reduce(function(a, r){ const v = Number(r[c.k]); return a + (isNaN(v) ? 0 : v); }, 0);
    return (c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') ? s : '';
  });
}
function reportTableHtml(cols, rows, totals){
  let h = '<div style="overflow-x:auto"><table class="rep-table"><thead><tr>' +
    cols.map(function(c){ return '<th class="' + ((c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') ? 'num' : '') + '">' + esc(t(c.labelKey)) + '</th>'; }).join('') +
    '</tr></thead><tbody>';
  rows.forEach(function(r){
    h += '<tr>' + cols.map(function(c){
      const v = r[c.k];
      return '<td class="' + ((c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') ? 'num' : '') + '">' + esc(fmtReportCell(c, v)) + '</td>';
    }).join('') + '</tr>';
  });
  if(totals){
    h += '<tr class="total-row">' + cols.map(function(c, i){
      const v = totals[i];
      if(i === 0) return '<td>' + esc(t('reports.grandTotal')) + '</td>';
      return '<td class="' + ((c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') ? 'num' : '') + '">' + esc(v === '' || v == null ? '' : fmtReportCell(c, v)) + '</td>';
    }).join('') + '</tr>';
  }
  return h + '</tbody></table></div>';
}

function renderReportResult(def, rows, source, staleText, dailyClose){
  const content = document.getElementById('reportContent');
  if(!content) return;
  setReportStaleLine(staleText || '', source === 'offline');
  const cols = visibleCols(def);
  let html = '';
  /* Post-test fix, Flag 2: the export buttons stay visible even when a
     report returns ZERO rows — a truly empty month still exports (the
     all-zero file, as 1.0.25 did). Exporting an empty result is valid:
     the Excel/CSV writers emit headers + an all-zero totals row and the
     monthly workbook falls back to an empty month row. Only the
     forbidden / no-synced-data / refunds-need-connection paths (which
     never call this function) keep the buttons hidden, so a stale
     export state can never be downloaded. */
  let showExport = true;
  if(def.statement){
    html = reportStatementHtml(rows);
  } else if(def.id === 'valuation'){
    const filtered = rows.filter(function(r){
      if(reportValuationFilter === 'low') return r.is_low;
      if(reportValuationFilter === 'out') return r.is_out;
      return true;
    });
    const total = filtered.reduce(function(s, r){ return round2(s + (Number(r.stock_value) || 0)); }, 0);
    html = '<div class="row wrap" style="gap:6px;margin-bottom:10px">' +
      ['all', 'low', 'out'].map(function(f){
        return '<button type="button" class="btn' + (reportValuationFilter === f ? ' active' : '') + '" data-valfilter="' + f + '">' + esc(t(f === 'all' ? 'reports.all' : f === 'low' ? 'reports.lowOnly' : 'reports.outOnly')) + '</button>';
      }).join('') + '</div>' +
      reportTableHtml(cols, filtered, null) +
      '<p style="margin-top:10px"><strong>' + esc(t('reports.grandTotal')) + ': ' + money(total) + '</strong></p>';
  } else if(def.voids){
    const refunds = rows.filter(function(r){ return r.kind === 'refund'; });
    const voids = rows.filter(function(r){ return r.kind === 'void'; });
    html = refunds.length ? reportTableHtml(cols, refunds, def.noClientTotals ? null : reportTotalsRow(cols, refunds))
      : '<div class="empty"><p>' + esc(t('reports.noData')) + '</p></div>';
    if(voids.length){
      html += '<h3 style="margin:18px 0 8px">' + esc(t('reports.voids')) + '</h3>' + reportTableHtml(cols, voids, null);
    }
  } else {
    html = rows.length ? reportTableHtml(cols, rows, def.noClientTotals ? null : reportTotalsRow(cols, rows))
      : '<div class="empty"><p>' + esc(t('reports.noData')) + '</p></div>';
  }
  content.innerHTML = html;
  content.querySelectorAll('[data-valfilter]').forEach(function(b){
    b.addEventListener('click', function(){
      reportValuationFilter = b.dataset.valfilter;
      if(reportLast && reportLast.defId === def.id) renderReportResult(def, reportLast.rows, reportLast.source, reportLast.staleText, reportLast.dailyClose);
    });
  });
  setReportExportVisible(showExport);
  /* Keep the export/print source: the visible columns + the visible rows. */
  reportExportState = {def: def, cols: cols, rows: rows, source: source, staleText: staleText || ''};
  if(def.dailyClose && dailyClose) renderDailyCloseBox(dailyClose, reportFilters.from);
  else if(def.dailyClose && !dailyClose && reportLast && reportLast.dailyClose) renderDailyCloseBox(reportLast.dailyClose, reportFilters.from);
}

let reportExportState = null;

/* P&L renders as a STATEMENT (line label + signed amount, subtotals bold,
   Net Profit highlighted) — never re-summed client-side. Memo lines
   (Tax Collected, Total Collected) are shown as-is; tax is never in the
   profit. */
function reportStatementHtml(rows){
  if(!rows.length) return '<div class="empty"><p>' + esc(t('reports.noData')) + '</p></div>';
  let h = '<div style="overflow-x:auto"><table class="rep-table"><tbody>';
  rows.forEach(function(r){
    const bold = r.is_total ? ' style="font-weight:700"' : '';
    const hl = (r.section === 'Net Profit') ? ' style="font-weight:700;background:var(--surface-2)"' : bold;
    h += '<tr' + hl + '><td>' + esc(r.label || '') + '</td><td class="num">' + esc(money(Number(r.amount) || 0)) + '</td></tr>';
  });
  return h + '</tbody></table></div>';
}

/* ================= Daily Close (§5) ================= */
/* Inside the Daily Sales report: expected cash in the drawer for the day
   (Cash in − Cash refunds − Cash expenses), a Counted cash input, and the
   difference (Expected − Counted, green 0 / red otherwise). No shift
   state is stored anywhere — this is a reconciliation aid, not a close. */
function loadDailyClose(source){
  const day = reportFilters.from || tzToday();
  if(source === 'online'){
    reportRpc('report_daily_close', {p_shop_id: activeShopId, p_branch_id: reportFilters.branch || null, p_day: day, p_tz: deviceTz()}).then(function(res){
      const row = reportRow(res);
      if(reportLast) reportLast.dailyClose = row;
      renderDailyCloseBox(row, day);
    }).catch(function(e){
      if(e.code === 'FORBIDDEN'){ renderDailyCloseBox(null, day); return; }
      if(e.code === 'OFFLINE'){ loadDailyClose('offline'); return; }
    });
  } else {
    const row = computeDailyCloseLocal(day);
    if(reportLast) reportLast.dailyClose = row;
    renderDailyCloseBox(row, day);
  }
}
function renderDailyCloseBox(row, day){
  const content = document.getElementById('reportContent');
  if(!content) return;
  const def = currentReportDef();
  if(!def || !def.dailyClose) return; /* the user moved to another report while the call was in flight */
  let box = document.getElementById('dailyCloseBox');
  if(!box){
    box = document.createElement('div');
    box.id = 'dailyCloseBox';
    box.className = 'panel';
    box.style.marginTop = '14px';
    content.appendChild(box);
  }
  if(!row){
    box.innerHTML = '<h3>' + esc(t('reports.dailyClose')) + '</h3><p class="muted">' + esc(t('reports.forbidden')) + '</p>';
    return;
  }
  const expected = Number(row.expected_cash) || 0;
  const countedRaw = reportCounted[day];
  const counted = (countedRaw === undefined || countedRaw === '') ? null : Number(countedRaw);
  const diff = (counted == null) ? null : round2(expected - counted);
  box.innerHTML = '<h3 style="margin:0 0 10px">' + esc(t('reports.dailyClose')) + ' · ' + esc(day) + '</h3>' +
    '<div class="list-row"><div class="grow"><strong>' + esc(t('reports.cashIn')) + '</strong></div><div class="amt">' + money(Number(row.cash_in) || 0) + '</div></div>' +
    '<div class="list-row"><div class="grow"><strong>' + esc(t('reports.cashRefunds')) + '</strong></div><div class="amt">' + money(Number(row.cash_refunds) || 0) + '</div></div>' +
    '<div class="list-row"><div class="grow"><strong>' + esc(t('reports.cashExpenses')) + '</strong></div><div class="amt">' + money(Number(row.cash_expenses) || 0) + '</div></div>' +
    '<div class="list-row"><div class="grow"><strong>' + esc(t('reports.expectedCash')) + '</strong></div><div class="amt"><strong>' + money(expected) + '</strong></div></div>' +
    '<div class="field"><span>' + esc(t('reports.countedCash')) + '</span><input type="number" id="dcCounted" min="0" step="any" value="' + (counted == null ? '' : counted) + '"></div>' +
    '<div class="list-row"><div class="grow"><strong>' + esc(t('reports.difference')) + '</strong></div><div class="amt"><strong style="color:' + (diff == null ? 'inherit' : (diff === 0 ? 'var(--good,#15803d)' : 'var(--bad,#b91c1c)')) + '">' + (diff == null ? '—' : money(diff)) + '</strong></div></div>';
  const input = document.getElementById('dcCounted');
  if(input) input.addEventListener('input', function(){
    reportCounted[day] = input.value;
    renderDailyCloseBox(row, day);
    const again = document.getElementById('dcCounted');
    /* Number inputs do not support setSelectionRange (InvalidStateError);
       focus alone is enough — the caret stays at the end. */
    if(again){ again.focus(); try{ again.setSelectionRange(again.value.length, again.value.length); }catch(e){} }
  });
}

/* ================= Exports of the current report ================= */
function exportCurrentReportExcel(){
  const st = reportExportState;
  if(!st) return;
  const def = st.def;
  const stamp = (reportFilters.to || tzToday());
  if(def.id === 'monthly'){
    /* The monthly file is the 3-sheet workbook (REP-17): fetch the P&L
       lines for the Gross Sales line when online; offline the Summary
       falls back to the monthly row alone. */
    const monthVal = (reportFilters.from || '').slice(0, 7);
    const row = (st.rows || []).find(function(r){ return r.report_month === monthVal; }) || (st.rows || [])[0] || {};
    const done = function(plLines){
      const blob = buildMonthlySalesXlsx(monthVal, row, plLines);
      if(blob) downloadBlob('monthly-sales-' + monthVal + '.xlsx', blob);
    };
    reportRpc('report_profit_loss', {p_shop_id: activeShopId, p_branch_id: reportFilters.branch || null, p_from: reportFilters.from || null, p_to: reportFilters.to || null, p_staff_id: null, p_method: null, p_tz: deviceTz()})
      .then(function(res){ done(Array.isArray(res) ? res : []); })
      .catch(function(){ done(null); });
    return;
  }
  const cols = st.cols;
  const labels = cols.map(function(c){ return t(c.labelKey); });
  const xrows = [labels.map(function(l){ return xS(l, 1); })];
  st.rows.forEach(function(r){
    xrows.push(cols.map(function(c){
      const v = r[c.k];
      if(v == null || v === '') return null;
      if(c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') return xN(Number(v) || 0, 4);
      return xS(String(v).slice(0, 10) === String(v) ? v : fmtReportCell(c, v));
    }));
  });
  const totals = reportTotalsRow(cols, st.rows);
  if(totals && !def.noClientTotals){
    xrows.push(cols.map(function(c, i){
      if(i === 0) return xS(t('reports.grandTotal'), 1);
      const v = totals[i];
      if(v === '' || v == null) return null;
      return (c.kind === 'money' || c.kind === 'int' || c.kind === 'pct') ? xN(Number(v) || 0, 5) : null;
    }));
  }
  const widths = cols.map(function(){ return {w: 18}; });
  downloadBlob(def.id + '-' + stamp + '.xlsx', buildReportXlsx([{name: t(def.titleKey).slice(0, 31), cols: widths, rows: xrows}]));
  toast(t('orders.exported'));
}
function exportCurrentReportCsv(){
  const st = reportExportState;
  if(!st) return;
  const cols = st.cols;
  const labels = cols.map(function(c){ return t(c.labelKey); });
  const rows = st.rows.map(function(r){ return cols.map(function(c){ return fmtReportCell(c, r[c.k]); }); });
  const totals = reportTotalsRow(cols, st.rows);
  if(totals && !st.def.noClientTotals){
    rows.push(cols.map(function(c, i){
      if(i === 0) return t('reports.grandTotal');
      const v = totals[i];
      return (v === '' || v == null) ? '' : fmtReportCell(c, v);
    }));
  }
  downloadCsv(st.def.id + '-' + (reportFilters.to || tzToday()) + '.csv', labels, rows);
  toast(t('orders.exported'));
}
function printCurrentReport(){
  const st = reportExportState;
  if(!st) return;
  const def = st.def;
  const cols = st.cols;
  const totals = reportTotalsRow(cols, st.rows);
  const tableHtml = def.statement ? reportStatementHtml(st.rows) : reportTableHtml(cols, st.rows, def.noClientTotals ? null : totals);
  const period = (reportFilters.from || '') + ' — ' + (reportFilters.to || '');
  const filterBits = [];
  if(reportFilters.branch){
    const b = (typeof shopBranchesCache !== 'undefined') ? shopBranchesCache.find(function(x){ return x.id === reportFilters.branch; }) : null;
    if(b) filterBits.push(t('reports.branch') + ': ' + b.name);
  }
  if(reportFilters.staff){
    const m = DB.staff.find(function(x){ return x.id === reportFilters.staff; });
    if(m) filterBits.push(t('reports.staff') + ': ' + m.name);
  }
  if(reportFilters.method) filterBits.push(t('reports.paymentMethod') + ': ' + tPay(reportFilters.method));
  printCurrentReportHtml(printReportHtml(t(def.titleKey), period, filterBits.join(' · '), tableHtml, st.staleText || ''));
}

/* The Orders view's Export button opens the Monthly Sales report for the
   month picked there (design §4.1) — exporting happens from the report. */
function openMonthlySalesReport(){
  const mv = (document.getElementById('exportMonth') || {}).value || curMonthStr();
  const y = Number(mv.slice(0, 4)), m = Number(mv.slice(5, 7));
  const lastDay = new Date(y, m, 0).getDate();
  reportTab = 'dashboard';
  reportId = 'monthly';
  reportFilters = {from: mv + '-01', to: mv + '-' + String(lastDay).padStart(2, '0'), branch:'', staff:'', method:''};
  reportNeedsRun = true;
  goView('reports');
}

/* After a sync, re-run the open report (or dashboard) so the numbers are
   the fresh server numbers, not the pre-sync mirror. Called from the
   flush worker in sync.js. */
function onSyncCompleted(){
  if(curView === 'reports' && reportTab === 'audit'){ loadAuditPage(true); return; }
  if(curView === 'reports' && reportId){ reportNeedsRun = true; runReport(); }
  else if(curView === 'dashboard'){ renderDashboard(); }
}

/* ================= Stage 5d — Audit Log viewer ================= */
/* The Reports view's Audit Log tab (design §8). Role gating (AUD-11):
   the tab is hidden from cashiers in renderReports() AND the database
   denies their SELECT — the hiding is not the security.
   Data: direct PostgREST SELECT on audit_logs, shop-scoped,
   occurred_at desc, keyset-paginated 100 rows at a time (the table
   grows without bound). OFFLINE: the viewer is ONLINE-ONLY — audit_logs
   is NOT in the sync pull (SB_TABLES has no audit_logs; the Dexie
   audit_logs store exists but is never populated), so there is no local
   mirror to read. When offline the viewer says so plainly instead of
   showing stale rows as current.
   Graceful degradation: if file 01 has not run yet (no previous_data /
   new_data / occurred_at columns), the full select fails with 400 and
   the viewer retries with the STEP 2 columns only, showing created_at
   as the time and no diff. */

const AUDIT_ACTIONS = [
  'sale.completed',
  'stock.in', 'stock.out', 'stock.adjust', 'stock.transfer',
  'stock.reverse', 'stock.min_stock',
  'refund.requested', 'refund.completed', 'refund.rejected',
  'refund.window_override',
  'order.voided',
  'shop.member.role', 'shop.member.suspend', 'shop.member.reactivate',
  'shop.member.link', 'shop.wipe',
  'auth.login', 'auth.logout', 'auth.registered',
  'auth.password_changed', 'auth.password_reset_requested',
  'product.created', 'product.updated', 'product.deleted',
  'product.price_changed', 'product.imported',
  'expense.created', 'expense.deleted',
  'staff.created', 'staff.deleted',
  'customer.deleted',
  'settings.changed',
  'backup.created', 'backup.restored',
  'sync.outbox_discarded',
  'audit.archived'
];
const AUDIT_PAGE = 100;
let auditState = null; /* {from,to,actor,action,q,rows,cursor,hasMore,loading,error,offline,fallback} */

function auditDefaultFilters(){
  return {from: tzMonthStart(), to: tzToday(), actor: '', action: '', q: ''};
}

function auditActorNames(){
  const names = {};
  (DB.staff || []).forEach(function(m){ if(m.name) names[m.name] = true; });
  if(authSession && authSession.displayName) names[authSession.displayName] = true;
  if(auditState && auditState.rows) auditState.rows.forEach(function(r){ if(r.actor_name) names[r.actor_name] = true; });
  return Object.keys(names).sort();
}

function renderAuditTab(){
  if(!auditState) auditState = Object.assign(auditDefaultFilters(), {rows: [], cursor: null, hasMore: false, loading: false, error: null, offline: false, fallback: false});
  const content = document.getElementById('reportContent');
  if(!content) return;
  const st = auditState;
  const isOwner = activeRole() === 'owner';
  content.innerHTML =
    '<div class="panel" style="margin-bottom:12px"><div class="row wrap" style="gap:10px;align-items:flex-end">' +
    '<div class="field" style="margin:0"><span>' + esc(t('reports.from')) + '</span><input type="date" id="auditFrom" value="' + esc(st.from) + '"></div>' +
    '<div class="field" style="margin:0"><span>' + esc(t('reports.to')) + '</span><input type="date" id="auditTo" value="' + esc(st.to) + '"></div>' +
    '<div class="field" style="margin:0"><span>' + esc(t('audit.user')) + '</span><select id="auditActor" style="width:auto;min-width:150px"><option value="">' + esc(t('audit.allUsers')) + '</option>' +
      auditActorNames().map(function(n){ return '<option value="' + esc(n) + '"' + (st.actor === n ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') + '</select></div>' +
    '<div class="field" style="margin:0"><span>' + esc(t('audit.action')) + '</span><select id="auditAction" style="width:auto;min-width:150px"><option value="">' + esc(t('audit.allActions')) + '</option>' +
      AUDIT_ACTIONS.map(function(a){ return '<option value="' + esc(a) + '"' + (st.action === a ? ' selected' : '') + '>' + esc(a) + '</option>'; }).join('') + '</select></div>' +
    '<div class="field" style="margin:0"><span>' + esc(t('audit.searchRecord')) + '</span><input type="text" id="auditQ" value="' + esc(st.q) + '" placeholder="' + esc(t('audit.searchRecord')) + '" style="min-width:140px"></div>' +
    '</div>' +
    '<div class="row wrap" style="gap:6px;margin-top:12px">' +
    '<button class="btn" type="button" id="auditCsvBtn">' + esc(t('audit.exportCsv')) + '</button>' +
    '<button class="btn" type="button" id="auditXlsxBtn">' + esc(t('audit.exportExcel')) + '</button>' +
    (isOwner ? '<button class="btn danger" type="button" id="auditArchiveBtn">' + esc(t('audit.archive')) + '</button>' : '') +
    '</div>' +
    '<p class="muted" id="auditStale" style="margin:10px 0 0">' + esc(t('dashboard.synced', {time: syncTime()})) + '</p></div>' +
    '<div id="auditTableWrap"></div>' +
    '<div class="row" style="justify-content:center;margin-top:12px"><button class="btn hidden" type="button" id="auditMoreBtn">' + esc(t('audit.loadMore')) + '</button></div>';
  const refetch = function(){
    st.from = document.getElementById('auditFrom').value || tzMonthStart();
    st.to = document.getElementById('auditTo').value || tzToday();
    st.actor = document.getElementById('auditActor').value || '';
    st.action = document.getElementById('auditAction').value || '';
    st.q = (document.getElementById('auditQ').value || '').trim();
    loadAuditPage(true);
  };
  ['auditFrom', 'auditTo', 'auditActor', 'auditAction'].forEach(function(id){
    const el = document.getElementById(id);
    if(el) el.addEventListener('change', refetch);
  });
  const qEl = document.getElementById('auditQ');
  if(qEl) qEl.addEventListener('change', refetch);
  document.getElementById('auditCsvBtn').addEventListener('click', exportAuditCsv);
  document.getElementById('auditXlsxBtn').addEventListener('click', exportAuditExcel);
  const archBtn = document.getElementById('auditArchiveBtn');
  if(archBtn) archBtn.addEventListener('click', startAuditArchive);
  document.getElementById('auditMoreBtn').addEventListener('click', function(){ loadAuditPage(false); });
  loadAuditPage(true);
}

/* Keyset cursor for order occurred_at desc, created_at desc, id desc:
   the next page is every row strictly below the last row in that order.
   In fallback mode (no occurred_at column) the order is created_at desc,
   id desc. Returns the parenthesised PostgREST `or` value. */
function auditCursorValue(cur, fallback){
  if(!cur) return '';
  if(fallback){
    return '(created_at.lt.' + cur.created_at + ',and(created_at.eq.' + cur.created_at + ',id.lt.' + cur.id + '))';
  }
  return '(occurred_at.lt.' + cur.occurred_at + ',and(occurred_at.eq.' + cur.occurred_at + ',created_at.lt.' + cur.created_at + '),and(occurred_at.eq.' + cur.occurred_at + ',created_at.eq.' + cur.created_at + ',id.lt.' + cur.id + '))';
}

function auditFetchUrl(cursor, fallback){
  const st = auditState;
  const fromIso = new Date(st.from + 'T00:00:00').toISOString();
  const toIso = new Date(st.to + 'T23:59:59.999').toISOString();
  const select = fallback
    ? 'id,shop_id,branch_id,actor_id,actor_name,action,entity,entity_id,details,created_at'
    : 'id,shop_id,branch_id,actor_id,actor_name,action,entity,entity_id,previous_data,new_data,details,occurred_at,created_at';
  /* Fallback mode has no occurred_at column: filter on created_at
     (server receipt time) instead — the range is the same month. */
  const timeCol = fallback ? 'created_at' : 'occurred_at';
  let url = SB_URL + '/rest/v1/audit_logs?select=' + encodeURIComponent(select) +
    '&shop_id=eq.' + encodeURIComponent(activeShopId) +
    '&' + timeCol + '=gte.' + encodeURIComponent(fromIso) +
    '&' + timeCol + '=lte.' + encodeURIComponent(toIso);
  if(st.actor) url += '&actor_name=eq.' + encodeURIComponent(st.actor);
  if(st.action) url += '&action=eq.' + encodeURIComponent(st.action);
  if(st.q) url += '&entity_id=ilike.' + encodeURIComponent('*' + st.q + '*');
  url += '&order=' + (fallback ? 'created_at.desc,id.desc' : 'occurred_at.desc,created_at.desc,id.desc');
  if(cursor) url += '&or=' + encodeURIComponent(auditCursorValue(cursor, fallback));
  url += '&limit=' + AUDIT_PAGE;
  return url;
}

function loadAuditPage(reset){
  const st = auditState;
  if(!st || st.loading) return;
  if(!authSession || !activeShopId) return;
  st.loading = true;
  st.error = null; st.offline = false;
  if(reset){ st.rows = []; st.cursor = null; st.hasMore = false; }
  const wrap = document.getElementById('auditTableWrap');
  if(reset && wrap) wrap.innerHTML = '<div class="empty"><p>…</p></div>';
  const attempt = function(fallback){
    return fetch(auditFetchUrl(reset ? null : st.cursor, fallback), { headers: sbHeaders(false) })
      .then(function(r){
        if(r.status === 401){ handleAuthError(401); throw new Error('audit 401'); }
        if(r.status === 403){ handleAuthError(403); const e = new Error('audit 403'); e.status = 403; throw e; }
        if(!r.ok) return r.text().then(function(txt){
          const e = new Error('audit ' + r.status + ' ' + (txt || '').slice(0, 200));
          e.status = r.status; e.body = txt || '';
          throw e;
        });
        return r.json();
      });
  };
  attempt(st.fallback).then(function(rows){
    st.loading = false;
    rows = rows || [];
    st.rows = st.rows.concat(rows);
    st.hasMore = rows.length === AUDIT_PAGE;
    if(rows.length) st.cursor = rows[rows.length - 1];
    renderAuditTable();
  }).catch(function(e){
    /* File 01 not run yet: the full select names columns that do not
       exist (400 PGRST204) — retry once with the STEP 2 columns. */
    if(!st.fallback && e && e.status === 400 && /previous_data|new_data|occurred_at|staff_id/.test(e.body || '')){
      st.fallback = true;
      st.loading = false;
      loadAuditPage(true);
      return;
    }
    st.loading = false;
    if(e && (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(String((e && e.message) || '')))) st.offline = true;
    else st.error = e;
    renderAuditTable();
  });
}

function renderAuditTable(){
  const st = auditState;
  const wrap = document.getElementById('auditTableWrap');
  const moreBtn = document.getElementById('auditMoreBtn');
  const staleEl = document.getElementById('auditStale');
  if(!wrap || !st) return;
  if(staleEl) staleEl.textContent = st.offline ? t('audit.offline') : t('dashboard.synced', {time: syncTime()});
  if(st.offline){
    wrap.innerHTML = '<div class="empty"><h3>' + esc(t('audit.title')) + '</h3><p>' + esc(t('audit.offline')) + '</p></div>';
    if(moreBtn) moreBtn.classList.add('hidden');
    return;
  }
  if(st.error){
    const msg = (st.error && st.error.status === 403) ? t('reports.forbidden') : t('audit.loadFailed');
    wrap.innerHTML = '<div class="empty"><h3>' + esc(t('audit.title')) + '</h3><p>' + esc(msg) + '</p></div>';
    if(moreBtn) moreBtn.classList.add('hidden');
    return;
  }
  if(!st.rows.length){
    wrap.innerHTML = '<div class="empty"><h3>' + esc(t('audit.title')) + '</h3><p>' + esc(t('audit.noRows')) + '</p></div>';
    if(moreBtn) moreBtn.classList.add('hidden');
    return;
  }
  let h = '<div style="overflow-x:auto"><table class="rep-table"><thead><tr>' +
    '<th>' + esc(t('audit.occurred')) + '</th><th>' + esc(t('audit.user')) + '</th><th>' + esc(t('audit.action')) + '</th><th>' + esc(t('audit.record')) + '</th>' +
    '</tr></thead><tbody>';
  st.rows.forEach(function(r){
    const when = r.occurred_at || r.created_at;
    h += '<tr data-audit-row="' + esc(r.id) + '" style="cursor:pointer"><td>' + esc(when ? fmtDate(new Date(when).getTime()) : '') + '</td>' +
      '<td>' + esc(r.actor_name || (r.actor_id ? String(r.actor_id).slice(0, 8) : '')) + '</td>' +
      '<td>' + esc(r.action || '') + '</td>' +
      '<td><strong>' + esc(r.entity_id || '') + '</strong>' + (r.entity ? '<br><small style="color:var(--dim)">' + esc(r.entity) + '</small>' : '') + '</td></tr>';
  });
  wrap.innerHTML = h + '</tbody></table></div>';
  if(moreBtn) moreBtn.classList.toggle('hidden', !st.hasMore);
  wrap.querySelectorAll('[data-audit-row]').forEach(function(tr){
    tr.addEventListener('click', function(){ showAuditDetail(tr.dataset.auditRow); });
  });
}

/* Row detail: previous/new as a readable diff — changed fields only,
   unchanged fields hidden — plus the details context. */
function auditDiffHtml(prev, next){
  const keys = {};
  [prev, next].forEach(function(o){ if(o && typeof o === 'object') Object.keys(o).forEach(function(k){ keys[k] = true; }); });
  const ks = Object.keys(keys);
  if(!ks.length) return '';
  let h = '';
  ks.forEach(function(k){
    const a = prev ? prev[k] : undefined;
    const b = next ? next[k] : undefined;
    if(JSON.stringify(a) === JSON.stringify(b)) return; /* unchanged — hidden */
    const fmt = function(v){ return v === undefined ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); };
    h += '<div class="list-row"><div class="grow"><strong>' + esc(k) + '</strong><small>' + esc(t('audit.previous')) + ': ' + esc(fmt(a)) + '<br>' + esc(t('audit.new')) + ': ' + esc(fmt(b)) + '</small></div></div>';
  });
  return h;
}

function showAuditDetail(id){
  const st = auditState;
  const r = st && st.rows.find(function(x){ return String(x.id) === String(id); });
  if(!r) return;
  const when = r.occurred_at || r.created_at;
  const details = (r.details && typeof r.details === 'object')
    ? Object.keys(r.details).map(function(k){ return '<div class="list-row"><div class="grow"><strong>' + esc(k) + '</strong><small>' + esc(typeof r.details[k] === 'object' ? JSON.stringify(r.details[k]) : String(r.details[k])) + '</small></div></div>'; }).join('')
    : '';
  openModal(
    '<header><h2>' + esc(r.action || t('audit.title')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
    '<p class="muted">' + esc((r.actor_name || '') + (when ? ' · ' + fmtDate(new Date(when).getTime()) : '') + (r.entity ? ' · ' + r.entity + ' ' + (r.entity_id || '') : '')) + '</p>' +
    (r.previous_data || r.new_data ? auditDiffHtml(r.previous_data, r.new_data) : '') +
    (details ? '<h3 style="margin:14px 0 6px">' + esc(t('audit.details')) + '</h3>' + details : '')
  );
}

/* Exports cover the rows LOADED in the viewer (all pages fetched with
   Load more), not the whole table — the viewer never pretends to export
   rows it has not read. */
function auditExportRows(){
  const st = auditState;
  return (st && st.rows) || [];
}
function auditCsvData(rows){
  const labels = [t('audit.occurred'), t('audit.user'), t('audit.action'), t('audit.record'), t('audit.previous'), t('audit.new')];
  const data = rows.map(function(r){
    return [r.occurred_at || r.created_at || '', r.actor_name || r.actor_id || '', r.action || '', (r.entity || '') + ':' + (r.entity_id || ''), r.previous_data ? JSON.stringify(r.previous_data) : '', r.new_data ? JSON.stringify(r.new_data) : ''];
  });
  return {labels: labels, rows: data};
}
function exportAuditCsv(){
  const d = auditCsvData(auditExportRows());
  downloadCsv('audit-log-' + (auditState ? auditState.to : tzToday()) + '.csv', d.labels, d.rows);
  toast(t('orders.exported'));
}
function exportAuditExcel(){
  const d = auditCsvData(auditExportRows());
  const xrows = [d.labels.map(function(l){ return xS(l, 1); })];
  d.rows.forEach(function(r){ xrows.push(r.map(function(v){ return xS(v); })); });
  downloadBlob('audit-log-' + (auditState ? auditState.to : tzToday()) + '.xlsx', buildReportXlsx([{name: 'Audit Log', cols: [{w: 20}, {w: 18}, {w: 24}, {w: 24}, {w: 40}, {w: 40}], rows: xrows}]));
  toast(t('orders.exported'));
}

/* Archive (owner only, retention 5 years — design §7): the button first
   exports every row older than 5 years (created_at, server receipt time
   — occurred_at is client-supplied and backdatable, so the purge cuts
   on created_at), THEN asks for a typed ARCHIVE confirmation, then
   calls archive_audit_logs. The result (rows_deleted) is shown and the
   list reloads, so the surviving audit.archived row appears at the top. */
function startAuditArchive(){
  if(activeRole() !== 'owner') return;
  const btn = document.getElementById('auditArchiveBtn');
  if(btn) btn.disabled = true;
  const before = new Date();
  before.setFullYear(before.getFullYear() - 5);
  const beforeIso = before.toISOString();
  const archiveFetchRows = function(fallback){
    const select = fallback
      ? 'id,shop_id,actor_id,actor_name,action,entity,entity_id,details,created_at'
      : 'id,shop_id,actor_id,actor_name,action,entity,entity_id,previous_data,new_data,details,occurred_at,created_at';
    const base = SB_URL + '/rest/v1/audit_logs?select=' + encodeURIComponent(select) + '&shop_id=eq.' + encodeURIComponent(activeShopId) + '&created_at=lt.' + encodeURIComponent(beforeIso) + '&order=created_at.desc,id.desc';
    return fetchPagedJson(base);
  };
  /* File 01 not run yet: the full select names columns that do not exist
     (400) — retry once with the STEP 2 columns. */
  archiveFetchRows(false).catch(function(e){
    if(e && /sb 400/.test(String((e && e.message) || ''))) return archiveFetchRows(true);
    throw e;
  }).then(function(rows){
    rows = rows || [];
    if(!rows.length){
      if(btn) btn.disabled = false;
      toast(t('audit.noRows'));
      return;
    }
    const d = auditCsvData(rows);
    downloadCsv('audit-archive-' + beforeIso.slice(0, 10) + '.csv', d.labels, d.rows);
    if(btn) btn.disabled = false;
    openModal(
      '<header><h2>' + esc(t('audit.archive')) + '</h2><button class="btn icon-btn" type="button" data-close>✕</button></header>' +
      '<p>' + esc(t('audit.archiveConfirm')) + '</p>' +
      '<p class="muted">' + esc(rows.length + ' · ' + t('audit.occurred') + ' < ' + beforeIso.slice(0, 10)) + '</p>' +
      '<div class="field"><span>ARCHIVE</span><input type="text" id="auditArchiveInput" autocomplete="off"></div>' +
      '<p class="muted hidden" id="auditArchiveErr" style="color:var(--danger)"></p>' +
      '<div class="form-actions"><button class="btn" type="button" data-close>' + esc(t('common.cancel')) + '</button>' +
      '<button class="btn danger" type="button" id="auditArchiveConfirm">' + esc(t('audit.archive')) + '</button></div>'
    );
    document.getElementById('auditArchiveConfirm').addEventListener('click', function(){
      const v = (document.getElementById('auditArchiveInput').value || '').trim();
      if(v !== 'ARCHIVE'){
        const err = document.getElementById('auditArchiveErr');
        if(err){ err.textContent = t('audit.archiveConfirm'); err.classList.remove('hidden'); }
        return;
      }
      sbRpc('archive_audit_logs', {p_shop_id: activeShopId, p_before: beforeIso, p_archived: true}).then(function(res){
        closeModal();
        const deleted = (res && res.rows_deleted) || 0;
        toast(t('audit.archived', {count: deleted}));
        loadAuditPage(true);
      }).catch(function(e){
        const err = document.getElementById('auditArchiveErr');
        if(err){ err.textContent = rpcErrorMessage(e) || t('audit.loadFailed'); err.classList.remove('hidden'); }
      });
    });
  }).catch(function(){
    if(btn) btn.disabled = false;
    toast(t('audit.loadFailed'));
  });
}

/* ================= Offline mirror (§7) ================= */
/* Same chain as the SQL, computed from the local mirror in the DEVICE
   timezone. Pending sales (status Pending/Failed) are never counted.
   COGS here uses today's costPrice (the snapshot lives only on the
   server) — it is an estimate, and the offline dashboard hides profit
   entirely for exactly that reason; the offline report tables show the
   numbers with the same staleness label as the screen. */
function localOrdersInRange(from, to){
  return DB.orders.filter(function(o){
    if(o.status !== 'Completed' && o.status !== 'PartiallyRefunded' && o.status !== 'Refunded') return false;
    const d = tzDateStr(o.createdAt);
    return d >= from && d <= to;
  });
}
function localKept(o){ return (o.total > 0) ? Math.max(0, Math.min(1, netOrderTotal(o) / o.total)) : 0; }
function localCogs(o){
  const kept = localKept(o);
  return round2((o.items || []).reduce(function(s, it){
    const p = prodById(it.productId);
    return s + kept * (p ? p.costPrice * it.quantity : 0);
  }, 0));
}
function localTaxNet(o){ return round2((o.tax || 0) * localKept(o)); }
function localCollected(o){ return round2(netOrderTotal(o) + localTaxNet(o)); }
function localExpensesInRange(from, to){
  return DB.expenses.filter(function(e){ const d = tzDateStr(e.date); return d >= from && d <= to; });
}
function dateSeries(from, to, step){
  const out = [];
  if(step === 'day'){
    let cur = from;
    while(cur <= to){ out.push(cur); const d = new Date(cur + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); cur = d.toISOString().slice(0, 10); }
  } else if(step === 'month'){
    let cur = from.slice(0, 7);
    while(cur <= to.slice(0, 7)){
      out.push(cur);
      const y = Number(cur.slice(0, 4)), m = Number(cur.slice(5, 7));
      cur = (m === 12) ? ((y + 1) + '-01') : (y + '-' + String(m + 1).padStart(2, '0'));
    }
  } else {
    let y = Number(from.slice(0, 4));
    while(y <= Number(to.slice(0, 4))){ out.push(String(y)); y++; }
  }
  return out;
}
function computeReportLocal(def){
  const from = reportFilters.from || tzMonthStart();
  const to = reportFilters.to || tzToday();
  const orders = localOrdersInRange(from, to);
  const expenses = localExpensesInRange(from, to);
  if(def.id === 'daily' || def.id === 'monthly' || def.id === 'yearly'){
    const step = def.id === 'daily' ? 'day' : def.id === 'monthly' ? 'month' : 'year';
    const keyOf = function(d){ return step === 'day' ? d : step === 'month' ? d.slice(0, 7) : d.slice(0, 4); };
    const agg = {};
    orders.forEach(function(o){
      const k = keyOf(tzDateStr(o.createdAt));
      agg[k] = agg[k] || {orders_count:0, net_sales:0, tax_net:0, total_collected:0, refunds_total:0, cogs_net:0};
      const a = agg[k];
      a.orders_count++; a.net_sales = round2(a.net_sales + netOrderTotal(o));
      a.tax_net = round2(a.tax_net + localTaxNet(o));
      a.total_collected = round2(a.total_collected + localCollected(o));
      a.refunds_total = round2(a.refunds_total + (o.refundedTotal || 0));
      a.cogs_net = round2(a.cogs_net + localCogs(o));
    });
    const expAgg = {};
    expenses.forEach(function(e){
      const k = keyOf(tzDateStr(e.date));
      expAgg[k] = round2((expAgg[k] || 0) + (e.amount || 0));
    });
    return dateSeries(from, to, step).map(function(k){
      const a = agg[k] || {orders_count:0, net_sales:0, tax_net:0, total_collected:0, refunds_total:0, cogs_net:0};
      const row = {orders_count: a.orders_count, net_sales: a.net_sales, tax_net: a.tax_net, total_collected: a.total_collected, refunds_total: a.refunds_total, cogs_net: a.cogs_net, gross_profit: round2(a.net_sales - a.cogs_net)};
      if(step === 'day') row.report_date = k;
      if(step === 'month'){ row.report_month = k; row.expenses_total = expAgg[k] || 0; row.net_profit = round2(row.gross_profit - row.expenses_total); }
      if(step === 'year'){ row.report_year = Number(k); row.expenses_total = expAgg[k] || 0; row.net_profit = round2(row.gross_profit - row.expenses_total); }
      return row;
    });
  }
  if(def.id === 'product' || def.id === 'category'){
    const byP = {};
    orders.forEach(function(o){
      const kept = localKept(o);
      (o.items || []).forEach(function(it){
        const p = prodById(it.productId);
        const key = it.productId || it.productName;
        byP[key] = byP[key] || {product_id: key, product_name: it.productName, sku: it.sku || (p ? p.sku : ''), category: p ? p.category : '', qty_sold:0, qty_refunded:0, net_qty:0, net_revenue:0, cogs_net:0};
        const r = byP[key];
        const discShare = (o.subtotal > 0) ? round2((it.lineTotal || 0) * (o.discount || 0) / o.subtotal) : 0;
        r.qty_sold += it.quantity || 0;
        r.qty_refunded += Math.round((it.quantity || 0) * (1 - kept));
        r.net_qty += Math.round((it.quantity || 0) * kept);
        r.net_revenue = round2(r.net_revenue + kept * ((it.lineTotal || 0) - discShare));
        r.cogs_net = round2(r.cogs_net + kept * (p ? p.costPrice * (it.quantity || 0) : 0));
      });
    });
    const rows = Object.keys(byP).map(function(k){
      const r = byP[k];
      r.margin = round2(r.net_revenue - r.cogs_net);
      r.margin_pct = r.net_revenue ? round2(r.margin / r.net_revenue * 100) : null;
      return r;
    }).sort(function(a, b){ return b.net_revenue - a.net_revenue; });
    if(def.id === 'product') return rows;
    const byC = {};
    rows.forEach(function(r){
      byC[r.category] = byC[r.category] || {category: r.category, net_qty:0, net_revenue:0, cogs_net:0, margin:0};
      const c = byC[r.category];
      c.net_qty += r.net_qty; c.net_revenue = round2(c.net_revenue + r.net_revenue);
      c.cogs_net = round2(c.cogs_net + r.cogs_net); c.margin = round2(c.margin + r.margin);
    });
    return Object.keys(byC).map(function(k){
      const c = byC[k];
      c.margin_pct = c.net_revenue ? round2(c.margin / c.net_revenue * 100) : null;
      return c;
    }).sort(function(a, b){ return b.net_revenue - a.net_revenue; });
  }
  if(def.id === 'pl'){
    let gross = 0, prodDisc = 0, subtotal = 0, ordDisc = 0, refunds = 0, net = 0, cogs = 0, tax = 0, collected = 0;
    orders.forEach(function(o){
      (o.items || []).forEach(function(it){ gross = round2(gross + (it.lineTotal || 0) + (it.discount || 0)); prodDisc = round2(prodDisc + (it.discount || 0)); subtotal = round2(subtotal + (it.lineTotal || 0)); });
      ordDisc = round2(ordDisc + (o.discount || 0));
      refunds = round2(refunds + (o.refundedTotal || 0));
      net = round2(net + netOrderTotal(o));
      cogs = round2(cogs + localCogs(o));
      tax = round2(tax + localTaxNet(o));
      collected = round2(collected + localCollected(o));
    });
    const expTotal = round2(expenses.reduce(function(s, e){ return s + (e.amount || 0); }, 0));
    const cats = {};
    expenses.forEach(function(e){ cats[e.category || 'Uncategorized'] = round2((cats[e.category || 'Uncategorized'] || 0) + (e.amount || 0)); });
    const rows = [
      {line_no:1, section:'Revenue', label:'Gross Sales (list price)', amount:gross, is_total:false},
      {line_no:2, section:'Revenue', label:'less: Product Discounts', amount:-prodDisc, is_total:false},
      {line_no:3, section:'Revenue', label:'Goods Charged (subtotal)', amount:subtotal, is_total:false},
      {line_no:4, section:'Revenue', label:'less: Order Discounts', amount:-ordDisc, is_total:false},
      {line_no:5, section:'Revenue', label:'Net Sales before Refunds', amount:round2(subtotal - ordDisc), is_total:false},
      {line_no:6, section:'Revenue', label:'less: Refunds (goods part)', amount:-refunds, is_total:false},
      {line_no:7, section:'Revenue', label:'Net Sales', amount:net, is_total:true},
      {line_no:8, section:'Cost of Goods', label:'less: Cost of Goods Sold', amount:-cogs, is_total:false},
      {line_no:9, section:'Gross Profit', label:'Gross Profit', amount:round2(net - cogs), is_total:true}
    ];
    let n = 10;
    Object.keys(cats).sort().forEach(function(c){ rows.push({line_no:n++, section:'Expenses', label:'  ' + c, amount:-cats[c], is_total:false}); });
    rows.push({line_no:n++, section:'Expenses', label:'Operating Expenses', amount:-expTotal, is_total:true});
    rows.push({line_no:n++, section:'Net Profit', label:'Net Profit', amount:round2(net - cogs - expTotal), is_total:true});
    rows.push({line_no:n++, section:'Memo', label:'Tax Collected (net)', amount:tax, is_total:false});
    rows.push({line_no:n++, section:'Memo', label:'Total Collected', amount:collected, is_total:false});
    return rows;
  }
  if(def.id === 'valuation'){
    return DB.products.map(function(p){
      const st = p.stock || 0, mn = effMinStock(p);
      return {product_id:p.id, product_name:p.name, sku:p.sku || '', category:p.category || '', branch_id:null, branch_name:'—', stock:st, min_stock:mn, unit_cost:p.costPrice || 0, stock_value:round2(st * (p.costPrice || 0)), is_low: st <= mn, is_out: st === 0};
    }).sort(function(a, b){ return a.product_name < b.product_name ? -1 : 1; });
  }
  if(def.id === 'movement'){
    return DB.movements.filter(function(m){
      const d = tzDateStr(m.createdAt);
      return d >= from && d <= to;
    }).sort(function(a, b){ return b.createdAt - a.createdAt; }).map(function(m){
      const p = prodById(m.productId);
      return {id:m.id, product_id:m.productId, product_name:p ? p.name : '—', type:m.type, quantity:m.quantity || 0, previous_stock:m.previousStock, new_stock:m.newStock, reference:m.reference || '', note:m.note || '', staff_name:'—', unit_cost: isCashierRole() ? null : (m.unitCost == null ? null : m.unitCost), created_at: new Date(m.createdAt).toISOString()};
    });
  }
  if(def.id === 'payment'){
    const byM = {};
    PAY_METHODS.forEach(function(m){ byM[m] = {method:m, orders_count:0, charged:0, refunds_total:0, net_collected:0}; });
    orders.forEach(function(o){
      const r = byM[o.paymentMethod] || (byM[o.paymentMethod] = {method:o.paymentMethod, orders_count:0, charged:0, refunds_total:0, net_collected:0});
      r.orders_count++; r.charged = round2(r.charged + netOrderTotal(o));
    });
    (DB.refunds || []).filter(function(r){ return r.status === 'approved' && r.kind === 'refund'; }).forEach(function(r){
      const d = tzDateStr(r.createdAt);
      if(d < from || d > to) return;
      const row = byM[r.refundMethod];
      if(row) row.refunds_total = round2(row.refunds_total + (r.total || 0));
    });
    return PAY_METHODS.map(function(m){
      const r = byM[m];
      r.net_collected = round2(r.charged - r.refunds_total);
      return r;
    });
  }
  if(def.id === 'cashier'){
    const byS = {};
    orders.forEach(function(o){
      const key = o.staffId || o.cashier || '—';
      byS[key] = byS[key] || {staff_id:key, staff_name:o.cashier || '—', role:'', orders_count:0, net_sales:0, total_collected:0, refunds_total:0, net_qty:0};
      const r = byS[key];
      const m = DB.staff.find(function(x){ return x.id === o.staffId; });
      if(m) r.role = m.role || '';
      r.orders_count++; r.net_sales = round2(r.net_sales + netOrderTotal(o));
      r.total_collected = round2(r.total_collected + localCollected(o));
      r.refunds_total = round2(r.refunds_total + (o.refundedTotal || 0));
      r.net_qty += (o.items || []).reduce(function(s, it){ return s + Math.round((it.quantity || 0) * localKept(o)); }, 0);
    });
    return Object.keys(byS).map(function(k){ return byS[k]; }).sort(function(a, b){ return b.net_sales - a.net_sales; });
  }
  if(def.id === 'branch'){
    let ns = 0, cg = 0, tc = 0;
    orders.forEach(function(o){ ns = round2(ns + netOrderTotal(o)); cg = round2(cg + localCogs(o)); tc = round2(tc + localCollected(o)); });
    const exp = round2(expenses.reduce(function(s, e){ return s + (e.amount || 0); }, 0));
    return [{branch_id:null, branch_name:t('reports.allBranches'), orders_count:orders.length, net_sales:ns, cogs_net:cg, gross_profit:round2(ns - cg), expenses_total:exp, net_profit:round2(ns - cg - exp), total_collected:tc}];
  }
  return [];
}
function computeDailyCloseLocal(day){
  const orders = localOrdersInRange(day, day);
  const cashIn = round2(orders.filter(function(o){ return o.paymentMethod === 'Cash'; }).reduce(function(s, o){ return s + netOrderTotal(o); }, 0));
  const cashRef = round2((DB.refunds || []).filter(function(r){ return r.status === 'approved' && r.kind === 'refund' && r.refundMethod === 'Cash' && tzDateStr(r.createdAt) === day; }).reduce(function(s, r){ return s + (r.total || 0); }, 0));
  const cashExp = round2(DB.expenses.filter(function(e){ return e.paymentMethod === 'Cash' && tzDateStr(e.date) === day; }).reduce(function(s, e){ return s + (e.amount || 0); }, 0));
  return {report_date: day, cash_in: cashIn, cash_refunds: cashRef, cash_expenses: cashExp, expected_cash: round2(cashIn - cashRef - cashExp), orders_count: orders.length};
}

/* ================= settings & staff ================= */
