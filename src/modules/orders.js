/**
 * ماژول یکپارچه «سفارش‌ها» — امپراطور چرم (مراحل ۲، ۳، ۴، ۵ و ۶)
 *
 * پیاده‌سازی یکپارچه (بدون زنجیره بازنویسی/wrap):
 * - نوار وضعیت کاری (data-wf) با شمارنده زنده
 * - جستجوی #q (نام، تلفن، محصول، آدرس، بارکد، oc، cc)، ماه (#month) و بازه تاریخ
 * - فیلتر پیشرفته (#advbtn): فروشنده، تأمین‌کننده، برچسب نیاز به بررسی، پیگیری دستی، رنگ، سایز، پرداخت، بیعانه و مرتب‌سازی
 * - برچسب‌های فیلتر فعال + شمارنده و جمع مبلغ + منوی ⋯ (اکسل، کپی اکسل، اشتراک، چاپ، بارگذاری فایل، فقط نشان‌شده‌ها)
 * - دو نما (data-vw="c" کارت و data-vw="r" فهرست) با صفحه‌بندی ۴۰تایی «نمایش بیشتر»
 * - کلیک کارت/ردیف (data-id) -> جزئیات یکپارچه؛ کلیک دکمه‌ها و select[data-ws] بدون بازکردن جزئیات
 * - فرم ثبت دستی و ویرایش کامل (با پیش‌پر شدن از سفارش لینکی، کدپستی، تأمین‌کننده چندتایی، حسابداری و تعویض)
 * - ورود اکسل (.xlsx/.csv) با تشخیص تکراری/به‌روزرسانی و برچسب‌زنی خودکار
 */

import { esc, safeUrl, cleanText, uid, can } from '../core/security.js';
import { faNumber, formatToman, parseAmount, normalizePhone, normalizePersian, displayJalali, toJalaliISO, toIntlPhone, toLatinDigits } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { WORK_STATUSES, SHIP_STATUSES, FOLLOWUP_STATUSES, REVIEW_TAGS, ordersMetaRepo, validateOrderInput, autoTagOrder, parseSuppliersList, detectCityFromAddress, computeOrderDelayDays } from '../core/ordersEngine.js';
import { accRepo } from '../core/accountingEngine.js';
import { exportOrdersToCsv, copyOrdersForExcel, shareOrdersSummary, printOrdersReport } from '../services/importExport.js';
import { readSpreadsheetFile, mapRowsToDraftOrders, downloadSampleOrdersTemplate } from '../services/xlsxService.js';
import { listPromoPhotos, copyDataUrlImageToClipboard } from '../services/photoStore.js';
import { openCameraBarcodeScannerModal } from '../services/barcodeScanner.js';
import { MESSENGERS, renderTemplate, buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { attachJalaliPickers, attachTomanFormatter, playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { openOrderDetailModalUnified } from './ordersDetailModal.js';
import { openLinkOrdersModal as openLinkOrdersModalImpl, syncLinkOrderBack } from './ordersLinkModal.js';

const PAGE_SIZE = 40;

const filters = {
  wf: '', // '' | 'review' | 'transit' | 'sent' | 'cancelled'
  shipStatus: '', // '' | 'shipped' | 'suspicious' | 'unshipped' | 'hist'
  query: '',
  month: '',
  dateFrom: '',
  dateTo: '',
  seller: '',
  supplier: '',
  tag: '',
  followup: '',
  color: '',
  size: '',
  payment: '',
  onlyDeposit: false,
  onlyFlagged: false,
  showArchived: false,
  sort: 'newest', // newest | unshipped_first | oldest | amount_desc | name_asc
  viewMode: 'c', // 'c' کارت | 'r' فهرست
  showAdvanced: false,
  showMoreMenu: false,
  limit: PAGE_SIZE,
};

/**
 * اعمال فیلتر از نمای کلی / داشبورد (data-go) پیش از رفتن به تب سفارش‌ها
 */
function applyOrdersFilterFromOverview(preset = {}) {
  filters.wf = preset.wf || '';
  filters.shipStatus = preset.shipStatus || '';
  filters.query = preset.query || '';
  filters.month = preset.month || '';
  filters.dateFrom = preset.dateFrom || '';
  filters.dateTo = preset.dateTo || '';
  filters.seller = preset.seller || '';
  filters.supplier = preset.supplier || '';
  filters.tag = preset.tag || '';
  filters.onlyFlagged = Boolean(preset.onlyFlagged);
  filters.onlyDeposit = Boolean(preset.onlyDeposit);
  filters.showArchived = Boolean(preset.showArchived);
  filters.limit = PAGE_SIZE;
}

function getEnrichedOrders(state) {
  ordersMetaRepo.ensureOrderCodes(state.orders);
  return state.orders.map((o) => ordersMetaRepo.enrichOrder(o));
}

function getFilteredOrders(enriched) {
  const q = normalizePersian(filters.query);
  const filtered = enriched
    .filter((o) => Boolean(o.archived) === filters.showArchived)
    .filter((o) => (!filters.wf ? true : o.ws === filters.wf))
    .filter((o) => (!filters.shipStatus ? true : o.shipStatus === filters.shipStatus))
    .filter((o) => (!filters.month ? true : o.month === filters.month))
    .filter((o) => (!filters.dateFrom ? true : (o.date || '') >= filters.dateFrom))
    .filter((o) => (!filters.dateTo ? true : (o.date || '') <= filters.dateTo))
    .filter((o) => (!filters.seller ? true : o.seller === filters.seller))
    .filter((o) => (!filters.supplier ? true : o.sups.includes(filters.supplier) || o.supplier === filters.supplier))
    .filter((o) => (!filters.tag ? true : o.tags.includes(filters.tag)))
    .filter((o) => (!filters.followup ? true : (o.manualNote?.s || '') === filters.followup))
    .filter((o) => (!filters.color ? true : o.color === filters.color))
    .filter((o) => (!filters.size ? true : String(o.size || '') === filters.size))
    .filter((o) => (!filters.payment ? true : o.paymentMethod === filters.payment))
    .filter((o) => (!filters.onlyDeposit ? true : o.paymentMethod === 'deposit' || Boolean(o.om?.dpo) || ((o.deposit || 0) > 0 && (o.deposit || 0) < o.amountToman)))
    .filter((o) => (!filters.onlyFlagged ? true : Boolean(o.flagged)))
    .filter((o) => {
      if (!q) return true;
      const hay = normalizePersian(
        `${o.oc} ${o.cc} ${o.customerName} ${o.phone} ${o.displayPhone} ${o.city} ${o.address} ${o.product} ${o.parcel?.barcode || o.barcode || ''} ${o.seller} ${o.sups.join(' ')} ${o.manualNote?.t || o.notes || ''}`
      );
      return hay.includes(q);
    });

  filtered.sort((a, b) => {
    if (filters.sort === 'unshipped_first') {
      const aUn = a.shipStatus === 'unshipped' || a.shipStatus === 'suspicious' ? 0 : 1;
      const bUn = b.shipStatus === 'unshipped' || b.shipStatus === 'suspicious' ? 0 : 1;
      if (aUn !== bUn) return aUn - bUn;
      return String(b.date || '').localeCompare(String(a.date || ''));
    }
    if (filters.sort === 'oldest') {
      return String(a.date || '').localeCompare(String(b.date || '')) || (a.oc || 0) - (b.oc || 0);
    }
    if (filters.sort === 'amount_desc') {
      return (b.amountToman || 0) - (a.amountToman || 0);
    }
    if (filters.sort === 'name_asc') {
      return String(a.customerName || '').localeCompare(String(b.customerName || ''), 'fa');
    }
    return String(b.date || '').localeCompare(String(a.date || '')) || (b.oc || 0) - (a.oc || 0);
  });

  return filtered;
}

function getActiveFilterChips() {
  const chips = [];
  if (filters.wf) chips.push({ key: 'wf', label: `وضعیت کاری: ${WORK_STATUSES[filters.wf]?.label || filters.wf}` });
  if (filters.shipStatus) chips.push({ key: 'shipStatus', label: `وضعیت ارسال: ${SHIP_STATUSES[filters.shipStatus]?.label || filters.shipStatus}` });
  if (filters.month) chips.push({ key: 'month', label: `ماه: ${displayJalali(filters.month)}` });
  if (filters.dateFrom) chips.push({ key: 'dateFrom', label: `از: ${displayJalali(filters.dateFrom)}` });
  if (filters.dateTo) chips.push({ key: 'dateTo', label: `تا: ${displayJalali(filters.dateTo)}` });
  if (filters.seller) chips.push({ key: 'seller', label: `فروشنده: ${filters.seller}` });
  if (filters.supplier) chips.push({ key: 'supplier', label: `تأمین‌کننده: ${filters.supplier}` });
  if (filters.tag) chips.push({ key: 'tag', label: `برچسب: ${filters.tag}` });
  if (filters.followup) chips.push({ key: 'followup', label: `پیگیری: ${FOLLOWUP_STATUSES[filters.followup]?.label || filters.followup}` });
  if (filters.color) chips.push({ key: 'color', label: `رنگ: ${filters.color}` });
  if (filters.size) chips.push({ key: 'size', label: `سایز: ${filters.size}` });
  if (filters.payment) chips.push({ key: 'payment', label: `پرداخت: ${PAYMENT_METHODS[filters.payment] || filters.payment}` });
  if (filters.onlyDeposit) chips.push({ key: 'onlyDeposit', label: 'فقط بیعانه' });
  if (filters.onlyFlagged) chips.push({ key: 'onlyFlagged', label: '★ فقط نشان‌شده‌ها' });
  if (filters.showArchived) chips.push({ key: 'showArchived', label: '🗄️ بایگانی‌شده‌ها' });
  return chips;
}

function renderOrdersView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canManual = can(role, 'o.manual') || can(role, 'orders.create');
  const canImport = can(role, 'o.import') || can(role, 'orders.create');
  const canEdit = can(role, 'o.edit') || can(role, 'orders.edit');
  const canFlag = can(role, 'o.flag');
  const canFilter = can(role, 'o.filter');
  const canPayFilter = can(role, 'o.payf');
  const canExport = can(role, 'o.export');
  const canCopy = can(role, 'o.copy');
  const canPrint = can(role, 'o.print');
  const canSms = can(role, 'o.sms') || can(role, 'orders.message');

  const enrichedAll = getEnrichedOrders(state);
  const activePool = enrichedAll.filter((o) => Boolean(o.archived) === filters.showArchived);
  const months = Array.from(new Set(enrichedAll.map((o) => o.month).filter(Boolean))).sort().reverse();
  const list = getFilteredOrders(enrichedAll);
  const visible = list.slice(0, filters.limit);
  const totalAmount = list.reduce((s, o) => s + (o.amountToman || 0), 0);
  const activeChips = getActiveFilterChips();

  root.innerHTML = `
    <section class="panel stack">
      <div class="panel-header">
        <div>
          <h3>🛍️ مدیریت سفارش‌ها (${faNumber(list.length)} مورد)</h3>
          <p class="muted small">جمع مبلغ این نمایش: <strong>${formatToman(totalAmount)}</strong></p>
        </div>
        <div class="toolbar">
          ${canManual ? '<button type="button" class="btn btn-primary btn-sm" id="manualb">＋ سفارش دستی</button>' : ''}
          ${canImport ? '<button type="button" class="btn btn-gold btn-sm" id="ord-import-xlsx-btn">📥 ورود اکسل</button>' : ''}
          ${canSms ? '<button type="button" class="btn btn-sm" id="ord-barcode-queue-btn">📲 صف بارکد</button>' : ''}
          <div class="chip-bar">
            <button type="button" class="chip ${filters.viewMode === 'c' ? 'active' : ''}" data-vw="c" title="نمای کارتی">▦ کارت</button>
            <button type="button" class="chip ${filters.viewMode === 'r' ? 'active' : ''}" data-vw="r" title="نمای فهرستی">☰ فهرست</button>
          </div>
          <button type="button" class="btn btn-sm ${filters.showMoreMenu ? 'btn-primary' : ''}" id="ord-more-btn" aria-label="منوی بیشتر">⋯</button>
        </div>
      </div>

      ${
        filters.showMoreMenu
          ? `<div class="panel pad-sm toolbar">
              ${canExport ? '<button type="button" class="btn btn-sm" id="ord-export-csv-btn">📊 خروجی اکسل (CSV)</button>' : ''}
              ${canCopy ? '<button type="button" class="btn btn-sm" id="ord-copy-excel-btn">📋 کپی برای اکسل</button>' : ''}
              ${canExport ? '<button type="button" class="btn btn-sm" id="ord-share-btn">📤 اشتراک گزارش</button>' : ''}
              ${canPrint ? '<button type="button" class="btn btn-sm" id="ord-print-btn">🖨️ چاپ / PDF</button>' : ''}
              ${canImport ? '<button type="button" class="btn btn-sm" id="ord-load-file-btn">📂 بارگذاری فایل دیگر</button>' : ''}
              <button type="button" class="btn btn-sm ${filters.onlyFlagged ? 'btn-gold' : ''}" id="ord-flag-btn">★ فقط نشان‌شده‌ها</button>
              <button type="button" class="btn btn-sm ${filters.showArchived ? 'btn-primary' : ''}" id="ord-arch-btn">🗄️ بایگانی‌شده‌ها</button>
              ${canSms ? '<button type="button" class="btn btn-sm" id="ord-bulk-msg-btn">💬 ارسال انبوه</button>' : ''}
            </div>`
          : ''
      }

      <!-- نوار وضعیت کاری (data-wf) -->
      <div class="chip-bar" id="ord-wf-bar">
        <button type="button" class="chip ${!filters.wf ? 'active' : ''}" data-wf="">
          همه (${faNumber(activePool.length)})
        </button>
        ${Object.values(WORK_STATUSES)
          .map((w) => {
            const cnt = activePool.filter((o) => o.ws === w.key).length;
            return `<button type="button" class="chip ${filters.wf === w.key ? 'active' : ''}" data-wf="${esc(w.key)}">
              ${esc(w.label)} (${faNumber(cnt)})
            </button>`;
          })
          .join('')}
      </div>

      <!-- جستجو (#q)، ماه (#month) و فیلتر پیشرفته (#advbtn) -->
      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="q"
          placeholder="جستجو با نام، تلفن، محصول، آدرس، بارکد، کد سفارش یا کد مشتری..."
          value="${esc(filters.query)}"
        />
        <select class="select" id="month" aria-label="فیلتر ماه">
          <option value="">همه ماه‌ها</option>
          ${months.map((m) => `<option value="${esc(m)}" ${filters.month === m ? 'selected' : ''}>${displayJalali(m)}</option>`).join('')}
        </select>
        ${
          canFilter
            ? `<button type="button" class="btn btn-sm ${filters.showAdvanced ? 'btn-primary' : ''}" id="advbtn">⚙️ فیلتر پیشرفته</button>`
            : ''
        }
      </div>

      ${
        filters.showAdvanced && canFilter
          ? `<div class="filter-grid">
              <div class="field">
                <label for="f-seller">فروشنده</label>
                <select class="select" id="f-seller">
                  <option value="">همه فروشندگان</option>
                  ${state.lists.sellers.map((s) => `<option value="${esc(s)}" ${filters.seller === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-supplier">تأمین‌کننده</label>
                <select class="select" id="f-supplier">
                  <option value="">همه تأمین‌کنندگان</option>
                  ${state.lists.suppliers.map((s) => `<option value="${esc(s)}" ${filters.supplier === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-tag">نیاز به بررسی (برچسب)</label>
                <select class="select" id="f-tag">
                  <option value="">همه برچسب‌ها</option>
                  ${REVIEW_TAGS.map((t) => `<option value="${esc(t)}" ${filters.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-fup">پیگیری دستی</label>
                <select class="select" id="f-fup">
                  <option value="">همه وضعیت‌ها</option>
                  ${Object.entries(FOLLOWUP_STATUSES)
                    .filter(([k]) => Boolean(k))
                    .map(([k, m]) => `<option value="${esc(k)}" ${filters.followup === k ? 'selected' : ''}>${esc(m.label)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-color">رنگ</label>
                <select class="select" id="f-color">
                  <option value="">همه رنگ‌ها</option>
                  ${state.lists.colors.map((c) => `<option value="${esc(c)}" ${filters.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="f-size">سایز</label>
                <select class="select" id="f-size">
                  <option value="">همه سایزها</option>
                  ${state.lists.sizes.map((sz) => `<option value="${esc(sz)}" ${filters.size === sz ? 'selected' : ''}>${esc(sz)}</option>`).join('')}
                </select>
              </div>
              ${
                canPayFilter
                  ? `<div class="field">
                      <label for="f-payment">روش پرداخت</label>
                      <select class="select" id="f-payment">
                        <option value="">همه روش‌ها</option>
                        ${Object.entries(PAYMENT_METHODS).map(([k, lbl]) => `<option value="${esc(k)}" ${filters.payment === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
                      </select>
                    </div>`
                  : ''
              }
              <div class="field">
                <label for="f-sort">مرتب‌سازی</label>
                <select class="select" id="f-sort">
                  <option value="newest" ${filters.sort === 'newest' ? 'selected' : ''}>جدیدترین</option>
                  <option value="unshipped_first" ${filters.sort === 'unshipped_first' ? 'selected' : ''}>ارسال‌نشده‌ها اول</option>
                  <option value="oldest" ${filters.sort === 'oldest' ? 'selected' : ''}>قدیمی‌ترین</option>
                  <option value="amount_desc" ${filters.sort === 'amount_desc' ? 'selected' : ''}>بیشترین مبلغ</option>
                  <option value="name_asc" ${filters.sort === 'name_asc' ? 'selected' : ''}>نام مشتری (الفبا)</option>
                </select>
              </div>
              <div class="field">
                <label for="f-from">از تاریخ (شمسی)</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="f-from" placeholder="1405/01/01" value="${esc(filters.dateFrom)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="f-from" aria-label="انتخاب تاریخ شروع">📅</button>
                </div>
              </div>
              <div class="field">
                <label for="f-to">تا تاریخ (شمسی)</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="f-to" placeholder="1405/12/29" value="${esc(filters.dateTo)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="f-to" aria-label="انتخاب تاریخ پایان">📅</button>
                </div>
              </div>
              ${
                canPayFilter
                  ? `<div class="field">
                      <label>بیعانه</label>
                      <label class="small"><input type="checkbox" id="f-dep" ${filters.onlyDeposit ? 'checked' : ''} /> فقط سفارش‌های بیعانه‌ای</label>
                    </div>`
                  : ''
              }
            </div>`
          : ''
      }

      ${
        activeChips.length
          ? `<div class="toolbar">
              ${activeChips
                .map((c) => `<button type="button" class="pill pill-info" data-clear-filter="${esc(c.key)}">${esc(c.label)} ✕</button>`)
                .join('')}
              <button type="button" class="btn btn-sm" id="ord-clear-all-filters">پاک‌سازی همه فیلترها</button>
            </div>`
          : ''
      }
    </section>

    <section id="ord-list-area" class="stack">
      ${
        !visible.length
          ? `<div class="panel empty-state">
               <strong>سفارشی با این فیلتر پیدا نشد.</strong>
               <span class="small">فیلترها را پاک کنید یا یک سفارش جدید ثبت نمایید.</span>
             </div>`
          : filters.viewMode === 'c'
            ? `<div class="card-grid">${visible.map((o) => renderOrderCard(o, { canEdit, canFlag, canSms })).join('')}</div>`
            : renderOrdersCompactList(visible, { canEdit, canFlag, canSms })
      }
      ${
        list.length > visible.length
          ? `<div class="toolbar justify-center">
              <button type="button" class="btn btn-primary" id="ord-load-more">
                نمایش بیشتر (${faNumber(visible.length)} از ${faNumber(list.length)})
              </button>
            </div>`
          : ''
      }
    </section>
  `;

  attachJalaliPickers(root);

  // Toolbar bindings
  root.querySelector('#manualb')?.addEventListener('click', () => openOrderFormModal(ctx));
  root.querySelector('#ord-import-xlsx-btn')?.addEventListener('click', () => openExcelImportModal(ctx));
  root.querySelector('#ord-load-file-btn')?.addEventListener('click', () => openExcelImportModal(ctx));
  root.querySelector('#ord-bulk-msg-btn')?.addEventListener('click', () => ctx.actions.openBulkMessaging?.());
  root.querySelector('#ord-barcode-queue-btn')?.addEventListener('click', () => openBarcodeQueueModal(ctx));
  root.querySelector('#ord-more-btn')?.addEventListener('click', () => {
    filters.showMoreMenu = !filters.showMoreMenu;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-export-csv-btn')?.addEventListener('click', () => {
    exportOrdersToCsv(list);
    showToast('فایل اکسل (CSV ایمن) مطابق فیلتر فعلی دانلود شد.', 'ok');
  });
  root.querySelector('#ord-copy-excel-btn')?.addEventListener('click', async () => {
    const ok = await copyOrdersForExcel(list);
    showToast(ok ? 'جدول سفارش‌ها برای چسباندن در اکسل کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
  });
  root.querySelector('#ord-share-btn')?.addEventListener('click', async () => {
    try {
      const res = await shareOrdersSummary(list);
      showToast(res.shared ? 'گزارش به اشتراک گذاشته شد.' : 'گزارش کپی شد و آماده ارسال است.', 'ok');
    } catch {
      showToast('اشتراک‌گذاری لغو شد.', 'warn');
    }
  });
  root.querySelector('#ord-print-btn')?.addEventListener('click', () => printOrdersReport(list));

  root.querySelectorAll('[data-vw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filters.viewMode = btn.dataset.vw === 'r' ? 'r' : 'c';
      renderOrdersView(root, ctx);
    });
  });

  root.querySelectorAll('#ord-wf-bar [data-wf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filters.wf = btn.dataset.wf;
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#advbtn')?.addEventListener('click', () => {
    filters.showAdvanced = !filters.showAdvanced;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-flag-btn')?.addEventListener('click', () => {
    filters.onlyFlagged = !filters.onlyFlagged;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });
  root.querySelector('#ord-arch-btn')?.addEventListener('click', () => {
    filters.showArchived = !filters.showArchived;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  const qInput = root.querySelector('#q');
  qInput?.addEventListener('input', (e) => {
    filters.query = e.target.value;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
    const next = root.querySelector('#q');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  root.querySelector('#month')?.addEventListener('change', (e) => {
    filters.month = e.target.value;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  const bindSelect = (sel, key) => {
    root.querySelector(sel)?.addEventListener('change', (e) => {
      filters[key] = e.target.value;
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  };
  bindSelect('#f-seller', 'seller');
  bindSelect('#f-supplier', 'supplier');
  bindSelect('#f-tag', 'tag');
  bindSelect('#f-fup', 'followup');
  bindSelect('#f-color', 'color');
  bindSelect('#f-size', 'size');
  bindSelect('#f-payment', 'payment');
  bindSelect('#f-sort', 'sort');
  bindSelect('#f-from', 'dateFrom');
  bindSelect('#f-to', 'dateTo');

  root.querySelector('#f-dep')?.addEventListener('change', (e) => {
    filters.onlyDeposit = e.target.checked;
    filters.limit = PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  root.querySelectorAll('[data-clear-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.clearFilter;
      if (k === 'onlyDeposit' || k === 'onlyFlagged' || k === 'showArchived') filters[k] = false;
      else filters[k] = '';
      filters.limit = PAGE_SIZE;
      renderOrdersView(root, ctx);
    });
  });

  root.querySelector('#ord-clear-all-filters')?.addEventListener('click', () => {
    applyOrdersFilterFromOverview({});
    filters.color = '';
    filters.size = '';
    filters.payment = '';
    filters.followup = '';
    renderOrdersView(root, ctx);
  });

  root.querySelector('#ord-load-more')?.addEventListener('click', () => {
    filters.limit += PAGE_SIZE;
    renderOrdersView(root, ctx);
  });

  // رویدادهای کارت‌ها و ردیف‌ها: کلیک روی کارت جزئیات را باز می‌کند، کلیک روی دکمه/select نه!
  const listArea = root.querySelector('#ord-list-area');
  listArea?.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-ws]');
    if (!sel) return;
    e.stopPropagation();
    const id = sel.dataset.ws;
    const nextWs = sel.value;
    ordersMetaRepo.setOm(id, { ws: nextWs });
    ctx.store.update((s) => {
      const t = s.orders.find((x) => x.id === id);
      if (t) {
        if (nextWs === 'cancelled') t.status = 'cancelled';
        else if (nextWs === 'sent') t.status = 'shipped';
        else if (nextWs === 'transit') t.status = 'packing';
        else t.status = 'pending';
        t.updatedAt = Date.now();
        syncLinkOrderBack(s, t);
      }
    }, `تغییر وضعیت کاری سفارش به ${WORK_STATUSES[nextWs]?.label || nextWs}`);
    showToast('وضعیت کاری ذخیره شد.', 'ok');
  });

  listArea?.addEventListener('click', (e) => {
    if (e.target.closest('select, a')) return;

    const btn = e.target.closest('[data-ord-act]');
    if (btn) {
      e.stopPropagation();
      const act = btn.dataset.ordAct;
      const id = btn.dataset.id;
      const raw = ctx.store.getState().orders.find((o) => o.id === id);
      if (!raw) return;
      const enriched = ordersMetaRepo.enrichOrder(raw);
      if (act === 'message') openMessageCenterModal(ctx, { order: enriched });
      else if (act === 'flag') {
        const next = ordersMetaRepo.toggleFlag(id, enriched.flagged);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === id);
          if (t) t.flagged = next;
        });
      }
      return;
    }

    const card = e.target.closest('[data-id]');
    if (card) {
      openOrderDetailModal(ctx, card.dataset.id);
    }
  });
}

function renderOrderCard(o, { canEdit, canFlag, canSms }) {
  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const intlPhone = toIntlPhone(o.displayPhone || o.phone);
  const waUrl = intlPhone ? `https://wa.me/${intlPhone}` : '#';
  const noteText = o.manualNote?.t || o.notes || '';

  return `
    <article class="order-card clickable-row ${o.flagged ? 'flagged' : ''}" data-id="${esc(o.id)}">
      <div class="order-card-top">
        <div>
          <strong>#${faNumber(o.oc || o.code)} · ${esc(o.customerName)}</strong>
          <div class="small muted">
            ${displayJalali(o.date)} · ${esc(o.sups.join(' + ') || o.supplier)} · فروشنده: ${esc(o.seller)}
            ${o.cc ? ` · کد مشتری #${faNumber(o.cc)}` : ''}
          </div>
        </div>
        <div class="toolbar">
          ${
            canFlag
              ? `<button type="button" class="btn btn-sm ${o.flagged ? 'btn-gold' : ''}" data-ord-act="flag" data-id="${esc(o.id)}" title="نشان‌گذاری">${o.flagged ? '★' : '☆'}</button>`
              : ''
          }
          <select class="select" data-ws="${esc(o.id)}" aria-label="وضعیت کاری" ${canEdit ? '' : 'disabled'}>
            ${Object.values(WORK_STATUSES)
              .map((w) => `<option value="${esc(w.key)}" ${o.ws === w.key ? 'selected' : ''}>${esc(w.label)}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      <div class="order-meta">
        <span><strong>محصول:</strong> ${esc(o.product)}</span>
        <span><strong>مبلغ:</strong> ${formatToman(o.amountToman)}</span>
        <span><strong>شهر:</strong> ${esc(o.city || 'نامشخص')}</span>
        <span><strong>ارسال:</strong> <span class="pill pill-${esc(shipMeta.tone)}">${esc(shipMeta.label)}</span></span>
      </div>

      ${
        o.rt === 'x' || o.tags.length
          ? `<div class="toolbar">
              ${o.rt === 'x' ? '<span class="pill pill-bad">🔄 نیاز به تعویض</span>' : ''}
              ${o.tags.map((t) => `<span class="pill pill-warn">${esc(t)}</span>`).join('')}
            </div>`
          : ''
      }

      ${noteText ? `<div class="small muted">📝 ${esc(noteText.slice(0, 90))}</div>` : ''}

      ${
        o.parcel?.barcode
          ? `<div class="toolbar small">
               <span class="pill pill-ok mono ltr">${esc(o.parcel.barcode)}</span>
               <span class="muted">${displayJalali(o.parcel.date)}${o.delay !== null ? ` (${faNumber(o.delay)} روز)` : ''}</span>
             </div>`
          : ''
      }

      <div class="order-actions">
        ${o.displayPhone ? `<a class="btn btn-sm" href="${safeUrl(`tel:${o.displayPhone}`)}">📞 تماس</a>` : ''}
        ${canSms ? `<button type="button" class="btn btn-sm" data-ord-act="message" data-id="${esc(o.id)}">💬 پیام</button>` : ''}
        ${intlPhone && canSms ? `<a class="btn btn-sm btn-gold" href="${safeUrl(waUrl)}" target="_blank" rel="noopener noreferrer">واتساپ</a>` : ''}
      </div>
    </article>
  `;
}

function renderOrdersCompactList(list, { canEdit, canFlag, canSms }) {
  return `
    <div class="panel">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>کد</th>
              <th>مشتری</th>
              <th>محصول</th>
              <th>مبلغ</th>
              <th>وضعیت کاری</th>
              <th>مرسوله</th>
              <th>ارتباط</th>
            </tr>
          </thead>
          <tbody>
            ${list
              .map((o) => {
                const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
                return `<tr class="clickable-row" data-id="${esc(o.id)}">
                  <td>
                    <strong>#${faNumber(o.oc || o.code)}</strong>
                    ${canFlag ? `<button type="button" class="btn btn-sm" data-ord-act="flag" data-id="${esc(o.id)}">${o.flagged ? '★' : '☆'}</button>` : ''}
                    <div class="small muted">${displayJalali(o.date)}</div>
                  </td>
                  <td>
                    ${esc(o.customerName)}
                    <div class="small muted ltr">${esc(o.displayPhone || o.phone)} ${o.cc ? `· #${faNumber(o.cc)}` : ''}</div>
                  </td>
                  <td>
                    ${esc(o.product)}
                    <div class="small muted">${esc(o.sups.join(' + ') || o.supplier)} · ${esc(o.seller)}</div>
                  </td>
                  <td>${formatToman(o.amountToman)}</td>
                  <td>
                    <select class="select" data-ws="${esc(o.id)}" aria-label="وضعیت کاری" ${canEdit ? '' : 'disabled'}>
                      ${Object.values(WORK_STATUSES)
                        .map((w) => `<option value="${esc(w.key)}" ${o.ws === w.key ? 'selected' : ''}>${esc(w.label)}</option>`)
                        .join('')}
                    </select>
                  </td>
                  <td>
                    <span class="pill pill-${esc(shipMeta.tone)}">${esc(shipMeta.label)}</span>
                    <div class="mono small ltr">${esc(o.parcel?.barcode || '—')}</div>
                  </td>
                  <td>
                    <div class="toolbar">
                      ${o.displayPhone ? `<a class="btn btn-sm" href="${safeUrl(`tel:${o.displayPhone}`)}">📞</a>` : ''}
                      ${canSms ? `<button type="button" class="btn btn-sm" data-ord-act="message" data-id="${esc(o.id)}">💬</button>` : ''}
                    </div>
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function openOrderDetailModal(ctx, orderId) {
  openOrderDetailModalUnified(ctx, orderId, {
    onEdit: (id) => openOrderFormModal(ctx, id),
    onMessage: (opts) => openMessageCenterModal(ctx, opts),
  });
}

/**
 * فرم ثبت دستی و ویرایش کامل سفارش (مرحله ۴ + پیش‌پر شدن از سفارش لینکی در مرحله ۷)
 */
function openOrderFormModal(ctx, editId = null, { linkOrder = null } = {}) {
  const state = ctx.store.getState();
  const existingRaw = editId ? state.orders.find((o) => o.id === editId) : null;
  const existing = existingRaw ? ordersMetaRepo.enrichOrder(existingRaw) : null;
  const accFin = existing ? accRepo.getData()?.orderFin?.[existing.id] : null;

  const o = existing || {
    date: toJalaliISO(),
    customerName: linkOrder?.name || '',
    phone: linkOrder?.phone || '',
    city: linkOrder?.city || '',
    postal_code: linkOrder?.postal_code || '',
    address: linkOrder?.address || '',
    product: linkOrder?.product || '',
    color: state.lists.colors[0] || '',
    size: state.lists.sizes[4] || '',
    amountToman: linkOrder?.amount || '',
    deposit: linkOrder?.amount || '',
    paymentMethod: linkOrder ? 'gateway' : 'card',
    seller: linkOrder?.seller || state.lists.sellers[0] || '',
    sups: [state.lists.suppliers[0] || ''],
    rt: '',
    notes: linkOrder ? 'ثبت‌شده از سفارش لینکی' : '',
    accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0 },
  };

  openDialog({
    title: existing
      ? `ویرایش سفارش #${faNumber(existing.oc || existing.code)}`
      : linkOrder
        ? 'تأیید و ثبت سفارش از لینک مشتری'
        : 'ثبت سفارش دستی جدید',
    html: `
      <form id="order-form" class="view-container gap-md">
        <div class="form-grid-2">
          <div class="field">
            <label for="of-date">تاریخ شمسی *</label>
            <div class="toolbar">
              <input class="input ltr flex-1" id="of-date" required value="${esc(o.date)}" />
              <button type="button" class="btn btn-sm" data-jalali-trigger="of-date" aria-label="تقویم شمسی">📅</button>
            </div>
          </div>
          <div class="field">
            <label for="of-name">نام مشتری *</label>
            <input class="input" id="of-name" required value="${esc(o.customerName)}" />
          </div>
          <div class="field">
            <label for="of-phone">شماره موبایل</label>
            <input class="input ltr" id="of-phone" placeholder="0912..." value="${esc(o.displayPhone || o.phone || '')}" />
          </div>
          <div class="field">
            <label for="of-city">شهر</label>
            <input class="input" id="of-city" value="${esc(o.city || '')}" />
          </div>
          <div class="field">
            <label for="of-postal">کدپستی ۱۰ رقمی (اختیاری)</label>
            <input class="input ltr mono" id="of-postal" maxlength="10" value="${esc(o.postal_code || '')}" />
          </div>
          <div class="field">
            <label for="of-product">نام محصول *</label>
            <input class="input" id="of-product" required value="${esc(o.product)}" />
          </div>
        </div>

        <div class="field">
          <label for="of-address">آدرس پستی کامل</label>
          <input class="input" id="of-address" value="${esc(o.address || '')}" />
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="of-amount">مبلغ کل (تومان) *</label>
            <input class="input ltr" id="of-amount" data-toman-input inputmode="numeric" required value="${esc(o.amountToman ?? o.amount ?? '')}" />
          </div>
          <div class="field">
            <label for="of-deposit">دریافتی / بیعانه (تومان)</label>
            <input class="input ltr" id="of-deposit" data-toman-input inputmode="numeric" value="${esc(o.deposit ?? '')}" />
          </div>
          <div class="field">
            <label for="of-payment">روش پرداخت</label>
            <select class="select" id="of-payment">
              ${Object.entries(PAYMENT_METHODS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${o.paymentMethod === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-seller">فروشنده</label>
            <select class="select" id="of-seller">
              ${state.lists.sellers
                .map((s) => `<option value="${esc(s)}" ${o.seller === s ? 'selected' : ''}>${esc(s)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-suppliers">تأمین‌کننده (چندتایی با + یا ویرگول)</label>
            <input class="input" id="of-suppliers" list="of-sup-list" value="${esc((o.sups || [o.supplier]).filter(Boolean).join(' + '))}" />
            <datalist id="of-sup-list">
              ${state.lists.suppliers.map((s) => `<option value="${esc(s)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="field">
            <label for="of-color">رنگ</label>
            <select class="select" id="of-color">
              ${state.lists.colors.map((c) => `<option value="${esc(c)}" ${o.color === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-size">سایز</label>
            <select class="select" id="of-size">
              ${state.lists.sizes.map((sz) => `<option value="${esc(sz)}" ${String(o.size) === sz ? 'selected' : ''}>${esc(sz)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="of-buycost">قیمت خرید کالا (حسابداری · تومان)</label>
            <input class="input ltr" id="of-buycost" data-toman-input inputmode="numeric" value="${esc(accFin?.buy ?? o.accounting?.buyCost ?? 0)}" />
          </div>
          <div class="field">
            <label for="of-shipcost">هزینه ارسال (تومان)</label>
            <input class="input ltr" id="of-shipcost" data-toman-input inputmode="numeric" value="${esc(accFin?.ship ?? o.accounting?.shipCost ?? 85000)}" />
          </div>
          <div class="field">
            <label for="of-barcode">کد رهگیری ۲۴ رقمی (اختیاری)</label>
            <div class="toolbar">
              <input class="input ltr mono flex-1" id="of-barcode" maxlength="30" placeholder="در صورت ارسال‌شده بودن وارد یا اسکن کنید" value="${esc(o.parcel?.barcode || o.barcode || '')}" />
              <button type="button" class="btn btn-sm" id="of-scan-barcode" title="اسکن بارکد با دوربین یا بارکدخوان USB">📷</button>
            </div>
          </div>
          <div class="field">
            <label>تعویض / بیعانه</label>
            <div class="stack">
              <label class="small"><input type="checkbox" id="of-exchange" ${o.rt === 'x' ? 'checked' : ''} /> 🔄 نیاز به تعویض دارد</label>
              <label class="small"><input type="checkbox" id="of-dpo" ${o.om?.dpo ? 'checked' : ''} /> فقط بیعانه (تسویه نشده)</label>
            </div>
          </div>
        </div>

        <div class="field">
          <label for="of-notes">یادداشت</label>
          <textarea class="textarea" id="of-notes">${esc(o.manualNote?.t || o.notes || '')}</textarea>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="of-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary" id="oxSave">${existing ? 'ذخیره تغییرات' : 'ثبت سفارش'}</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);
      attachTomanFormatter(body);
      body.querySelector('#of-cancel')?.addEventListener('click', close);
      body.querySelector('#of-scan-barcode')?.addEventListener('click', () => {
        openCameraBarcodeScannerModal({
          title: '📷 اسکن بارکد برای فرم سفارش',
          onDetected(code) {
            const bcInp = body.querySelector('#of-barcode');
            if (bcInp) bcInp.value = code;
          },
        });
      });

      body.querySelector('#order-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const rawDate = body.querySelector('#of-date').value.trim();
        const customerName = cleanText(body.querySelector('#of-name').value, 80);
        const product = cleanText(body.querySelector('#of-product').value, 140);
        const amount = parseAmount(body.querySelector('#of-amount').value);
        const postalCode = body.querySelector('#of-postal').value.trim();

        const valid = validateOrderInput({ date: rawDate, customerName, product, amount, postalCode });
        if (!valid.ok) {
          showToast(valid.error, 'bad');
          return;
        }

        const depositInput = body.querySelector('#of-deposit').value.trim();
        const deposit = depositInput === '' ? valid.amount : parseAmount(depositInput);
        const sups = parseSuppliersList(body.querySelector('#of-suppliers').value, state.lists.suppliers[0]);
        const address = cleanText(body.querySelector('#of-address').value, 240);
        const city = detectCityFromAddress(address, body.querySelector('#of-city').value);
        const buyCost = parseAmount(body.querySelector('#of-buycost').value);
        const shipCost = parseAmount(body.querySelector('#of-shipcost').value);
        const isExchange = body.querySelector('#of-exchange').checked;
        const isDepositOnly = body.querySelector('#of-dpo').checked;
        const notes = cleanText(body.querySelector('#of-notes').value, 400);
        const barcodeInput = toLatinDigits(body.querySelector('#of-barcode')?.value || '').replace(/\s+/g, '');
        const actor = state.settings.operatorName || 'کاربر';

        const payload = {
          date: valid.normalizedDate,
          customerName,
          phone: normalizePhone(body.querySelector('#of-phone').value),
          city,
          postal_code: valid.postalCode,
          address,
          product,
          color: cleanText(body.querySelector('#of-color').value, 40),
          size: cleanText(body.querySelector('#of-size').value, 24),
          amount: valid.amount,
          amountRial: valid.amount * 10,
          deposit,
          paymentMethod: body.querySelector('#of-payment').value,
          seller: body.querySelector('#of-seller').value,
          supplier: sups[0] || 'نامشخص',
          sups,
          barcode: barcodeInput,
          notes,
          accounting: {
            buyCost,
            shipCost,
            packCost: o.accounting?.packCost ?? 45000,
            otherCost: o.accounting?.otherCost ?? 0,
          },
        };

        let savedOrderId = existing?.id || uid('ord');

        const DIFF_FIELDS = [
          ['customerName', 'نام مشتری'],
          ['phone', 'موبایل'],
          ['city', 'شهر'],
          ['address', 'آدرس'],
          ['product', 'محصول'],
          ['color', 'رنگ'],
          ['size', 'سایز'],
          ['amount', 'مبلغ'],
          ['deposit', 'بیعانه'],
          ['paymentMethod', 'روش پرداخت'],
          ['seller', 'فروشنده'],
          ['supplier', 'تأمین‌کننده'],
          ['date', 'تاریخ'],
          ['barcode', 'بارکد'],
          ['notes', 'یادداشت'],
        ];

        ctx.store.update((s) => {
          if (existing) {
            const target = s.orders.find((x) => x.id === existing.id);
            if (target) {
              const nowTs = Date.now();
              const todayStr = toJalaliISO();
              target.history = Array.isArray(target.history) ? target.history : [];
              for (const [key, label] of DIFF_FIELDS) {
                const prevVal = key === 'barcode' ? (target.parcel?.barcode || target.barcode || '') : (target[key] ?? '');
                const nextVal = payload[key] ?? '';
                if (String(prevVal) !== String(nextVal)) {
                  target.history.unshift({
                    at: nowTs,
                    date: todayStr,
                    by: actor,
                    field: label,
                    from: prevVal === '' ? 'خالی' : String(prevVal),
                    to: nextVal === '' ? 'خالی' : String(nextVal),
                  });
                }
              }
              if (target.history.length > 100) target.history.length = 100;

              Object.assign(target, payload, {
                delay: computeOrderDelayDays(payload.date, target.parcel?.date),
                updatedAt: nowTs,
              });
              if (barcodeInput && (!target.parcel || target.parcel.barcode !== barcodeInput)) {
                target.parcel = {
                  receiver: customerName,
                  city,
                  date: target.parcel?.date || valid.normalizedDate,
                  barcode: barcodeInput,
                };
                target.shipStatus = 'shipped';
                target.status = 'shipped';
                if (!s.parcels.some((p) => p.barcode === barcodeInput)) {
                  s.parcels.unshift({
                    id: uid('prc'),
                    date: valid.normalizedDate,
                    name: customerName,
                    city,
                    barcode: barcodeInput,
                    orderId: target.id,
                    source: 'manual',
                  });
                }
              }
              target.tags = autoTagOrder(target, s.orders);
              ctx.store.ensureCustomerForOrder(target);
              syncLinkOrderBack(s, target);
            }
          } else {
            const hasBc = Boolean(barcodeInput);
            const created = {
              id: savedOrderId,
              code: ctx.store.nextOrderCode(),
              ...payload,
              status: hasBc ? 'shipped' : 'pending',
              shipStatus: hasBc ? 'shipped' : 'unshipped',
              parcel: hasBc ? { receiver: customerName, city, date: valid.normalizedDate, barcode: barcodeInput } : null,
              delay: hasBc ? 0 : null,
              match_reason: hasBc ? 'ثبت دستی بارکد' : '',
              src: linkOrder ? 'link' : 'manual',
              link_id: linkOrder?.id || '',
              barcode: barcodeInput,
              barcodeNotified: false,
              flagged: false,
              archived: false,
              history: [
                {
                  at: Date.now(),
                  date: toJalaliISO(),
                  by: actor,
                  field: 'ایجاد سفارش',
                  from: '—',
                  to: `${product} (${formatToman(valid.amount)})`,
                },
              ],
              tags: linkOrder ? ['لینک'] : [],
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            created.tags = autoTagOrder(created, s.orders);
            s.orders.unshift(created);
            if (hasBc && !s.parcels.some((p) => p.barcode === barcodeInput)) {
              s.parcels.unshift({
                id: uid('prc'),
                date: valid.normalizedDate,
                name: customerName,
                city,
                barcode: barcodeInput,
                orderId: created.id,
                source: 'manual',
              });
            }
            ctx.store.ensureCustomerForOrder(created);

            // اگر از سفارش لینکی بوده: کد acc_code رزروشده در صورت آزاد بودن حفظ شود و رکورد لینکی آپدیت شود
            if (linkOrder) {
              if (linkOrder.acc_code) {
                const reserved = ordersMetaRepo.reserveSpecificOrderCode(created.id, linkOrder.acc_code);
                if (reserved) created.code = reserved;
              }
              const lo = s.linkOrders.find((x) => x.id === linkOrder.id);
              if (lo) {
                lo.status = 'approved';
                lo.order_id = created.id;
                lo.reviewed_by = actor;
                lo.reviewed_at = Date.now();
                syncLinkOrderBack(s, created);
              }
            }
          }
        }, existing ? `ویرایش سفارش #${existing.oc || existing.code}` : `ثبت سفارش جدید برای ${customerName}`);

        ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
        ordersMetaRepo.setOm(savedOrderId, {
          ...(existing ? {} : { ws: 'review' }),
          rt: isExchange ? 'x' : '',
          dpo: isDepositOnly,
        });
        if (notes) ordersMetaRepo.setNote(savedOrderId, { s: ordersMetaRepo.getNote(savedOrderId).s, t: notes });
        ordersMetaRepo.recordEdit(savedOrderId, actor, existing ? 'ویرایش کامل فیلدهای سفارش' : 'ثبت سفارش جدید');

        // همگام‌سازی اعداد مالی با ماژول حسابداری (اگر ماه باز باشد)
        try {
          if (!accRepo.isPeriodClosed(valid.normalizedDate)) {
            accRepo.saveOrderFin(savedOrderId, valid.normalizedDate, { buy: buyCost, ship: shipCost }, { actor });
          }
        } catch {
          // ignore if period closed
        }

        close();
        if (!existing && ctx.store.getState().settings.alerts?.sound !== false) {
          playNotificationChime('order');
        }
        showToast(existing ? 'تغییرات سفارش ذخیره شد.' : 'سفارش جدید با موفقیت ثبت شد.', 'ok');
      });
    },
  });
}

function openLinkOrdersModal(ctx) {
  openLinkOrdersModalImpl(ctx, {
    onApprovePrefill: (linkItem) => openOrderFormModal(ctx, null, { linkOrder: linkItem }),
  });
}

function openMessageCenterModal(ctx, { order = null, phone = '', name = '', templateId = '', extraContext = {} } = {}) {
  const templates = ctx.store.getState().templates;
  const targetPhone = order?.displayPhone || order?.phone || phone;
  const targetName = order?.customerName || name || 'مشتری';

  // انتخاب هوشمند قالب بر اساس وضعیت سفارش (ارسال‌شده / در انتظار / بیعانه / تأخیر)
  let autoTplId = templateId;
  if (!autoTplId && order) {
    if (order.parcel?.barcode || order.barcode) autoTplId = 'tpl_barcode';
    else if (order.paymentMethod === 'deposit' || ((order.deposit || 0) > 0 && (order.deposit || 0) < (order.amountToman || order.amount || 0))) {
      autoTplId = 'tpl_confirm';
    } else autoTplId = 'tpl_waiting';
  }
  const defaultTpl = templates.find((t) => t.id === autoTplId) || templates[0];
  const mergedCtx = {
    ...(order || { name: targetName }),
    code: order?.oc || order?.code || '',
    barcode: order?.parcel?.barcode || order?.barcode || '',
    ...extraContext,
  };
  const initialBody = renderTemplate(defaultTpl?.body || '', mergedCtx);

  openDialog({
    title: `مرکز پیام · ${targetName}`,
    html: `
      <div class="field">
        <label for="mc-tpl">انتخاب قالب آماده (پشتیبانی از {نام} {محصول} {تاریخ} {کد} {بارکد})</label>
        <select class="select" id="mc-tpl">
          ${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === defaultTpl?.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="mc-body">متن پیام (قابل ویرایش)</label>
        <textarea class="textarea" id="mc-body" rows="5">${esc(initialBody)}</textarea>
      </div>
      <div id="mc-promo-area" class="field"></div>
      <div class="msg-grid">
        ${MESSENGERS.map((m) => `<button type="button" class="msg-tile msg-${esc(m.id)}" data-mc-ch="${esc(m.id)}"><span aria-hidden="true">${esc(m.icon)}</span>${esc(m.label)}</button>`).join('')}
        <button type="button" class="msg-tile msg-copy" id="mc-copy"><span aria-hidden="true">📋</span>فقط کپی</button>
      </div>
    `,
    onMount(body) {
      const tplSel = body.querySelector('#mc-tpl');
      const txtEl = body.querySelector('#mc-body');
      const promoArea = body.querySelector('#mc-promo-area');

      listPromoPhotos().then((photos) => {
        if (!promoArea || !photos.length) return;
        promoArea.innerHTML = `
          <label>عکس‌های آماده (کلیک برای کپی در کلیپ‌بورد)</label>
          <div class="photo-grid">
            ${photos
              .slice(0, 6)
              .map(
                (p) => `
              <button type="button" class="photo-thumb" data-mc-promo="${esc(p.id)}">
                <img src="${esc(p.dataUrl)}" alt="${esc(p.title)}" />
                <span class="small">${esc(p.title)}</span>
              </button>`
              )
              .join('')}
          </div>
        `;
        promoArea.querySelectorAll('[data-mc-promo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const p = photos.find((x) => x.id === btn.dataset.mcPromo);
            if (!p) return;
            const ok = await copyDataUrlImageToClipboard(p.dataUrl);
            showToast(ok ? 'عکس آماده کپی شد؛ در پیام‌رسان Paste کنید.' : 'کپی تصویر پشتیبانی نشد.', ok ? 'ok' : 'warn');
          });
        });
      });

      tplSel?.addEventListener('change', () => {
        const found = templates.find((t) => t.id === tplSel.value);
        if (found) txtEl.value = renderTemplate(found.body, mergedCtx);
      });

      body.querySelector('#mc-copy')?.addEventListener('click', async () => {
        await copyToClipboard(txtEl.value);
        showToast('متن پیام کپی شد.', 'ok');
      });

      body.querySelectorAll('[data-mc-ch]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ch = btn.dataset.mcCh;
          await copyToClipboard(txtEl.value);
          const url = buildMessengerUrl(ch, targetPhone, txtEl.value);
          const actor = ctx.store.getState().settings.operatorName || 'اپراتور';
          ctx.store.update((s) => {
            s.messageLog = Array.isArray(s.messageLog) ? s.messageLog : [];
            s.messageLog.unshift({
              id: uid('msg'),
              phone: targetPhone,
              name: targetName,
              channel: ch,
              kind: order && (templateId === 'tpl_barcode' || autoTplId === 'tpl_barcode') ? 'اطلاع‌رسانی بارکد' : 'مرکز پیام',
              text: cleanText(txtEl.value, 400),
              date: toJalaliISO(),
              at: Date.now(),
              by: actor,
            });
            if (s.messageLog.length > 1000) s.messageLog.length = 1000;
            if (order && (templateId === 'tpl_barcode' || autoTplId === 'tpl_barcode')) {
              const target = s.orders.find((x) => x.id === order.id);
              if (target) {
                target.barcodeNotified = true;
                target.barcodeNotifiedAt = Date.now();
                target.barcodeNotifiedBy = actor;
              }
            }
          }, order && (templateId === 'tpl_barcode' || autoTplId === 'tpl_barcode')
            ? `اطلاع‌رسانی بارکد سفارش #${order.oc || order.code}`
            : `ارسال پیام به ${targetName}`);
          window.open(url, '_blank', 'noopener,noreferrer');
          showToast('متن کپی شد و پیام‌رسان باز شد.', 'ok');
        });
      });
    },
  });
}

/**
 * ورود سفارش از اکسل (.xlsx / .csv) با تشخیص جدید / تکراری / به‌روزرسانی و برچسب‌زنی خودکار (مرحله ۵)
 */
function openExcelImportModal(ctx) {
  const state = ctx.store.getState();
  const canDelRow = can(ctx.store.getRoleState(), 'o.importdel');
  let drafts = [];

  const classifyDrafts = (rawDrafts) =>
    rawDrafts.map((d) => {
      const tags = autoTagOrder(d, state.orders);
      const isDup = tags.includes('احتمال تکراری');
      return {
        ...d,
        tags,
        importKind: isDup ? 'duplicate' : 'new',
        approved: !isDup,
      };
    });

  const renderStaging = (body, close) => {
    const area = body.querySelector('#xlsx-staging');
    if (!area) return;
    if (!drafts.length) {
      area.innerHTML = '<p class="muted small">پس از انتخاب فایل اکسل یا CSV، ردیف‌ها با وضعیت جدید/تکراری و برچسب‌های خودکار برای بررسی نمایش داده می‌شوند.</p>';
      return;
    }
    const approvedCount = drafts.filter((d) => d.approved).length;
    const dupCount = drafts.filter((d) => d.importKind === 'duplicate').length;

    area.innerHTML = `
      <div class="toolbar justify-between mb-2">
        <strong>آماده ثبت: ${faNumber(approvedCount)} از ${faNumber(drafts.length)} (احتمال تکراری: ${faNumber(dupCount)})</strong>
        <div class="toolbar">
          <button type="button" class="btn btn-sm" id="imp-only-new">فقط جدیدها</button>
          <button type="button" class="btn btn-sm" id="imp-all-on">تأیید همه</button>
          <button type="button" class="btn btn-primary btn-sm" id="imp-commit">✅ ثبت نهایی (${faNumber(approvedCount)})</button>
        </div>
      </div>
      <div class="scroll-y-md stack">
        ${drafts
          .map(
            (d, idx) => `
          <div class="order-card">
            <div class="order-card-top">
              <label class="small fw-bold">
                <input type="checkbox" data-imp-chk="${idx}" ${d.approved ? 'checked' : ''} />
                ${esc(d.customerName)} · <span class="mono">${esc(d.phone || 'بدون شماره')}</span>
                <span class="pill ${d.importKind === 'duplicate' ? 'pill-warn' : 'pill-ok'}">${d.importKind === 'duplicate' ? 'احتمال تکراری' : 'جدید'}</span>
              </label>
              ${canDelRow ? `<button type="button" class="btn btn-sm btn-danger" data-imp-del="${idx}">رد / حذف</button>` : ''}
            </div>
            <div class="small muted">
              ${esc(d.product)} (${esc(d.color || '—')} / ${esc(d.size || '—')}) · ${esc(d.city || '—')} · ${formatToman(d.amount)}
            </div>
            ${d.tags?.length ? `<div class="toolbar mt-1">${d.tags.map((t) => `<span class="pill pill-warn">${esc(t)}</span>`).join('')}</div>` : ''}
          </div>`
          )
          .join('')}
      </div>
    `;

    area.querySelectorAll('[data-imp-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        drafts[Number(chk.dataset.impChk)].approved = chk.checked;
        renderStaging(body, close);
      });
    });
    area.querySelectorAll('[data-imp-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        drafts.splice(Number(btn.dataset.impDel), 1);
        renderStaging(body, close);
      });
    });
    area.querySelector('#imp-only-new')?.addEventListener('click', () => {
      drafts.forEach((d) => {
        d.approved = d.importKind !== 'duplicate';
      });
      renderStaging(body, close);
    });
    area.querySelector('#imp-all-on')?.addEventListener('click', () => {
      drafts.forEach((d) => {
        d.approved = true;
      });
      renderStaging(body, close);
    });
    area.querySelector('#imp-commit')?.addEventListener('click', () => {
      const selected = drafts.filter((d) => d.approved);
      if (!selected.length) {
        showToast('حداقل یک ردیف را برای ثبت انتخاب کنید.', 'warn');
        return;
      }
      ctx.store.update((s) => {
        for (const d of selected) {
          const sups = parseSuppliersList(d.supplier, s.lists.suppliers[0]);
          const created = {
            id: uid('ord'),
            code: ctx.store.nextOrderCode(),
            date: d.date || toJalaliISO(),
            customerName: d.customerName,
            phone: d.phone,
            city: detectCityFromAddress(d.address, d.city),
            address: d.address || '',
            postal_code: '',
            product: d.product,
            color: d.color || s.lists.colors[0] || '',
            size: d.size || '',
            amount: d.amount || 0,
            amountRial: (d.amount || 0) * 10,
            deposit: d.deposit || 0,
            paymentMethod: 'card',
            seller: d.seller || s.lists.sellers[0] || '',
            supplier: sups[0] || 'نامشخص',
            sups,
            status: d.barcode ? 'shipped' : 'pending',
            shipStatus: d.barcode ? 'shipped' : 'unshipped',
            barcode: d.barcode || '',
            parcel: d.barcode ? { receiver: d.customerName, city: d.city || '', date: d.date || toJalaliISO(), barcode: d.barcode } : null,
            delay: null,
            match_reason: '',
            tags: d.tags || [],
            src: 'excel',
            barcodeNotified: false,
            flagged: false,
            archived: false,
            notes: d.notes || 'ورود از فایل اکسل',
            accounting: { buyCost: 0, shipCost: 85000, packCost: 45000, otherCost: 0 },
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          s.orders.unshift(created);
          ctx.store.ensureCustomerForOrder(created);
        }
      }, `ورود ${selected.length} سفارش از فایل اکسل`);
      ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
      close();
      showToast(`${faNumber(selected.length)} سفارش با موفقیت وارد سامانه شد.`, 'ok');
    });
  };

  openDialog({
    title: '📥 ورود سفارش از فایل اکسل (.xlsx / .csv)',
    html: `
      <div class="stack">
        <p class="small muted">
          فایل اکسل یا CSV سفارش‌ها را انتخاب کنید. سیستم ستون‌های فارسی، تکراری‌ها و برچسب‌های نیاز به بررسی را خودکار تشخیص می‌دهد.
        </p>
        <div class="toolbar">
          <label class="btn btn-primary btn-sm">
            📂 انتخاب فایل اکسل (.xlsx / .csv)
            <input type="file" id="xlsx-file-input" accept=".xlsx,.xls,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-sm" id="xlsx-dl-template">⬇️ دانلود فایل نمونه استاندارد</button>
        </div>
        <div id="xlsx-staging"></div>
      </div>
    `,
    onMount(body, close) {
      renderStaging(body, close);
      body.querySelector('#xlsx-dl-template')?.addEventListener('click', () => {
        downloadSampleOrdersTemplate();
        showToast('فایل نمونه استاندارد دانلود شد.', 'ok');
      });
      body.querySelector('#xlsx-file-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const rows = await readSpreadsheetFile(file);
          const mapped = mapRowsToDraftOrders(rows, {
            seller: state.lists.sellers[0] || '',
            supplier: state.lists.suppliers[0] || '',
            color: state.lists.colors[0] || '',
          });
          drafts = classifyDrafts(mapped);
          showToast(drafts.length ? `${faNumber(drafts.length)} ردیف برای بررسی آماده شد.` : 'ردیف معتبری پیدا نشد.', drafts.length ? 'ok' : 'warn');
          renderStaging(body, close);
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل اکسل', 'bad');
        }
        e.target.value = '';
      });
    },
  });
}

function openBarcodeQueueModal(ctx) {
  const defaultTpl =
    ctx.store.getState().templates.find((t) => t.id === 'tpl_barcode')?.body ||
    'سلام {name} عزیز 🌹\nسفارش شما (#{code}) از «امپراطور چرم» با پست پیشتاز ارسال شد.\nکد رهگیری ۲۴ رقمی:\n{barcode}\nپیگیری آنلاین:\nhttps://tracking.post.ir/?id={barcode}';

  const getEligible = () =>
    getEnrichedOrders(ctx.store.getState()).filter((o) => {
      if (o.archived || o.barcodeNotified || o.barcodeNotifiedAt) return false;
      const digits = toLatinDigits(String(o.parcel?.barcode || o.barcode || '')).replace(/\D/g, '');
      return digits.length === 24;
    });

  let eligible = getEligible();
  let selectedIds = new Set(eligible.map((o) => o.id));
  let channel = 'sms';
  let templateBody = defaultTpl;
  let sendQueue = [];
  let qIdx = 0;

  const markBarcodeNotified = (ord, sentText) => {
    const actor = ctx.store.getState().settings.operatorName || 'اپراتور';
    ctx.store.update((s) => {
      const target = s.orders.find((x) => x.id === ord.id);
      if (target) {
        target.barcodeNotified = true;
        target.barcodeNotifiedAt = Date.now();
        target.barcodeNotifiedBy = actor;
        target.updatedAt = Date.now();
      }
      s.messageLog = Array.isArray(s.messageLog) ? s.messageLog : [];
      s.messageLog.unshift({
        id: uid('msg'),
        phone: ord.displayPhone || ord.phone || '',
        name: ord.customerName || 'مشتری',
        channel,
        kind: 'اطلاع‌رسانی بارکد',
        text: cleanText(sentText, 400),
        date: toJalaliISO(),
        at: Date.now(),
        by: actor,
      });
      if (s.messageLog.length > 1000) s.messageLog.length = 1000;
    }, `اطلاع‌رسانی بارکد سفارش #${ord.oc || ord.code}`);
  };

  const renderQueueBody = (body, close) => {
    if (sendQueue.length > 0) {
      const ord = sendQueue[qIdx];
      const bc = toLatinDigits(String(ord.parcel?.barcode || ord.barcode || '')).replace(/\D/g, '');
      const msg = renderTemplate(templateBody, {
        ...ord,
        code: ord.oc || ord.code || '',
        barcode: bc,
      });
      const url = buildMessengerUrl(channel, ord.displayPhone || ord.phone, msg);
      const pct = Math.round(((qIdx) / sendQueue.length) * 100);

      body.innerHTML = `
        <div class="stack">
          <div class="card">
            <div class="toolbar justify-between">
              <strong>ارسال نوبتی بارکد: سفارش ${faNumber(qIdx + 1)} از ${faNumber(sendQueue.length)}</strong>
              <span class="pill pill-info">${faNumber(sendQueue.length - qIdx)} باقی‌مانده</span>
            </div>
            <progress class="bar-progress ok mt-2" max="100" value="${pct}"></progress>
          </div>
          <div class="card">
            <strong>#${faNumber(ord.oc || ord.code)} · ${esc(ord.customerName)}</strong>
            <div class="small muted ltr mono">${esc(ord.displayPhone || ord.phone || 'بدون شماره')} · بارکد: ${esc(bc)}</div>
            <label class="field mt-2">
              <span>متن پیام آماده ارسال</span>
              <textarea class="textarea" id="bq-step-msg" rows="4">${esc(msg)}</textarea>
            </label>
          </div>
          <div class="toolbar justify-between">
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bq-copy">📋 کپی متن</button>
              <a class="btn btn-primary btn-sm" id="bq-open-ch" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
                🚀 باز کردن در ${esc(MESSENGERS.find((m) => m.id === channel)?.label || channel)}
              </a>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-gold btn-sm" id="bq-mark-next">
                ${qIdx + 1 < sendQueue.length ? '✓ ارسال شد و بعدی' : '✓ ارسال شد و پایان'}
              </button>
              <button type="button" class="btn btn-sm" id="bq-skip">رد کردن</button>
            </div>
          </div>
        </div>
      `;

      body.querySelector('#bq-copy')?.addEventListener('click', async () => {
        const txt = body.querySelector('#bq-step-msg')?.value || msg;
        await copyToClipboard(txt);
        showToast('متن بارکد کپی شد.', 'ok');
      });

      body.querySelector('#bq-skip')?.addEventListener('click', () => {
        if (qIdx + 1 < sendQueue.length) {
          qIdx += 1;
          renderQueueBody(body, close);
        } else {
          sendQueue = [];
          eligible = getEligible();
          selectedIds = new Set(eligible.map((x) => x.id));
          renderQueueBody(body, close);
        }
      });

      body.querySelector('#bq-mark-next')?.addEventListener('click', () => {
        const txt = body.querySelector('#bq-step-msg')?.value || msg;
        markBarcodeNotified(ord, txt);
        if (qIdx + 1 < sendQueue.length) {
          qIdx += 1;
          renderQueueBody(body, close);
        } else {
          showToast(`اطلاع‌رسانی بارکد برای ${faNumber(sendQueue.length)} سفارش ثبت شد 🎉`, 'ok');
          close();
        }
      });
      return;
    }

    body.innerHTML = eligible.length
      ? `<div class="stack">
          <div class="form-grid-2">
            <div class="field">
              <label for="bq-ch">پیام‌رسان / پیامک</label>
              <select class="select" id="bq-ch">
                ${MESSENGERS.map((m) => `<option value="${esc(m.id)}" ${channel === m.id ? 'selected' : ''}>${m.icon} ${esc(m.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>تعداد انتخاب‌شده</label>
              <div class="toolbar">
                <button type="button" class="btn btn-sm" id="bq-sel-all">انتخاب همه (${faNumber(eligible.length)})</button>
                <button type="button" class="btn btn-sm" id="bq-sel-none">لغو همه</button>
                <button type="button" class="btn btn-sm btn-gold" id="bq-scan-btn">📷 اسکن بارکد</button>
              </div>
            </div>
          </div>
          <div class="field">
            <label for="bq-tpl">قالب پیام اطلاع‌رسانی ({name}، {code}، {barcode} و لینک رهگیری پست)</label>
            <textarea class="textarea" id="bq-tpl" rows="4">${esc(templateBody)}</textarea>
          </div>
          <div class="scroll-y-md stack">
            ${eligible
              .map(
                (o) => `<label class="order-card toolbar justify-between">
                  <span>
                    <input type="checkbox" data-bq-chk="${esc(o.id)}" ${selectedIds.has(o.id) ? 'checked' : ''} />
                    <strong>#${faNumber(o.oc || o.code)} · ${esc(o.customerName)}</strong>
                    <div class="small muted mono ltr">${esc(o.displayPhone || o.phone || '—')} · ${esc(o.parcel?.barcode || o.barcode)}</div>
                  </span>
                  <button type="button" class="btn btn-sm" data-bq-single="${esc(o.id)}">تکی</button>
                </label>`
              )
              .join('')}
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn btn-primary" id="bq-start" ${selectedIds.size === 0 ? 'disabled' : ''}>
              🚀 شروع صف اطلاع‌رسانی (${faNumber(selectedIds.size)} سفارش)
            </button>
          </div>
        </div>`
      : '<div class="empty-state"><strong>همه سفارش‌های دارای بارکد ۲۴ رقمی اطلاع‌رسانی شده‌اند ✔</strong></div>';

    body.querySelector('#bq-ch')?.addEventListener('change', (e) => {
      channel = e.target.value;
    });
    body.querySelector('#bq-tpl')?.addEventListener('input', (e) => {
      templateBody = e.target.value;
    });
    body.querySelector('#bq-sel-all')?.addEventListener('click', () => {
      selectedIds = new Set(eligible.map((o) => o.id));
      renderQueueBody(body, close);
    });
    body.querySelector('#bq-sel-none')?.addEventListener('click', () => {
      selectedIds.clear();
      renderQueueBody(body, close);
    });
    body.querySelector('#bq-scan-btn')?.addEventListener('click', () => {
      openCameraBarcodeScannerModal({
        title: '📷 اسکن بارکد برای یافتن در صف',
        onDetected(code) {
          const found = eligible.find((o) => String(o.parcel?.barcode || o.barcode || '').includes(code) || String(o.oc || o.code) === code);
          if (found) {
            sendQueue = [found];
            qIdx = 0;
            renderQueueBody(body, close);
            showToast(`سفارش #${faNumber(found.oc || found.code)} پیدا شد.`, 'ok');
          } else {
            showToast(`سفارشی با کد ${code} در صف ارسال‌نشده‌ها یافت نشد.`, 'warn');
          }
        },
      });
    });
    body.querySelectorAll('[data-bq-chk]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) selectedIds.add(chk.dataset.bqChk);
        else selectedIds.delete(chk.dataset.bqChk);
        const stBtn = body.querySelector('#bq-start');
        if (stBtn) {
          stBtn.disabled = selectedIds.size === 0;
          stBtn.textContent = `🚀 شروع صف اطلاع‌رسانی (${faNumber(selectedIds.size)} سفارش)`;
        }
      });
    });
    body.querySelectorAll('[data-bq-single]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const ord = eligible.find((o) => o.id === btn.dataset.bqSingle);
        if (ord) openMessageCenterModal(ctx, { order: ord, templateId: 'tpl_barcode' });
      });
    });
    body.querySelector('#bq-start')?.addEventListener('click', () => {
      sendQueue = eligible.filter((o) => selectedIds.has(o.id));
      if (!sendQueue.length) return;
      qIdx = 0;
      renderQueueBody(body, close);
    });
  };

  openDialog({
    title: `📲 صف اطلاع‌رسانی نوبتی بارکد ۲۴ رقمی (${faNumber(eligible.length)} مورد)`,
    html: '',
    onMount: (body, close) => renderQueueBody(body, close),
  });
}

export {
  applyOrdersFilterFromOverview,
  renderOrdersView,
  openOrderDetailModal,
  openOrderFormModal,
  openLinkOrdersModal,
  openMessageCenterModal,
  openExcelImportModal,
  openBarcodeQueueModal,
};
