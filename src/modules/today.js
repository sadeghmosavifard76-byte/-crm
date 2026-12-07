/**
 * ماژول «امروز» (میز کار روزانه و هشدارهای فوری)
 */

import { esc } from '../core/security.js';
import { faNumber, formatToman, todayLongPersian, daysUntilJalaliBirthday, displayJalali } from '../core/jalali.js';
import { ORDER_STATUSES } from '../core/store.js';

import { getQuotaSnapshot } from '../services/aiAssistantService.js';

function renderTodayView(root, ctx) {
  const state = ctx.store.getState();
  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshipped = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing');
  const unnotifiedBarcodes = activeOrders.filter((o) => o.barcode && !o.barcodeNotified);
  const openFollowUps = state.calls.filter((c) => !c.followUpDone && (c.followUpDate || c.missed));
  const newLinkOrders = state.linkOrders.filter((l) => l.status === 'new');
  const aiQuota = getQuotaSnapshot(state);
  const aiEnabled = Boolean(state.aiBot?.enabled);
  const upcomingBirthdays = state.customers
    .filter((c) => !c.archived && c.birthday)
    .map((c) => ({ ...c, daysLeft: daysUntilJalaliBirthday(c.birthday) }))
    .filter((c) => c.daysLeft !== null && c.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const totalSales = activeOrders
    .filter((o) => o.status !== 'cancelled')
    .reduce((sum, o) => sum + (Number(o.amount) || 0), 0);

  root.innerHTML = `
    <section class="hero-banner">
      <div class="hero-copy">
        <div class="hero-eyebrow">${esc(todayLongPersian())}</div>
        <h2>سلام ${esc(state.settings.operatorName || 'همکار گرامی')}</h2>
        <p>${faNumber(unshipped.length)} سفارش در صف ارسال · ${faNumber(openFollowUps.length)} پیگیری باز · سهمیه هوش مصنوعی امروز: ${faNumber(aiQuota.remainingToday)} از ${faNumber(aiQuota.dailyLimit)} پیام</p>
      </div>
      <div class="hero-cta-group">
        <button type="button" class="btn btn-gold" data-today-act="new-order">＋ ثبت سفارش جدید</button>
        <button type="button" class="btn btn-hero-glass" data-today-act="go-aibot">🤖 دستیار هوشمند و چت صوتی</button>
      </div>
    </section>

    <section class="quick-actions-bar" aria-label="عملیات سریع روزانه">
      <button type="button" class="qa-tile" data-today-act="import-excel">
        <span class="qa-ic" aria-hidden="true">📥</span>
        <span class="qa-title">ورود اکسل سفارش</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="go-packing">
        <span class="qa-ic" aria-hidden="true">📦</span>
        <span class="qa-title">بسته‌بندی (${faNumber(unshipped.length)})</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="support-chat">
        <span class="qa-ic" aria-hidden="true">🎧</span>
        <span class="qa-title">میز پشتیبانی و AI</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="go-aibot-glass">
        <span class="qa-ic" aria-hidden="true">🪟</span>
        <span class="qa-title">دکمه‌های شیشه‌ای ربات</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="go-aibot-train">
        <span class="qa-ic" aria-hidden="true">🎙️</span>
        <span class="qa-title">آموزش صوتی هوش مصنوعی</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="bulk-msg">
        <span class="qa-ic" aria-hidden="true">💬</span>
        <span class="qa-title">پیام انبوه نوبتی</span>
      </button>
      <button type="button" class="qa-tile" data-today-act="team-tasks">
        <span class="qa-ic" aria-hidden="true">✅</span>
        <span class="qa-title">وظایف تیم (${faNumber((state.teamChat?.tasks || []).filter((t) => !t.done).length)})</span>
      </button>
    </section>

    <section class="kpi-grid">
      <button type="button" class="kpi-card kpi-warn" data-today-act="go-packing">
        <span class="kpi-label">سفارش‌های ارسال‌نشده</span>
        <strong class="kpi-value">${faNumber(unshipped.length)}</strong>
        <span class="kpi-sub">${formatToman(unshipped.reduce((s, o) => s + (o.amount || 0), 0))}</span>
      </button>

      <button type="button" class="kpi-card kpi-info" data-today-act="notify-barcodes">
        <span class="kpi-label">بارکدهای اطلاع‌رسانی‌نشده</span>
        <strong class="kpi-value">${faNumber(unnotifiedBarcodes.length)}</strong>
        <span class="kpi-sub">آماده ارسال پیامک نوبتی</span>
      </button>

      <button type="button" class="kpi-card kpi-bad" data-today-act="go-crm">
        <span class="kpi-label">پیگیری‌ها و تماس‌های باز</span>
        <strong class="kpi-value">${faNumber(openFollowUps.length)}</strong>
        <span class="kpi-sub">نیازمند تماس اپراتور</span>
      </button>

      <button type="button" class="kpi-card kpi-gold" data-today-act="go-aibot">
        <span class="kpi-label">دستیار هوشمند (${aiEnabled ? 'فعال' : 'متوقف'})</span>
        <strong class="kpi-value">${faNumber(aiQuota.remainingToday)} / ${faNumber(aiQuota.dailyLimit)}</strong>
        <span class="kpi-sub">سهمیه باقی‌مانده امروز</span>
      </button>

      <button type="button" class="kpi-card kpi-ok" data-today-act="go-analytics">
        <span class="kpi-label">فروش فعال ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(Math.round(totalSales / 1000000))} میلیون</strong>
        <span class="kpi-sub">${faNumber(activeOrders.length)} سفارش فعال</span>
      </button>
    </section>

    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>📦 سفارش‌های فوری در صف ارسال</h3>
          <button type="button" class="btn btn-sm" data-today-act="go-orders">مشاهده همه</button>
        </div>
        ${
          unshipped.length
            ? `<div class="bar-list">
                ${unshipped
                  .slice(0, 6)
                  .map(
                    (o) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <div>
                        <strong>#${faNumber(o.code)} · ${esc(o.customerName)}</strong>
                        <div class="muted small">${esc(o.product)} (${esc(o.color)} / ${esc(o.size)})</div>
                      </div>
                      <span class="pill pill-${esc(ORDER_STATUSES[o.status]?.tone || 'muted')}">
                        ${esc(ORDER_STATUSES[o.status]?.label || o.status)}
                      </span>
                    </div>
                    <div class="toolbar">
                      <span class="small muted">${esc(o.city)} · ${displayJalali(o.date)}</span>
                      <button type="button" class="btn btn-sm btn-primary" data-today-open-order="${esc(o.id)}">باز کردن سفارش</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<div class="empty-state"><strong>عالی! 🎉</strong><span>همه سفارش‌های فعال ارسال شده‌اند.</span></div>`
        }
      </section>

      <section class="panel">
        <div class="panel-header">
          <h3>🎂 تولدها، لینک سفارش و پیگیری‌های امروز</h3>
          ${
            newLinkOrders.length
              ? `<button type="button" class="btn btn-sm btn-gold" data-today-act="open-links">🔗 ${faNumber(newLinkOrders.length)} سفارش لینک جدید</button>`
              : ''
          }
        </div>

        <div>
          <h4 class="small muted mb-2">تولد مشتریان تا ۷ روز آینده</h4>
          ${
            upcomingBirthdays.length
              ? upcomingBirthdays
                  .map(
                    (c) => `
                <div class="order-card mb-2">
                  <div class="order-card-top">
                    <div>
                      <strong>🎂 ${esc(c.name)}</strong>
                      <div class="small muted">${c.daysLeft === 0 ? 'امروز تولد مشتری است!' : `${faNumber(c.daysLeft)} روز دیگر`} · ${esc(c.phone)}</div>
                    </div>
                    <button type="button" class="btn btn-sm" data-today-bday="${esc(c.id)}">ارسال تبریک</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تولدی در ۷ روز آینده ثبت نشده است.</p>'
          }
        </div>

        <hr class="divider" />

        <div>
          <h4 class="small muted mb-2">صف تماس و پیگیری اپراتور</h4>
          ${
            openFollowUps.length
              ? openFollowUps
                  .slice(0, 5)
                  .map(
                    (call) => `
                <div class="order-card mb-2">
                  <div class="order-card-top">
                    <div>
                      <strong>☎️ ${esc(call.customerName)}</strong>
                      <div class="small muted">${esc(call.topic)} · ${esc(call.summary || call.result)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-today-done-call="${esc(call.id)}">✔ انجام شد</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">پیگیری تماس باز ندارید.</p>'
          }
        </div>
      </section>
    </div>
  `;

  root.querySelectorAll('[data-today-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.todayAct;
      if (act === 'new-order') ctx.actions.openOrderForm();
      else if (act === 'import-excel') ctx.actions.openExcelImport?.();
      else if (act === 'bulk-msg') ctx.actions.openBulkMessaging?.();
      else if (act === 'support-chat') ctx.actions.openSupportChat?.();
      else if (act === 'team-tasks') ctx.actions.openTeamTasks?.();
      else if (act === 'go-packing') ctx.navigate('packing');
      else if (act === 'go-parcels') ctx.navigate('parcels');
      else if (act === 'go-orders') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({}) : ctx.navigate('orders');
      else if (act === 'go-unshipped') ctx.actions.openOrdersFiltered ? ctx.actions.openOrdersFiltered({ shipStatus: 'unshipped' }) : ctx.navigate('orders');
      else if (act === 'go-crm') ctx.navigate('crm');
      else if (act === 'go-aibot') ctx.actions.openAiBot ? ctx.actions.openAiBot('chat') : ctx.navigate('aibot');
      else if (act === 'go-aibot-glass') ctx.actions.openAiBot ? ctx.actions.openAiBot('glass') : ctx.navigate('aibot');
      else if (act === 'go-aibot-train') ctx.actions.openAiBot ? ctx.actions.openAiBot('training') : ctx.navigate('aibot');
      else if (act === 'go-analytics') ctx.navigate('analytics');
      else if (act === 'open-links') ctx.actions.openLinkOrdersModal();
      else if (act === 'notify-barcodes') ctx.actions.openBarcodeQueue();
    });
  });

  root.querySelectorAll('[data-today-open-order]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.todayOpenOrder));
  });

  root.querySelectorAll('[data-today-bday]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cus = state.customers.find((c) => c.id === btn.dataset.todayBday);
      if (cus) ctx.actions.openMessageCenter({ phone: cus.phone, name: cus.name, templateId: 'tpl_birthday' });
    });
  });

  root.querySelectorAll('[data-today-done-call]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.todayDoneCall;
      ctx.store.update((s) => {
        const item = s.calls.find((c) => c.id === id);
        if (item) item.followUpDone = true;
      }, 'تکمیل پیگیری تماس از صفحه امروز');
      ctx.toast('پیگیری تماس انجام‌شده ثبت شد.', 'ok');
    });
  });
}

export {
  renderTodayView,
};
