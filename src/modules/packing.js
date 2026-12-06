/**
 * ماژول «بسته‌بندی و ارسال» (مرحله ۶)
 *
 * شامل:
 * - تمام سفارش‌های ارسال‌نشده (حتی روزهای قبل و قدیمی)
 * - گروه‌بندی (data-pkby): تاریخ، مدل محصول، نام مشتری، شهر (با تشخیص خودکار شهر از آدرس)
 * - فیلتر صف (data-pkfl): همه، بسته‌بندی‌نشده، بسته‌بندی‌شده
 * - جستجوی سریع داخل صف بسته‌بندی
 * - تیک بسته‌بندی (data-pk) قفل‌شده با مجوز w.pack
 */

import { esc, can } from '../core/security.js';
import { faNumber, displayJalali, formatToman, normalizePersian } from '../core/jalali.js';
import { ordersMetaRepo, detectCityFromAddress } from '../core/ordersEngine.js';
import { openCameraBarcodeScannerModal } from '../services/barcodeScanner.js';
import { openShippingLabelQrModal } from '../services/qrEncoder.js';
import { showToast } from '../ui/feedback.js';

let pkBy = 'date'; // 'date' | 'product' | 'name' | 'city'
let pkFl = 'all'; // 'all' | 'todo' | 'done'
let pkQuery = '';
const pkOpen = new Map(); // وضعیت باز/بسته هر گروه

function renderPackingView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canPack = can(role, 'w.pack') || can(role, 'packing.update');
  ordersMetaRepo.ensureOrderCodes(state.orders);

  const allUnshipped = state.orders
    .map((o) => ordersMetaRepo.enrichOrder(o))
    .filter((o) => !o.archived && o.ws !== 'cancelled' && o.shipStatus !== 'shipped' && o.shipStatus !== 'hist')
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const packedCount = allUnshipped.filter((o) => o.packed).length;
  const todoCount = allUnshipped.length - packedCount;
  const q = normalizePersian(pkQuery);

  const queue = allUnshipped
    .filter((o) => (pkFl === 'todo' ? !o.packed : pkFl === 'done' ? o.packed : true))
    .filter((o) => {
      if (!q) return true;
      const city = detectCityFromAddress(o.address, o.city);
      return normalizePersian(`${o.oc} ${o.customerName} ${o.product} ${city} ${o.address} ${o.supplier}`).includes(q);
    });

  const groups = new Map();
  for (const o of queue) {
    const detectedCity = detectCityFromAddress(o.address, o.city) || 'شهر نامشخص';
    const key =
      pkBy === 'date'
        ? displayJalali(o.date)
        : pkBy === 'product'
          ? o.product || 'نامشخص'
          : pkBy === 'name'
            ? o.customerName || 'نامشخص'
            : detectedCity;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...o, detectedCity });
  }

  root.innerHTML = `
    <section class="panel stack">
      <div class="panel-header">
        <div>
          <h3>📦 صف بسته‌بندی و ارسال (${faNumber(allUnshipped.length)} سفارش ارسال‌نشده)</h3>
          <p class="muted small">بسته‌بندی‌شده: ${faNumber(packedCount)} · باقی‌مانده: ${faNumber(todoCount)} (شامل همه سفارش‌های ارسال‌نشده حتی قدیمی)</p>
        </div>
        <div class="chip-bar">
          <button type="button" class="chip ${pkFl === 'all' ? 'active' : ''}" data-pkfl="all">همه (${faNumber(allUnshipped.length)})</button>
          <button type="button" class="chip ${pkFl === 'todo' ? 'active' : ''}" data-pkfl="todo">در انتظار بسته‌بندی (${faNumber(todoCount)})</button>
          <button type="button" class="chip ${pkFl === 'done' ? 'active' : ''}" data-pkfl="done">بسته‌بندی‌شده (${faNumber(packedCount)})</button>
        </div>
      </div>

      <div class="toolbar">
        <input type="search" class="input search-grow" id="pk-search" placeholder="جستجو در صف بسته‌بندی (نام، محصول، شهر، کد سفارش)..." value="${esc(pkQuery)}" />
        <button type="button" class="btn btn-sm btn-gold" id="pk-scan-btn">📷 اسکن بارکد / QR</button>
        <div class="chip-bar">
          <button type="button" class="chip ${pkBy === 'date' ? 'active' : ''}" data-pkby="date">📅 تاریخ</button>
          <button type="button" class="chip ${pkBy === 'product' ? 'active' : ''}" data-pkby="product">👞 مدل محصول</button>
          <button type="button" class="chip ${pkBy === 'name' ? 'active' : ''}" data-pkby="name">👤 نام مشتری</button>
          <button type="button" class="chip ${pkBy === 'city' ? 'active' : ''}" data-pkby="city">🏙️ شهر</button>
        </div>
      </div>
    </section>

    ${
      !queue.length
        ? `<section class="panel empty-state"><strong>صف بسته‌بندی با این فیلتر خالی است 🎉</strong><span>همه سفارش‌های این صف رسیدگی شده‌اند.</span></section>`
        : Array.from(groups.entries())
            .map(
              ([label, items], idx) => `
          <details class="panel pk-group" data-pkgroup="${esc(`${pkBy}:${label}`)}" ${pkQuery || (pkOpen.get(`${pkBy}:${label}`) ?? idx === 0) ? 'open' : ''}>
            <summary>
              <h3>${esc(label)}</h3>
              <span class="pill pill-warn">${faNumber(items.length)} مورد</span>
            </summary>
            <div class="card-grid">
              ${items
                .map((o) => {
                  const rem = Math.max(0, (o.amountToman || 0) - (o.deposit || 0));
                  return `<article class="order-card ${o.packed ? 'flagged' : ''}">
                    <div class="order-card-top">
                      <label class="toolbar small fw-bold">
                        <input type="checkbox" data-pk="${esc(o.id)}" ${o.packed ? 'checked' : ''} ${canPack ? '' : 'disabled'} />
                        <span>#${faNumber(o.oc || o.code)} · ${esc(o.customerName)}</span>
                      </label>
                      <span class="pill ${o.packed ? 'pill-ok' : 'pill-warn'}">${o.packed ? 'بسته‌بندی شد ✔' : 'در انتظار'}</span>
                    </div>
                    <div class="small muted">
                      ${esc(o.detectedCity)} · ${esc(o.product)} (${esc(o.color || '—')} / ${esc(o.size || '—')}) · ${displayJalali(o.date)}
                    </div>
                    ${rem > 0 ? `<div class="pill pill-bad">⚠️ مانده تسویه: ${formatToman(rem)}</div>` : ''}
                    <div class="small muted">${esc(o.address || 'آدرس ثبت نشده')}</div>
                    <div class="order-actions">
                      <button type="button" class="btn btn-sm btn-gold" data-pk-barcode="${esc(o.id)}">📮 جزئیات / ثبت بارکد</button>
                      <button type="button" class="btn btn-sm" data-pk-qr="${esc(o.id)}">🏷️ برچسب QR</button>
                    </div>
                  </article>`;
                })
                .join('')}
            </div>
          </details>`
            )
            .join('')
    }
  `;

  root.querySelectorAll('[data-pkgroup] > summary').forEach((summary) => {
    summary.addEventListener('click', () => {
      const group = summary.parentElement;
      pkOpen.set(group.dataset.pkgroup, !group.open);
    });
  });

  root.querySelectorAll('[data-pkby]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkBy = btn.dataset.pkby;
      renderPackingView(root, ctx);
    });
  });

  root.querySelectorAll('[data-pkfl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pkFl = btn.dataset.pkfl;
      renderPackingView(root, ctx);
    });
  });

  root.querySelector('#pk-search')?.addEventListener('input', (e) => {
    pkQuery = e.target.value;
    renderPackingView(root, ctx);
    const next = root.querySelector('#pk-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  root.querySelectorAll('[data-pk]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (!canPack) {
        showToast('مجوز تیک بسته‌بندی (w.pack) برای نقش شما فعال نیست.', 'warn');
        chk.checked = !chk.checked;
        return;
      }
      const id = chk.dataset.pk;
      const isNowPacked = ordersMetaRepo.togglePacked(id);
      ordersMetaRepo.setOm(id, { ws: isNowPacked ? 'transit' : 'review' });
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) {
          target.status = isNowPacked ? 'packing' : 'pending';
          target.updatedAt = Date.now();
        }
      }, isNowPacked ? 'تیک بسته‌بندی سفارش' : 'برداشتن تیک بسته‌بندی سفارش');
      showToast(isNowPacked ? 'سفارش بسته‌بندی‌شده ثبت شد ✔' : 'تیک بسته‌بندی برداشته شد.', 'ok');
    });
  });

  root.querySelector('#pk-scan-btn')?.addEventListener('click', () => {
    openCameraBarcodeScannerModal({
      title: '📷 اسکن بارکد یا کد QR در بسته‌بندی',
      onDetected(code) {
        const all = state.orders.map((o) => ordersMetaRepo.enrichOrder(o));
        const match = all.find(
          (o) =>
            String(o.oc || o.code) === code ||
            String(o.id) === code ||
            String(o.parcel?.barcode || o.barcode || '').includes(code)
        );
        if (match) {
          showToast(`سفارش #${faNumber(match.oc || match.code)} (${match.customerName}) باز شد.`, 'ok');
          ctx.actions.openOrderDetail(match.id);
        } else {
          pkQuery = code;
          renderPackingView(root, ctx);
          showToast(`جستجو برای کد ${code} انجام شد.`, 'info');
        }
      },
    });
  });

  root.querySelectorAll('[data-pk-barcode]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.pkBarcode));
  });

  root.querySelectorAll('[data-pk-qr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const found = allUnshipped.find((o) => o.id === btn.dataset.pkQr);
      if (found) openShippingLabelQrModal(found);
    });
  });
}

export {
  renderPackingView,
};
