/**
 * ماژول «نمای کلی و تحلیل» (با لینک‌های قابل کلیک data-go به سفارش‌ها با فیلتر آماده)
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, normalizePhone, displayJalali } from '../core/jalali.js';
import { ordersMetaRepo, WORK_STATUSES, SHIP_STATUSES } from '../core/ordersEngine.js';
import { renderBarList } from '../ui/feedback.js';

let rangeFrom = '';
let rangeTo = '';

function countBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const k = keyFn(item) || 'نامشخص';
    map.set(k, (map.get(k) || 0) + 1);
  }
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}

function renderAnalyticsView(root, ctx) {
  const state = ctx.store.getState();
  ordersMetaRepo.ensureOrderCodes(state.orders);
  const orders = state.orders
    .map((o) => ordersMetaRepo.enrichOrder(o))
    .filter((o) => !o.archived)
    .filter((o) => (!rangeFrom ? true : (o.date || '') >= rangeFrom))
    .filter((o) => (!rangeTo ? true : (o.date || '') <= rangeTo));

  const validOrders = orders.filter((o) => o.ws !== 'cancelled');
  const shippedOrders = orders.filter((o) => o.shipStatus === 'shipped' || o.ws === 'sent');
  const unshippedOrders = validOrders.filter((o) => o.shipStatus === 'unshipped');
  const suspiciousOrders = validOrders.filter((o) => o.shipStatus === 'suspicious');
  const shipRate = validOrders.length ? Math.round((shippedOrders.length / validOrders.length) * 100) : 0;
  const grossSales = validOrders.reduce((s, o) => s + (o.amountToman || 0), 0);

  // اثر تماس‌ها بر فروش
  const calledPhones = new Set(state.calls.map((c) => normalizePhone(c.phone)).filter(Boolean));
  const attributedOrders = validOrders.filter((o) => calledPhones.has(normalizePhone(o.phone)));
  const attributedRevenue = attributedOrders.reduce((s, o) => s + (o.amountToman || 0), 0);

  // سهم وضعیت کاری (قابل کلیک -> data-go)
  const wsSummary = Object.entries(WORK_STATUSES).map(([key, meta]) => ({
    key,
    label: meta.label,
    tone: meta.tone,
    count: orders.filter((o) => o.ws === key).length,
  }));

  // فروشندگان (قابل کلیک -> data-go)
  const sellerMap = new Map();
  for (const o of validOrders) {
    const key = o.seller || 'نامشخص';
    sellerMap.set(key, (sellerMap.get(key) || 0) + (o.amountToman || 0));
  }
  const sellerList = Array.from(sellerMap.entries()).sort((a, b) => b[1] - a[1]);
  const maxSeller = sellerList[0]?.[1] || 1;

  // روزهای دارای سفارش ارسال‌نشده (قابل کلیک به همان تاریخ)
  const unshippedByDate = new Map();
  for (const o of unshippedOrders) {
    const d = o.date || 'نامشخص';
    unshippedByDate.set(d, (unshippedByDate.get(d) || 0) + 1);
  }
  const unshippedDays = Array.from(unshippedByDate.entries()).sort((a, b) => a[0].localeCompare(b[0]));

  // روند روزانه (۱۰ روز اخیر)
  const dailyMap = new Map();
  for (const o of validOrders) {
    const d = o.date || 'نامشخص';
    dailyMap.set(d, (dailyMap.get(d) || 0) + 1);
  }
  const dailyRows = Array.from(dailyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 10);
  const maxDaily = Math.max(1, ...dailyRows.map(([, c]) => c));

  const colorBars = countBy(validOrders, (o) => o.color)
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));

  const sizeBars = countBy(validOrders, (o) => o.size)
    .slice(0, 8)
    .map(([label, value]) => ({ label: `سایز ${label}`, value, display: `${faNumber(value)} عدد` }));

  root.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <h3>📊 نمای کلی و تحلیل عملکرد (کلیک روی هر شاخص = فیلتر سفارش‌ها)</h3>
        <div class="toolbar">
          <input class="input ltr w-date" id="an-from" placeholder="از 1405/01/01" value="${esc(rangeFrom)}" />
          <input class="input ltr w-date" id="an-to" placeholder="تا 1405/12/29" value="${esc(rangeTo)}" />
          <button type="button" class="btn btn-sm" id="an-reset">پاک‌سازی بازه</button>
        </div>
      </div>
    </section>

    <section class="kpi-grid">
      <button type="button" class="kpi-card info" data-go="all">
        <span class="kpi-label">فروش ناخالص بازه</span>
        <strong class="kpi-value">${formatToman(grossSales)}</strong>
        <span class="kpi-sub">${faNumber(validOrders.length)} سفارش مؤثر</span>
      </button>
      <button type="button" class="kpi-card ok" data-go="ship:shipped">
        <span class="kpi-label">نرخ ارسال موفق</span>
        <strong class="kpi-value">${faNumber(shipRate)}٪</strong>
        <span class="kpi-sub">${faNumber(shippedOrders.length)} مرسوله ارسال‌شده</span>
      </button>
      <button type="button" class="kpi-card warn" data-go="ship:unshipped">
        <span class="kpi-label">ارسال‌نشده / مشکوک</span>
        <strong class="kpi-value">${faNumber(unshippedOrders.length)} / ${faNumber(suspiciousOrders.length)}</strong>
        <span class="kpi-sub">کلیک برای مشاهده صف ارسال‌نشده</span>
      </button>
      <div class="kpi-card">
        <span class="kpi-label">فروش مرتبط با تماس‌های CRM</span>
        <strong class="kpi-value">${formatToman(attributedRevenue)}</strong>
        <span class="kpi-sub">${faNumber(attributedOrders.length)} سفارش با سابقه تماس</span>
      </div>
    </section>

    <div class="two-col">
      <section class="panel">
        <h3>سهم وضعیت کاری سفارش‌ها</h3>
        <div class="stack">
          ${wsSummary
            .map(
              (item) => `
            <button type="button" class="btn justify-between" data-go="wf:${esc(item.key)}">
              <span>${esc(item.label)}</span>
              <span class="pill pill-${esc(item.tone)}">${faNumber(item.count)} سفارش</span>
            </button>`
            )
            .join('')}
        </div>
        <hr class="divider" />
        <div class="toolbar">
          ${Object.entries(SHIP_STATUSES)
            .map(([k, meta]) => {
              const cnt = orders.filter((o) => o.shipStatus === k).length;
              return `<button type="button" class="btn btn-sm" data-go="ship:${esc(k)}">${esc(meta.label)} (${faNumber(cnt)})</button>`;
            })
            .join('')}
        </div>
      </section>

      <section class="panel">
        <h3>عملکرد فروشندگان (کلیک برای فیلتر سفارش‌ها)</h3>
        <div class="stack">
          ${sellerList
            .map(([seller, amt]) => {
              const pct = Math.max(4, Math.round((amt / maxSeller) * 100));
              return `
            <button type="button" class="order-card" data-go="seller:${esc(seller)}">
              <div class="order-card-top">
                <strong>${esc(seller)}</strong>
                <span class="small">${formatToman(amt)}</span>
              </div>
              <progress class="progress-bar" value="${pct}" max="100"></progress>
            </button>`;
            })
            .join('')}
        </div>
      </section>

      <section class="panel">
        <h3>📆 سفارش‌های روزانه اخیر (کلیک روی روز)</h3>
        <div class="stack">
          ${
            dailyRows.length
              ? dailyRows
                  .map(([day, count]) => {
                    const pct = Math.max(8, Math.round((count / maxDaily) * 100));
                    return `
                  <button type="button" class="order-card" data-go="day:${esc(day)}">
                    <div class="order-card-top">
                      <span>${displayJalali(day)}</span>
                      <span class="pill pill-info">${faNumber(count)} سفارش</span>
                    </div>
                    <progress class="progress-bar" value="${pct}" max="100"></progress>
                  </button>`;
                  })
                  .join('')
              : '<p class="small muted">سفارشی در این بازه نیست.</p>'
          }
        </div>
      </section>

      <section class="panel">
        <h3>⏳ روزهای دارای سفارش ارسال‌نشده</h3>
        <div class="stack">
          ${
            unshippedDays.length
              ? unshippedDays
                  .map(
                    ([day, count]) => `
                <button type="button" class="btn justify-between" data-go="unshipped_day:${esc(day)}">
                  <span>${displayJalali(day)}</span>
                  <span class="pill pill-warn">${faNumber(count)} ارسال‌نشده</span>
                </button>`
                  )
                  .join('')
              : '<p class="small muted">🎉 هیچ روز ارسال‌نشده‌ای باقی نمانده است.</p>'
          }
        </div>
      </section>

      <section class="panel">
        <h3>رنگ‌های پرطرفدار چرم</h3>
        ${renderBarList(colorBars)}
      </section>
      <section class="panel">
        <h3>توزیع سایز سفارش‌ها</h3>
        ${renderBarList(sizeBars)}
      </section>
    </div>
  `;

  root.querySelector('#an-from')?.addEventListener('change', (e) => {
    rangeFrom = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  root.querySelector('#an-to')?.addEventListener('change', (e) => {
    rangeTo = e.target.value.trim();
    renderAnalyticsView(root, ctx);
  });
  root.querySelector('#an-reset')?.addEventListener('click', () => {
    rangeFrom = '';
    rangeTo = '';
    renderAnalyticsView(root, ctx);
  });

  // کلیک روی data-go -> رفتن مستقیم به سفارش‌ها با فیلتر آماده
  root.querySelectorAll('[data-go]').forEach((el) => {
    el.addEventListener('click', () => {
      const target = el.dataset.go || '';
      const base = { dateFrom: rangeFrom, dateTo: rangeTo };
      if (target === 'all') {
        ctx.actions.openOrdersFiltered?.(base);
      } else if (target.startsWith('wf:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, wf: target.slice(3) });
      } else if (target.startsWith('ship:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, shipStatus: target.slice(5) });
      } else if (target.startsWith('seller:')) {
        ctx.actions.openOrdersFiltered?.({ ...base, seller: target.slice(7) });
      } else if (target.startsWith('day:')) {
        const d = target.slice(4);
        ctx.actions.openOrdersFiltered?.({ dateFrom: d, dateTo: d });
      } else if (target.startsWith('unshipped_day:')) {
        const d = target.slice(14);
        ctx.actions.openOrdersFiltered?.({ dateFrom: d, dateTo: d, shipStatus: 'unshipped' });
      }
    });
  });
}

export {
  renderAnalyticsView,
};
