/**
 * ماژول «مشتریان، تولدها، باشگاه، آمار فروش، گزارش، یادداشت‌ها و آمار تماس‌ها» (بخش‌های ۵، ۷، ۱۰، ۱۲، ۱۴)
 *
 * شامل:
 * - ۴ کارت میان‌بر صف تماس بالای صفحه (کلیک = پرش مستقیم به همان دسته در میز کار اپراتور)
 * - ۷ زیرتب کامل: مشتریان · تولدها · باشگاه · آمار فروش · گزارش · یادداشت‌ها · آمار تماس‌ها
 * - جستجوی با تأخیر ۲۰۰ms با حفظ مکان‌نما (پشتیبانی از «مشتری ۱۰۰۱»، «کد ۱۰۰۱»، «سفارش ۱۰۰۱»، نام، تلفن، شهر، محصول)
 * - ۱۵ فیلتر سگمنت خودکار، ۵ نوع مرتب‌سازی، بازه تاریخ آخرین خرید، صفحه‌بندی ۶۰تایی + نمایش بیشتر
 * - دکمه «یادآوری فردا برای همه» هنگام فعال بودن فیلتر در خطر ریزش
 */

import { esc, cleanText, uid, hasPermission } from '../core/security.js';
import { faNumber, formatToman, normalizePersian, toLatinDigits, toJalaliISO, displayJalali } from '../core/jalali.js';
import { crmRepo, buildAllCustomerProfiles, buildDailyCallQueue, toCanonicalPhone, parseBirthdayInput, addDaysToJalali, exportCrm18Csv, OM_PAYMENT_LABELS } from '../core/crmEngine.js';
import { attachJalaliPickers } from '../ui/jalaliPicker.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';
import { renderCallAnalyticsPanels, bindCallAnalyticsEvents } from './crm.js';

const ui = {
  subTab: 'list', // 'list' | 'birthdays' | 'club' | 'sales' | 'report' | 'notes' | 'calls'
  query: '',
  segment: 'all',
  sortBy: 'latest', // 'latest' | 'net' | 'points' | 'orders' | 'name'
  dateFrom: '',
  dateTo: '',
  limit: 60,
  clubTier: 'all',
  clubLimit: 60,
};

let searchTimer = null;

const SEGMENT_CHIPS = [
  { key: 'all', label: 'همه' },
  { key: 'buyer', label: 'خریدار' },
  { key: 'dormant', label: '🕰️ خریدار قدیمی (مدتی نیامده)' },
  { key: 'Gold', label: 'Gold' },
  { key: 'Pro', label: 'Pro' },
  { key: 'VIP', label: 'VIP' },
  { key: 'big_spender', label: 'پرخرید' },
  { key: 'loyal', label: 'وفادار' },
  { key: 'churn', label: 'در خطر ریزش' },
  { key: 'new', label: 'جدید' },
  { key: 'ret_ex', label: 'مرجوعی/تعویض' },
  { key: 'sales_lead', label: 'سرنخ فروش' },
  { key: 'questionnaire', label: 'پرسشنامه' },
  { key: 'referred', label: 'معرفی‌شده' },
  { key: 'contact', label: 'مخاطب (غیرخریدار)' },
  { key: 'phone_lead', label: 'سرنخ (فقط شماره)' },
];

function isPrivateAccessAllowed(store) {
  const state = store.getState();
  const role = store.getRoleState();
  if (role.isAdmin) return true;
  const activeUser = (state.users || []).find(
    (u) => normalizePersian(u.name) === normalizePersian(state.settings.operatorName)
  );
  if (activeUser && activeUser.canViewPrivate === false) return false;
  return hasPermission(role, 'customers.view');
}

function matchesSearch(p, rawQuery) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return true;
  const latin = toLatinDigits(trimmed);

  // جستجوی کد مشتری («مشتری 1001» یا «کد 1001»)
  const custCodeMatch = latin.match(/(?:مشتری|کد)\s*#?(\d{4,})/);
  if (custCodeMatch) return String(p.code) === custCodeMatch[1];

  // جستجوی کد سفارش («سفارش 1001»)
  const ordCodeMatch = latin.match(/سفارش\s*#?(\d{4,})/);
  if (ordCodeMatch) return p.orders.some((o) => String(o.stableCode) === ordCodeMatch[1]);

  // عدد ۴ رقمی خالی = هم کد مشتری هم کد سفارش و هم بخشی از شماره
  if (/^\d{4}$/.test(latin)) {
    if (String(p.code) === latin) return true;
    if (p.orders.some((o) => String(o.stableCode) === latin)) return true;
  }

  const q = normalizePersian(trimmed);
  const hay = normalizePersian(
    `${p.name} ${p.displayPhone} ${p.phone} ${p.city} ${p.instagram} ${p.lastOrderDate} ${p.orders
      .map((o) => o.product)
      .join(' ')}`
  );
  return hay.includes(q);
}

function matchesSegment(p, seg) {
  if (seg === 'all') return !p.isPhoneOnlyLead;
  if (seg === 'buyer') return p.isBuyer;
  if (seg === 'dormant') return Boolean(p.isDormantBuyer);
  if (seg === 'Gold' || seg === 'Pro' || seg === 'VIP') return p.isBuyer && p.tier === seg;
  return p.tags.some((t) => t.key === seg);
}

function renderCustomersView(root, ctx) {
  if (!isPrivateAccessAllowed(ctx.store)) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به اطلاعات خصوصی مشتریان محدود است</strong>
        <p class="small muted">مدیر سیستم دسترسی «اطلاعات خصوصی (مشتریان، CRM و حسابداری)» را برای کاربر فعلی غیرفعال کرده است.</p>
      </section>
    `;
    return;
  }

  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canEdit = hasPermission(role, 'customers.edit');
  const canExportCsv = role.isAdmin || hasPermission(role, 'crm.export_csv') || hasPermission(role, 'customers.view');

  const allProfiles = buildAllCustomerProfiles(state);
  const queue = buildDailyCallQueue(allProfiles);

  const shortcutBar = `
    <section class="kpi-grid">
      <button type="button" class="kpi-card gold-bar" data-jump-queue="birthday">
        <span class="kpi-label">🎂 تولد ۷ روز آینده</span>
        <strong class="kpi-value">${faNumber(queue.birthday.length)}</strong>
        <span class="kpi-sub">کلیک برای صف تماس تولد</span>
      </button>
      <button type="button" class="kpi-card warn" data-jump-queue="reminder">
        <span class="kpi-label">🔔 پیگیری امروز</span>
        <strong class="kpi-value">${faNumber(queue.reminder.length)}</strong>
        <span class="kpi-sub">یادآوری‌های سررسید و عقب‌افتاده</span>
      </button>
      <button type="button" class="kpi-card bad" data-jump-queue="churn">
        <span class="kpi-label">⚠️ در خطر ریزش</span>
        <strong class="kpi-value">${faNumber(queue.churn.length)}</strong>
        <span class="kpi-sub">مرتب بر اساس بیشترین فروش</span>
      </button>
      <button type="button" class="kpi-card info" data-jump-queue="unshipped">
        <span class="kpi-label">📦 ارسال‌نشده بدون پیگیری</span>
        <strong class="kpi-value">${faNumber(queue.unshipped.length)}</strong>
        <span class="kpi-sub">۷ روز+ بدون یادداشت و تماس</span>
      </button>
    </section>
  `;

  const subTabsBar = `
    <div class="chip-bar" id="cus-subtabs">
      <button type="button" class="chip ${ui.subTab === 'list' ? 'active' : ''}" data-csub="list">👥 مشتریان</button>
      <button type="button" class="chip ${ui.subTab === 'birthdays' ? 'active' : ''}" data-csub="birthdays">🎂 تولدها</button>
      <button type="button" class="chip ${ui.subTab === 'club' ? 'active' : ''}" data-csub="club">🏅 باشگاه</button>
      <button type="button" class="chip ${ui.subTab === 'sales' ? 'active' : ''}" data-csub="sales">💰 آمار فروش</button>
      <button type="button" class="chip ${ui.subTab === 'report' ? 'active' : ''}" data-csub="report">📊 گزارش</button>
      <button type="button" class="chip ${ui.subTab === 'notes' ? 'active' : ''}" data-csub="notes">📝 یادداشت‌ها</button>
      <button type="button" class="chip ${ui.subTab === 'calls' ? 'active' : ''}" data-csub="calls">📞 آمار تماس‌ها</button>
    </div>
  `;

  let bodyHtml = '';
  let callStatsReport = null;
  if (ui.subTab === 'list') bodyHtml = renderListTab(allProfiles, canEdit, canExportCsv, state);
  else if (ui.subTab === 'birthdays') bodyHtml = renderBirthdaysTab(allProfiles);
  else if (ui.subTab === 'club') bodyHtml = renderClubTab(allProfiles);
  else if (ui.subTab === 'sales') bodyHtml = renderSalesTab(allProfiles);
  else if (ui.subTab === 'report') bodyHtml = renderReportTab(allProfiles);
  else if (ui.subTab === 'notes') bodyHtml = renderNotesTab(allProfiles);
  else {
    const out = renderCallStatsTab(state, allProfiles, role, ctx.store.isMoneyMasked());
    bodyHtml = out.html;
    callStatsReport = out.report;
  }

  root.innerHTML = `
    ${shortcutBar}
    <section class="panel">
      ${subTabsBar}
    </section>
    ${bodyHtml}
  `;

  // پرش به صف تماس در CRM
  root.querySelectorAll('[data-jump-queue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.actions.openCrmQueueBucket?.(btn.dataset.jumpQueue);
    });
  });

  // تغییر زیرتب
  root.querySelectorAll('[data-csub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.subTab = btn.dataset.csub;
      renderCustomersView(root, ctx);
    });
  });

  // باز کردن پروفایل بزرگ مشتری
  root.querySelectorAll('[data-open-profile]').forEach((el) => {
    el.addEventListener('click', () => {
      ctx.actions.openCustomerProfile?.(el.dataset.openProfile);
    });
  });

  bindSubTabEvents(root, ctx, allProfiles, callStatsReport);
}

function renderListTab(allProfiles, canEdit, canExportCsv, state) {
  const inactiveDays = Math.max(7, Math.min(730, Number(state?.settings?.inactiveDays) || 60));
  const filtered = allProfiles
    .filter((p) => matchesSegment(p, ui.segment))
    .filter((p) => matchesSearch(p, ui.query))
    .filter((p) => (!ui.dateFrom ? true : Boolean(p.lastOrderDate) && p.lastOrderDate >= ui.dateFrom))
    .filter((p) => (!ui.dateTo ? true : Boolean(p.lastOrderDate) && p.lastOrderDate <= ui.dateTo))
    .sort((a, b) => {
      if (ui.sortBy === 'net') return b.netSales - a.netSales;
      if (ui.sortBy === 'points') return b.points - a.points;
      if (ui.sortBy === 'orders') return b.orderCount - a.orderCount;
      if (ui.sortBy === 'name') return a.name.localeCompare(b.name, 'fa');
      return String(b.lastOrderDate || '').localeCompare(String(a.lastOrderDate || ''));
    });

  const buyersCnt = allProfiles.filter((p) => p.isBuyer).length;
  const leadsCnt = allProfiles.filter((p) => !p.isBuyer).length;
  const questCnt = allProfiles.filter((p) => p.hasQuestionnaire).length;
  const refCnt = allProfiles.filter((p) => p.hasReferral).length;
  const visible = filtered.slice(0, ui.limit);

  return `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>👥 فهرست واحد مشتریان و مخاطبان (${faNumber(filtered.length)})</h3>
          <p class="small muted">
            کل پروفایل‌ها: ${faNumber(allProfiles.length)} · خریداران: ${faNumber(buyersCnt)} · مخاطبان و سرنخ‌ها: ${faNumber(leadsCnt)} · پرسشنامه: ${faNumber(questCnt)} · معرفی‌شده: ${faNumber(refCnt)}
          </p>
        </div>
        <div class="toolbar">
          ${ui.segment === 'dormant' ? `<label class="small toolbar">آستانه عدم خرید (روز): <input type="number" class="input ltr w-short" id="cus-inactive-days" min="7" max="730" value="${inactiveDays}" /></label>` : ''}
          ${ui.segment === 'dormant' && filtered.length ? '<button type="button" class="btn btn-gold btn-sm" id="cus-bulk-dormant">💬 پیام به این دسته</button>' : ''}
          ${ui.segment === 'churn' && filtered.length ? '<button type="button" class="btn btn-gold btn-sm" id="cus-remind-churn">⏰ یادآوری فردا برای همه</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-primary btn-sm" id="cus-add-contact">＋ مخاطب جدید</button>' : ''}
          ${canExportCsv ? '<button type="button" class="btn btn-sm" id="cus-export-csv">⬇️ خروجی CSV</button>' : ''}
          <button type="button" class="btn btn-sm" id="cus-go-import">⬆️ ایمپورت CRM</button>
        </div>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="cus-search"
          placeholder="جستجو: نام، شماره، شهر، محصول، تاریخ، «مشتری ۱۰۰۱» یا «سفارش ۱۰۰۱»..."
          value="${esc(ui.query)}"
        />
        <select class="select w-date" id="cus-sort">
          <option value="latest" ${ui.sortBy === 'latest' ? 'selected' : ''}>جدیدترین خرید</option>
          <option value="net" ${ui.sortBy === 'net' ? 'selected' : ''}>بیشترین خرید خالص</option>
          <option value="points" ${ui.sortBy === 'points' ? 'selected' : ''}>بیشترین امتیاز باشگاه</option>
          <option value="orders" ${ui.sortBy === 'orders' ? 'selected' : ''}>بیشترین تعداد سفارش</option>
          <option value="name" ${ui.sortBy === 'name' ? 'selected' : ''}>نام الفبایی (فارسی)</option>
        </select>
        <div class="toolbar">
          <input class="input ltr w-date" id="cus-dfrom" placeholder="آخرین خرید از" value="${esc(ui.dateFrom)}" />
          <button type="button" class="btn btn-sm" data-jalali-trigger="cus-dfrom" aria-label="تقویم شروع">📅</button>
          <input class="input ltr w-date" id="cus-dto" placeholder="تا تاریخ" value="${esc(ui.dateTo)}" />
          <button type="button" class="btn btn-sm" data-jalali-trigger="cus-dto" aria-label="تقویم پایان">📅</button>
        </div>
      </div>

      <div class="chip-bar">
        ${SEGMENT_CHIPS.map((c) => {
          const cnt = allProfiles.filter((p) => matchesSegment(p, c.key)).length;
          return `<button type="button" class="chip ${ui.segment === c.key ? 'active' : ''}" data-cseg="${esc(c.key)}">
            ${esc(c.label)} (${faNumber(cnt)})
          </button>`;
        }).join('')}
      </div>

      ${
        visible.length
          ? `<div class="card-grid">
              ${visible
                .map(
                  (p) => `
                <article class="order-card clickable-card" data-open-profile="${esc(p.phone)}">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(p.name)}</strong>
                      <span class="small muted">(#${faNumber(p.code)})</span>
                      <div class="small muted ltr">${esc(p.displayPhone)}${p.city ? ` · ${esc(p.city)}` : ''}</div>
                    </div>
                    ${p.orderCount >= 3 ? '<span class="pill pill-gold">⭐ وفادار</span>' : ''}
                  </div>
                  <div class="toolbar">
                    ${p.tags
                      .slice(0, 2)
                      .map((t) => `<span class="pill pill-${esc(t.tone)}">${esc(t.label)}</span>`)
                      .join('')}
                    <span class="small muted">${faNumber(p.orderCount)} سفارش · ${formatToman(p.netSales)}</span>
                  </div>
                  ${
                    p.isDormantBuyer
                      ? `<div class="small warn-text">🕰️ ${faNumber(p.orderCount)} بار خرید کرده، ${faNumber(p.daysSinceLastOrder)} روز است نیامده</div>`
                      : p.lastOrderDate
                        ? `<div class="small muted">آخرین خرید: ${displayJalali(p.lastOrderDate)}</div>`
                        : ''
                  }
                </article>`
                )
                .join('')}
            </div>
            ${
              filtered.length > visible.length
                ? `<div class="toolbar justify-end mt-3">
                     <button type="button" class="btn btn-primary btn-sm" id="cus-load-more">
                       نمایش بیشتر (${faNumber(filtered.length - visible.length)} مورد دیگر)
                     </button>
                   </div>`
                : ''
            }`
          : '<div class="empty-state"><strong>مشتری یا مخاطبی با این فیلتر یافت نشد.</strong></div>'
      }
    </section>
  `;
}

function renderBirthdaysTab(allProfiles) {
  const withBday = allProfiles
    .filter((p) => p.daysToBirthday !== null)
    .sort((a, b) => a.daysToBirthday - b.daysToBirthday);
  const todayCnt = withBday.filter((p) => p.daysToBirthday === 0).length;
  const d7Cnt = withBday.filter((p) => p.daysToBirthday <= 7).length;
  const d30Cnt = withBday.filter((p) => p.daysToBirthday <= 30).length;
  const calledCnt = withBday.filter((p) => p.birthdayCalledRecently).length;

  return `
    <section class="kpi-grid">
      <div class="kpi-card gold-bar"><span class="kpi-label">🎂 تولد امروز</span><strong class="kpi-value">${faNumber(todayCnt)}</strong></div>
      <div class="kpi-card warn"><span class="kpi-label">۷ روز آینده</span><strong class="kpi-value">${faNumber(d7Cnt)}</strong></div>
      <div class="kpi-card info"><span class="kpi-label">۳۰ روز آینده</span><strong class="kpi-value">${faNumber(d30Cnt)}</strong></div>
      <div class="kpi-card ok"><span class="kpi-label">✓ تماس تبریک انجام‌شده (۳۰ روز اخیر)</span><strong class="kpi-value">${faNumber(calledCnt)}</strong></div>
    </section>

    <section class="panel">
      <h3>🎂 تقویم تولد مشتریان (مرتب بر اساس نزدیک‌ترین تولد)</h3>
      ${
        withBday.length
          ? `<div class="card-grid">
              ${withBday
                .map((p) => {
                  const when =
                    p.daysToBirthday === 0
                      ? 'امروز 🎉'
                      : p.daysToBirthday === 1
                        ? 'فردا'
                        : `${faNumber(p.daysToBirthday)} روز دیگر`;
                  return `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(p.name)}</strong>
                      <div class="small muted">🎂 ${esc(p.birthday.mmdd)}${p.age ? ` · سن ${faNumber(p.age)}` : ''}</div>
                    </div>
                    <span class="pill ${p.daysToBirthday === 0 ? 'pill-gold' : p.daysToBirthday <= 7 ? 'pill-warn' : 'pill-muted'}">${esc(when)}</span>
                  </div>
                  <div class="toolbar justify-between">
                    ${p.birthdayCalledRecently ? '<span class="pill pill-ok">✓ تماس گرفته شد</span>' : '<span class="small muted">هنوز تماس تبریک ثبت نشده</span>'}
                    <div class="toolbar">
                      <button type="button" class="btn btn-sm btn-gold" data-bday-msg="${esc(p.phone)}">💬 پیام تبریک</button>
                      <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
                    </div>
                  </div>
                </article>`;
                })
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>تاریخ تولدی ثبت نشده است.</strong></div>'
      }
    </section>
  `;
}

function renderClubTab(allProfiles) {
  const buyers = allProfiles.filter((p) => p.isBuyer).sort((a, b) => b.points - a.points);
  const goldCnt = buyers.filter((p) => p.tier === 'Gold').length;
  const proCnt = buyers.filter((p) => p.tier === 'Pro').length;
  const vipCnt = buyers.filter((p) => p.tier === 'VIP').length;

  const filtered = buyers.filter((p) => (ui.clubTier === 'all' ? true : p.tier === ui.clubTier));
  const visible = filtered.slice(0, ui.clubLimit);

  return `
    <section class="kpi-grid">
      <button type="button" class="kpi-card gold-bar" data-club-tier="Gold">
        <span class="kpi-label">👑 سطح Gold (۱۰۱+ امتیاز)</span>
        <strong class="kpi-value">${faNumber(goldCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card info" data-club-tier="Pro">
        <span class="kpi-label">💎 سطح Pro (۵۱ تا ۱۰۰ امتیاز)</span>
        <strong class="kpi-value">${faNumber(proCnt)} نفر</strong>
      </button>
      <button type="button" class="kpi-card warn" data-club-tier="VIP">
        <span class="kpi-label">⭐ سطح VIP (تا ۵۰ امتیاز)</span>
        <strong class="kpi-value">${faNumber(vipCnt)} نفر</strong>
      </button>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🏅 رتبه‌بندی باشگاه مشتریان (${faNumber(filtered.length)} عضو)</h3>
        <div class="chip-bar">
          <button type="button" class="chip ${ui.clubTier === 'all' ? 'active' : ''}" data-club-tier="all">همه</button>
          <button type="button" class="chip ${ui.clubTier === 'Gold' ? 'active' : ''}" data-club-tier="Gold">Gold</button>
          <button type="button" class="chip ${ui.clubTier === 'Pro' ? 'active' : ''}" data-club-tier="Pro">Pro</button>
          <button type="button" class="chip ${ui.clubTier === 'VIP' ? 'active' : ''}" data-club-tier="VIP">VIP</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>رتبه</th><th>مشتری</th><th>سطح</th><th>امتیاز</th><th>خرید موفق</th><th>فروش خالص</th><th>عملیات</th></tr>
          </thead>
          <tbody>
            ${visible
              .map(
                (p, idx) => `
              <tr>
                <td><strong>#${faNumber(idx + 1)}</strong></td>
                <td><strong>${esc(p.name)}</strong><div class="small muted ltr">${esc(p.displayPhone)}</div></td>
                <td><span class="pill ${p.tier === 'Gold' ? 'pill-gold' : p.tier === 'Pro' ? 'pill-info' : 'pill-muted'}">${esc(p.tier)}</span></td>
                <td><strong>${faNumber(p.points)}</strong></td>
                <td>${faNumber(p.successfulCount)}</td>
                <td>${formatToman(p.netSales)}</td>
                <td>
                  <div class="toolbar">
                    <button type="button" class="btn btn-sm btn-gold" data-club-msg="${esc(p.phone)}">🏅 پیام امتیاز</button>
                    <button type="button" class="btn btn-sm" data-open-profile="${esc(p.phone)}">پروفایل</button>
                  </div>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
      ${
        filtered.length > visible.length
          ? `<div class="toolbar justify-end mt-2">
               <button type="button" class="btn btn-primary btn-sm" id="club-load-more">نمایش بیشتر</button>
             </div>`
          : ''
      }
    </section>
  `;
}

function renderSalesTab(allProfiles) {
  const gross = allProfiles.reduce((s, p) => s + p.grossSales, 0);
  const returns = allProfiles.reduce((s, p) => s + p.totalReturns, 0);
  const net = allProfiles.reduce((s, p) => s + p.netSales, 0);
  const costs = allProfiles.reduce((s, p) => s + p.totalCosts, 0);

  const payMap = new Map();
  const prodMap = new Map();
  for (const p of allProfiles) {
    for (const o of p.orders) {
      if (o.om.cancelled) continue;
      const lbl = OM_PAYMENT_LABELS[o.om.payment] || 'ثبت‌نشده';
      payMap.set(lbl, (payMap.get(lbl) || 0) + o.amountToman);
      if (o.product) prodMap.set(o.product, (prodMap.get(o.product) || 0) + 1);
    }
  }
  const payBars = Array.from(payMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, display: formatToman(value) }));
  const prodBars = Array.from(prodMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} عدد` }));

  return `
    <section class="kpi-grid">
      <div class="kpi-card info"><span class="kpi-label">خرید ناخالص کل</span><strong class="kpi-value">${formatToman(gross)}</strong></div>
      <div class="kpi-card warn"><span class="kpi-label">مجموع برگشتی مرجوعی/تعویض</span><strong class="kpi-value">${formatToman(returns)}</strong></div>
      <div class="kpi-card ok"><span class="kpi-label">فروش خالص کل</span><strong class="kpi-value">${formatToman(net)}</strong></div>
      <div class="kpi-card bad"><span class="kpi-label">ارزش خالص (پس از هزینه‌ها)</span><strong class="kpi-value">${formatToman(net - costs)}</strong></div>
    </section>
    <div class="two-col">
      <section class="panel"><h3>💳 روش‌های پرداخت مشتریان</h3>${renderBarList(payBars, 'ok')}</section>
      <section class="panel"><h3>👞 پرفروش‌ترین محصولات</h3>${renderBarList(prodBars)}</section>
    </div>
  `;
}

function renderReportTab(allProfiles) {
  const segCounts = SEGMENT_CHIPS.filter((c) => c.key !== 'all').map((c) => {
    const cnt = allProfiles.filter((p) => matchesSegment(p, c.key)).length;
    return { label: c.label, value: cnt, display: `${faNumber(cnt)} نفر` };
  }).filter((x) => x.value > 0);

  const srcMap = new Map();
  for (const p of allProfiles) {
    for (const s of p.sources) srcMap.set(s, (srcMap.get(s) || 0) + 1);
  }
  const srcBars = Array.from(srcMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} پروفایل` }));

  return `
    <div class="two-col">
      <section class="panel"><h3>🏷️ توزیع برچسب‌های خودکار (سگمنت‌ها)</h3>${renderBarList(segCounts)}</section>
      <section class="panel"><h3>🗂️ توزیع منابع اطلاعات (بیت‌ماسک)</h3>${renderBarList(srcBars, 'ok')}</section>
    </div>
  `;
}

function renderNotesTab(allProfiles) {
  const items = [];
  for (const p of allProfiles) {
    if (p.note) items.push({ phone: p.phone, name: p.name, kind: 'یادداشت پروفایل', date: '', text: p.note });
    if (p.feedback) items.push({ phone: p.phone, name: p.name, kind: 'پیشنهاد و انتقاد', date: '', text: p.feedback });
    for (const n of p.expertNotes) {
      items.push({ phone: p.phone, name: p.name, kind: 'یادداشت کارشناس', date: n.date || '', text: n.text });
    }
  }

  return `
    <section class="panel">
      <h3>📝 همه یادداشت‌ها و پیشنهادهای مشتریان (${faNumber(items.length)})</h3>
      ${
        items.length
          ? `<div class="stack">
              ${items
                .map(
                  (it) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(it.name)}</strong>
                      <span class="pill pill-info">${esc(it.kind)}</span>
                      ${it.date ? `<span class="small muted">${displayJalali(it.date)}</span>` : ''}
                    </div>
                    <button type="button" class="btn btn-sm" data-open-profile="${esc(it.phone)}">باز کردن پروفایل</button>
                  </div>
                  <p class="small">${esc(it.text)}</p>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>یادداشتی ثبت نشده است.</strong></div>'
      }
    </section>
  `;
}

function renderCallStatsTab(state, allProfiles, role, masked) {
  return renderCallAnalyticsPanels(state, allProfiles, role, masked, {
    includeBirthdays: false,
    includeSalesImpact: true,
  });
}

function bindSubTabEvents(root, ctx, allProfiles, callStatsReport) {
  attachJalaliPickers(root);
  if (ui.subTab === 'calls') {
    bindCallAnalyticsEvents(root, ctx, callStatsReport, () => renderCustomersView(root, ctx));
  }

  // جستجو با تأخیر ۲۰۰ms و حفظ مکان‌نما (بخش ۱۰)
  const searchEl = root.querySelector('#cus-search');
  searchEl?.addEventListener('input', (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      ui.query = val;
      ui.limit = 60;
      renderCustomersView(root, ctx);
      const next = root.querySelector('#cus-search');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    }, 200);
  });

  root.querySelector('#cus-sort')?.addEventListener('change', (e) => {
    ui.sortBy = e.target.value;
    renderCustomersView(root, ctx);
  });
  root.querySelector('#cus-dfrom')?.addEventListener('change', (e) => {
    ui.dateFrom = e.target.value.trim();
    renderCustomersView(root, ctx);
  });
  root.querySelector('#cus-dto')?.addEventListener('change', (e) => {
    ui.dateTo = e.target.value.trim();
    renderCustomersView(root, ctx);
  });

  root.querySelectorAll('[data-cseg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.segment = btn.dataset.cseg;
      ui.limit = 60;
      renderCustomersView(root, ctx);
    });
  });

  root.querySelector('#cus-load-more')?.addEventListener('click', () => {
    ui.limit += 60;
    renderCustomersView(root, ctx);
  });

  // یادآوری فردا برای همه مشتریان در خطر ریزش (بخش ۸)
  root.querySelector('#cus-remind-churn')?.addEventListener('click', () => {
    const tomorrow = addDaysToJalali(toJalaliISO(), 1);
    const targets = allProfiles.filter((p) => matchesSegment(p, 'churn'));
    let added = 0;
    crmRepo.mutate((d) => {
      for (const p of targets) {
        const exists = d.rem.some((r) => !r.done && r.phone === p.phone && r.date === tomorrow);
        if (!exists) {
          d.rem.unshift({
            id: uid('rem'),
            phone: p.phone,
            date: tomorrow,
            text: 'پیگیری مشتری در خطر ریزش (یادآوری گروهی)',
            done: false,
          });
          added += 1;
        }
      }
    });
    showToast(`برای ${faNumber(added)} مشتری در خطر ریزش، یادآوری فردا ثبت شد.`, 'ok');
  });

  root.querySelector('#cus-inactive-days')?.addEventListener('change', (e) => {
    const val = Math.max(7, Math.min(730, Math.round(Number(e.target.value) || 60)));
    ctx.store.update((s) => {
      s.settings = { ...(s.settings || {}), inactiveDays: val };
    }, `تغییر آستانه خریدار قدیمی به ${val} روز`);
    showToast(`آستانه «خریدار قدیمی که مدتی نیامده» روی ${faNumber(val)} روز تنظیم شد.`, 'ok');
  });

  root.querySelector('#cus-bulk-dormant')?.addEventListener('click', () => {
    ctx.actions.openBulkMessaging?.('dormant');
  });

  root.querySelector('#cus-add-contact')?.addEventListener('click', () => openNewContactModal(ctx));

  root.querySelector('#cus-export-csv')?.addEventListener('click', () => {
    const filtered = allProfiles.filter((p) => matchesSegment(p, ui.segment) && matchesSearch(p, ui.query));
    exportCrm18Csv(filtered);
    showToast('خروجی استاندارد CSV (UTF-8 با BOM) دانلود شد.', 'ok');
  });

  root.querySelector('#cus-go-import')?.addEventListener('click', () => {
    ctx.actions.openCrmImportTab?.();
  });

  // دکمه‌های پیام تبریک تولد و باشگاه
  root.querySelectorAll('[data-bday-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = allProfiles.find((x) => x.phone === btn.dataset.bdayMsg);
      if (p) ctx.actions.openMessageCenter({ phone: p.displayPhone, name: p.name, templateId: 'tpl_birthday' });
    });
  });

  root.querySelectorAll('[data-club-tier]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.clubTier = btn.dataset.clubTier;
      ui.clubLimit = 60;
      renderCustomersView(root, ctx);
    });
  });

  root.querySelector('#club-load-more')?.addEventListener('click', () => {
    ui.clubLimit += 60;
    renderCustomersView(root, ctx);
  });

  root.querySelectorAll('[data-club-msg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = allProfiles.find((x) => x.phone === btn.dataset.clubMsg);
      if (!p) return;
      ctx.actions.openMessageCenter({
        phone: p.displayPhone,
        name: p.name,
        templateId: 'tpl_club',
        extraContext: {
          tier: p.tier,
          points: faNumber(p.points),
          nextGap:
            p.nextTier && p.nextTier.remaining > 0
              ? `${faNumber(p.nextTier.remaining)} امتیاز تا سطح ${p.nextTier.name}`
              : 'بالاترین سطح باشگاه (Gold) 👑',
          code: p.code,
        },
      });
    });
  });
}

function openNewContactModal(ctx) {
  openDialog({
    title: '＋ افزودن مخاطب جدید به پروفایل یکپارچه',
    html: `
      <form id="nc-form" class="stack">
        <div class="form-grid-2">
          <div class="field"><label for="nc-name">نام و نام خانوادگی *</label><input class="input" id="nc-name" required /></div>
          <div class="field"><label for="nc-phone">شماره موبایل (09...) *</label><input class="input ltr" id="nc-phone" required placeholder="09123456789" /></div>
          <div class="field"><label for="nc-bday">تولد (ماه/روز یا سال/ماه/روز)</label><input class="input ltr" id="nc-bday" placeholder="1374/09/14" /></div>
          <div class="field"><label for="nc-city">شهر</label><input class="input" id="nc-city" /></div>
          <div class="field"><label for="nc-ig">آیدی اینستاگرام</label><input class="input ltr" id="nc-ig" placeholder="username" /></div>
        </div>
        <div class="field"><label for="nc-note">یادداشت اولیه</label><textarea class="textarea" id="nc-note"></textarea></div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="nc-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ثبت و باز کردن پروفایل</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#nc-cancel')?.addEventListener('click', close);
      body.querySelector('#nc-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const phone = toCanonicalPhone(body.querySelector('#nc-phone').value);
        if (!phone) {
          showToast('شماره موبایل معتبر ایران (۱۱ رقمی با ۰۹) وارد کنید.', 'bad');
          return;
        }
        const name = cleanText(body.querySelector('#nc-name').value, 80);
        const city = cleanText(body.querySelector('#nc-city').value, 50);
        const instagram = cleanText(body.querySelector('#nc-ig').value, 50).replace(/^@+/, '');
        const note = cleanText(body.querySelector('#nc-note').value, 500);
        const bp = parseBirthdayInput(body.querySelector('#nc-bday').value);

        crmRepo.mutate((d) => {
          crmRepo.ensureCustomerCode(phone);
          d.cx[phone] = {
            ...(d.cx[phone] || { expenses: [] }),
            name,
            city,
            instagram,
            note,
            del: false,
          };
          if (bp.mmdd) d.crm[phone] = { mmdd: bp.mmdd, full: bp.full };
          d.cd[phone] = {
            ...(d.cd[phone] || { taste: {}, notes: [] }),
            sourceMask: (d.cd[phone]?.sourceMask || 0) | 1 | (bp.mmdd ? 2 : 0),
          };
        });
        close();
        showToast('مخاطب جدید ثبت شد.', 'ok');
        ctx.actions.openCustomerProfile?.(phone);
      });
    },
  });
}

export {
  isPrivateAccessAllowed,
  renderCustomersView,
};
