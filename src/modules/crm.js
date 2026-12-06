/**
 * ماژول «CRM (عملیات روزانه اپراتور، صف تماس ۸گانه، سلیقه‌ها، کارت‌های CRM، تحلیل تماس‌ها و ایمپورت ۱۸ ستونی)»
 *
 * پیاده‌سازی دقیق بخش‌های ۶، ۸، ۹، ۱۱ و ۱۴ + فاز ۱ تحلیل پیشرفته تماس‌ها:
 * - ۶ زیرتب: 📞 تماس‌ها · 🎨 سلیقه‌ها · 📇 مشتریان CRM · 📊 آمار تولد و تماس · 💰 اثر تماس‌ها بر فروش · ⬆️ ایمپورت
 * - تحلیل ساعتی (۰ تا ۲۳ + نامشخص)، روز هفته (شنبه تا جمعه)، تماس‌های از دست رفته، تفکیک اپراتور و اثر تماس بر فروش (۰ تا ۳۰ روز)
 * - میز کار اپراتور با ساخت خودکار صف تماس روزانه در ۸ دسته دقیق
 * - فرم ثبت تماس با جستجوی زنده مشتری، نمایش سابقه، ساعت/مدت مکالمه، ساخت خودکار یادآوری و ویرایش هم‌زمان سلیقه
 */

import { esc, cleanText, uid, safeUrl, hasPermission } from '../core/security.js';
import { faNumber, formatToman, normalizePersian, toJalaliISO, displayJalali } from '../core/jalali.js';
import { computeCallTimestamp, normalizeCallTime } from '../core/store.js';
import {
  crmRepo,
  buildAllCustomerProfiles,
  buildDailyCallQueue,
  collectTasteAnalytics,
  splitTasteValues,
  toCanonicalPhone,
  formatDisplayPhone,
  addDaysToJalali,
  exportCrm18Csv,
  downloadCrmEmptyTemplate,
  mapRowsToCrmImport,
  commitCrmImport,
  collectUnifiedCalls,
  resolveCallDateRange,
  buildCallAnalyticsReport,
  formatDurationPersian,
  CALL_TOPICS,
  CALL_RESULTS,
  TASTE_FIELDS,
} from '../core/crmEngine.js';
import { readSpreadsheetFile, mapRowsToPbxCalls } from '../services/xlsxService.js';
import { attachJalaliPickers } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';

const crmUi = {
  subTab: 'calls', // 'calls' | 'tastes' | 'cards' | 'stats' | 'sales_impact' | 'import'
  queueBucket: 'all',
  tasteField: 'favProduct',
  tasteSelectedVal: '',
  tasteOnlyWithout: false,
  cardFilter: 'all', // 'all' | 'has_taste' | 'has_note' | 'no_answer' | 'next_call' | 'feedback' | 'bought' | 'bday_month'
  cardQuery: '',
  importDrafts: [],
  rangePreset: '30d', // '7d' | '30d' | 'month' | 'all' | 'custom'
  customFrom: '',
  customTo: '',
  missedFilter: 'all', // 'all' | 'pending' | 'called_back'
};

const QUEUE_META = [
  { key: 'birthday', label: '🎂 تولد', tone: 'gold' },
  { key: 'reminder', label: '🔔 پیگیری امروز', tone: 'warn' },
  { key: 'unshipped', label: '📦 ارسال‌نشده بدون پیگیری', tone: 'info' },
  { key: 'churn', label: '⚠️ در خطر ریزش', tone: 'bad' },
  { key: 'dormant', label: '🕰️ خریدار قدیمی (مدتی نیامده)', tone: 'warn' },
  { key: 'post_purchase', label: '✨ پس از خرید', tone: 'ok' },
  { key: 'lead', label: '🎯 سرنخ', tone: 'gold' },
  { key: 'retry', label: '🔁 تماس مجدد', tone: 'warn' },
  { key: 'pbx_missed', label: '📵 از دست رفته‌ی خط', tone: 'bad' },
];

function isCrmAccessAllowed(store) {
  const state = store.getState();
  const role = store.getRoleState();
  if (role.isAdmin) return true;
  const activeUser = (state.users || []).find(
    (u) => normalizePersian(u.name) === normalizePersian(state.settings.operatorName)
  );
  if (activeUser && activeUser.canViewPrivate === false) return false;
  return hasPermission(role, 'crm.view') || hasPermission(role, 'customers.view');
}

function fmtMoney(amount, masked) {
  if (masked) return '••••••';
  return formatToman(amount);
}

function fmtPercent(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return `${faNumber(Math.round(ratio * 1000) / 10)}٪`;
}

function setCrmInitialState(subTab = 'calls', queueBucket = 'all') {
  crmUi.subTab = subTab;
  crmUi.queueBucket = queueBucket;
}

function resultTone(res) {
  if (res === 'بی‌پاسخ' || res === 'عدم پاسخ') return 'bad';
  if (res === 'نیاز به پیگیری' || res === 'درخواست پیگیری مجدد') return 'warn';
  return 'ok';
}

function renderCrmView(root, ctx) {
  if (!isCrmAccessAllowed(ctx.store)) {
    root.innerHTML = `
      <section class="panel empty-state">
        <strong>🔒 دسترسی به میز کار CRM محدود است</strong>
        <p class="small muted">دسترسی اطلاعات خصوصی یا مجوز crm.view برای کاربر فعلی فعال نیست.</p>
      </section>
    `;
    return;
  }

  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const masked = ctx.store.isMoneyMasked();
  const profiles = buildAllCustomerProfiles(state);
  const queue = buildDailyCallQueue(profiles);
  const tasteStats = collectTasteAnalytics(profiles);
  const canCreate = hasPermission(role, 'crm.create');
  const canViewStats = hasPermission(role, 'crm.stats') || hasPermission(role, 'crm.view');
  const canImport = hasPermission(role, 'crm.import') || hasPermission(role, 'crm.create');

  let activeReport = null;
  let tabBody = '';
  if (crmUi.subTab === 'calls') {
    tabBody = renderCallsDeskTab(state, queue, role);
  } else if (crmUi.subTab === 'tastes') {
    tabBody = renderTastesTab(profiles, tasteStats);
  } else if (crmUi.subTab === 'cards') {
    tabBody = renderCrmCardsTab(profiles, role);
  } else if (crmUi.subTab === 'stats') {
    const out = renderBirthdayAndCallStatsTab(state, profiles, role, masked);
    tabBody = out.html;
    activeReport = out.report;
  } else if (crmUi.subTab === 'sales_impact') {
    const out = renderSalesImpactTab(state, profiles, role, masked);
    tabBody = out.html;
    activeReport = out.report;
  } else {
    tabBody = renderImportTab(canImport);
  }

  root.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <h3>☎️ میز کار عملیات CRM امپراطور چرم</h3>
        ${canCreate ? '<button type="button" class="btn btn-primary btn-sm" id="crm-new-call-btn">＋ ثبت گزارش تماس</button>' : ''}
      </div>
      <div class="chip-bar">
        <button type="button" class="chip ${crmUi.subTab === 'calls' ? 'active' : ''}" data-ksub="calls">📞 تماس‌ها و صف روزانه</button>
        <button type="button" class="chip ${crmUi.subTab === 'tastes' ? 'active' : ''}" data-ksub="tastes">🎨 سلیقه‌ها</button>
        <button type="button" class="chip ${crmUi.subTab === 'cards' ? 'active' : ''}" data-ksub="cards">📇 مشتریان CRM</button>
        ${canViewStats ? `<button type="button" class="chip ${crmUi.subTab === 'stats' ? 'active' : ''}" data-ksub="stats">📊 آمار تولد و تماس</button>` : ''}
        ${canViewStats ? `<button type="button" class="chip ${crmUi.subTab === 'sales_impact' ? 'active' : ''}" data-ksub="sales_impact">💰 اثر تماس‌ها بر فروش</button>` : ''}
        ${canImport ? `<button type="button" class="chip ${crmUi.subTab === 'import' ? 'active' : ''}" data-ksub="import">⬆️ ایمپورت</button>` : ''}
      </div>
    </section>

    ${tabBody}
  `;

  root.querySelector('#crm-new-call-btn')?.addEventListener('click', () => openCallFormModal(ctx));
  root.querySelectorAll('[data-ksub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.subTab = btn.dataset.ksub;
      renderCrmView(root, ctx);
    });
  });

  root.querySelectorAll('[data-open-profile]').forEach((el) => {
    el.addEventListener('click', () => ctx.actions.openCustomerProfile?.(el.dataset.openProfile));
  });

  bindCrmSubTabEvents(root, ctx, profiles, activeReport);
}

function renderCallsDeskTab(state, queue, role) {
  const canCreate = hasPermission(role, 'crm.create');
  const allRows = QUEUE_META.flatMap((m) => (queue[m.key] || []).map((r) => ({ ...r, meta: m })));
  const visibleRows =
    crmUi.queueBucket === 'all'
      ? allRows
      : allRows.filter((r) => r.type === crmUi.queueBucket);

  return `
    <section class="panel">
      <div class="panel-header">
        <h3>📋 صف تماس روزانه خودکار اپراتور (${faNumber(allRows.length)} مورد)</h3>
      </div>

      <div class="chip-bar">
        <button type="button" class="chip ${crmUi.queueBucket === 'all' ? 'active' : ''}" data-qbuck="all">
          همه صف (${faNumber(allRows.length)})
        </button>
        ${QUEUE_META.map(
          (m) => `<button type="button" class="chip ${crmUi.queueBucket === m.key ? 'active' : ''}" data-qbuck="${esc(m.key)}">
            ${esc(m.label)} (${faNumber((queue[m.key] || []).length)})
          </button>`
        ).join('')}
      </div>

      ${
        visibleRows.length
          ? `<div class="stack">
              ${visibleRows
                .map(
                  (row) => `
                <article class="order-card queue-row">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(row.name)}</strong>
                      <span class="pill pill-${esc(row.meta.tone)}">${esc(row.meta.label)}</span>
                      <div class="small muted">${esc(row.reason)}</div>
                      <div class="small">موضوع پیشنهادی: <strong>${esc(row.suggestedTopic)}</strong></div>
                    </div>
                    <div class="toolbar">
                      <a class="btn btn-sm" href="${safeUrl(`tel:${formatDisplayPhone(row.phone)}`)}">📞 تماس</a>
                      ${canCreate ? `<button type="button" class="btn btn-sm btn-gold" data-q-log="${esc(row.phone)}" data-q-name="${esc(row.name)}" data-q-topic="${esc(row.suggestedTopic)}">✍️ ثبت گزارش</button>` : ''}
                      <button type="button" class="btn btn-sm btn-primary" data-open-profile="${esc(row.phone)}">پروفایل</button>
                    </div>
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>عالی! 🎉</strong><span>صف تماس این دسته خالی است.</span></div>'
      }
    </section>

    <section class="panel">
      <h3>📞 آخرین تماس‌های ثبت‌شده (${faNumber(state.calls.length)})</h3>
      ${
        state.calls.length
          ? `<div class="stack">
              ${state.calls
                .slice(0, 25)
                .map(
                  (c) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${c.direction === 'inbound' ? '📲' : '📞'} ${esc(c.customerName)}</strong>
                      <div class="small muted"><span class="ltr">${esc(formatDisplayPhone(c.phone))}</span> · اپراتور: ${esc(c.operator)} · ${displayJalali(c.date)} ${esc(c.time || 'نامشخص')}${c.durationSec ? ` · ${esc(formatDurationPersian(c.durationSec))}` : ''}</div>
                    </div>
                    <span class="pill pill-${esc(resultTone(c.result))}">${esc(c.result || '—')}</span>
                  </div>
                  <div class="small"><strong>${esc(c.topic)}:</strong> ${esc(c.summary || 'بدون توضیح')}</div>
                  <div class="order-actions">
                    <button type="button" class="btn btn-sm" data-open-profile="${esc(toCanonicalPhone(c.phone))}">باز کردن پروفایل</button>
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<p class="muted small">هنوز تماسی ثبت نشده است.</p>'
      }
    </section>
  `;
}

function renderTastesTab(profiles, tasteStats) {
  const chips = tasteStats.byField[crmUi.tasteField]?.top24Chips || [];
  let matching = profiles;
  if (crmUi.tasteOnlyWithout) {
    matching = profiles.filter((p) => p.isBuyer && !p.hasTaste);
  } else if (crmUi.tasteSelectedVal) {
    matching = profiles.filter((p) =>
      splitTasteValues(p.taste[crmUi.tasteField], crmUi.tasteField === 'excludes').includes(crmUi.tasteSelectedVal)
    );
  } else {
    matching = profiles.filter((p) => p.hasTaste);
  }

  return `
    <section class="kpi-grid">
      <button type="button" class="kpi-card ok" id="tst-with-btn">
        <span class="kpi-label">🎨 مشتری با سلیقه‌ی ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(tasteStats.withTasteCount)} نفر</strong>
        <span class="kpi-sub">کلیک برای نمایش</span>
      </button>
      <button type="button" class="kpi-card warn" id="tst-without-btn">
        <span class="kpi-label">⚠️ خریدار بدون سلیقه</span>
        <strong class="kpi-value">${faNumber(tasteStats.buyerWithoutTasteCount)} نفر</strong>
        <span class="kpi-sub">کلیک برای فیلتر و تکمیل سلیقه</span>
      </button>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>🎨 تحلیل و فیلتر سلیقه‌های مشتریان</h3>
        <select class="select w-date" id="tst-field-sel">
          ${TASTE_FIELDS.map(
            (f) => `<option value="${esc(f.key)}" ${crmUi.tasteField === f.key ? 'selected' : ''}>${esc(f.label)}</option>`
          ).join('')}
        </select>
      </div>

      <div class="chip-bar">
        <button type="button" class="chip ${!crmUi.tasteSelectedVal && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="">همه مقادیر</button>
        ${chips
          .map(
            (ch) => `<button type="button" class="chip ${crmUi.tasteSelectedVal === ch.val && !crmUi.tasteOnlyWithout ? 'active' : ''}" data-tval="${esc(ch.val)}">
              ${esc(ch.val)} (${faNumber(ch.count)})
            </button>`
          )
          .join('')}
      </div>

      <div class="card-grid">
        ${
          matching.length
            ? matching
                .slice(0, 40)
                .map(
                  (p) => `
              <article class="order-card clickable-card" data-open-profile="${esc(p.phone)}">
                <div class="order-card-top">
                  <strong>${esc(p.name)}</strong>
                  <span class="small muted ltr">${esc(p.displayPhone)}</span>
                </div>
                <div class="small">
                  ${p.taste.favProduct ? `<div>❤️ علاقه: ${esc(p.taste.favProduct)}</div>` : ''}
                  ${p.taste.color ? `<div>🎨 رنگ: ${esc(p.taste.color)}</div>` : ''}
                  ${p.taste.excludes ? `<div class="pill pill-bad mt-1">🚫 حذفی: ${esc(p.taste.excludes)}</div>` : ''}
                  ${!p.hasTaste ? '<span class="muted">سلیقه‌ای ثبت نشده — کلیک برای تکمیل</span>' : ''}
                </div>
              </article>`
                )
                .join('')
            : '<div class="empty-state"><strong>موردی یافت نشد.</strong></div>'
        }
      </div>
    </section>
  `;
}

function renderCrmCardsTab(profiles, role) {
  const curMonth = toJalaliISO().slice(5, 7);
  const filters = [
    { key: 'all', label: 'همه', test: () => true },
    { key: 'has_taste', label: 'دارای سلیقه', test: (p) => p.hasTaste },
    { key: 'has_note', label: 'یادداشت اپراتور', test: (p) => p.expertNotes.length > 0 || Boolean(p.note) },
    { key: 'no_answer', label: 'جواب نداده', test: (p) => p.hasNoAnswerNote },
    { key: 'next_call', label: 'تماس بعدی', test: (p) => Boolean(p.nextCall) || p.openReminders.length > 0 },
    { key: 'feedback', label: 'پیشنهاد و انتقاد', test: (p) => Boolean(p.feedback) },
    { key: 'bought', label: 'قبلاً خرید کرده', test: (p) => p.isBuyer },
    { key: 'bday_month', label: 'تولد این ماه', test: (p) => p.birthday.mmdd.startsWith(`${curMonth}/`) },
  ];

  const activeDef = filters.find((f) => f.key === crmUi.cardFilter) || filters[0];
  const q = normalizePersian(crmUi.cardQuery);
  const visible = profiles
    .filter(activeDef.test)
    .filter((p) => {
      if (!q) return true;
      const hay = normalizePersian(
        `${p.name} ${p.displayPhone} ${p.city} ${Object.values(p.taste).join(' ')} ${p.note} ${p.feedback} ${p.expertNotes
          .map((n) => n.text)
          .join(' ')}`
      );
      return hay.includes(q);
    });

  // دسترسی‌های ریزدانه بخش ۱۴
  const canExport = role.isAdmin || role.permissions?.includes('*') || role.permissions?.includes('crm.export_csv') || role.permissions?.includes('crm.view');
  const canDlTpl = role.isAdmin || role.permissions?.includes('*') || role.permissions?.includes('crm.download_template') || role.permissions?.includes('crm.view');

  return `
    <section class="panel">
      <div class="panel-header">
        <h3>📇 کارت‌های مشتریان CRM (${faNumber(visible.length)})</h3>
        <div class="toolbar">
          ${canExport ? '<button type="button" class="btn btn-primary btn-sm" id="crm-exp-18">⬇️ خروجی اکسل CRM (۱۸ ستون)</button>' : ''}
          ${canDlTpl ? '<button type="button" class="btn btn-sm" id="crm-dl-tpl18">📄 دانلود نمونه فایل CRM</button>' : ''}
        </div>
      </div>

      <input
        type="search"
        class="input"
        id="crm-cards-search"
        placeholder="جستجو در نام، شماره، شهر، سلیقه‌ها و متن یادداشت کارشناس..."
        value="${esc(crmUi.cardQuery)}"
      />

      <div class="chip-bar">
        ${filters
          .map((f) => {
            const cnt = profiles.filter(f.test).length;
            return `<button type="button" class="chip ${crmUi.cardFilter === f.key ? 'active' : ''}" data-cflt="${esc(f.key)}">
              ${esc(f.label)} (${faNumber(cnt)})
            </button>`;
          })
          .join('')}
      </div>

      <div class="card-grid">
        ${
          visible.length
            ? visible
                .slice(0, 60)
                .map(
                  (p) => `
              <article class="order-card clickable-card" data-open-profile="${esc(p.phone)}">
                <div class="order-card-top">
                  <div>
                    <strong>${esc(p.name)}</strong>
                    <div class="small muted ltr">${esc(p.displayPhone)} · ${esc(p.city || '—')}</div>
                  </div>
                  ${p.hasNoAnswerNote ? '<span class="pill pill-bad">جواب نداده</span>' : ''}
                </div>
                <div class="small">
                  ${p.taste.favProduct ? `<div>❤️ ${esc(p.taste.favProduct)} (${esc(p.taste.color || '—')})</div>` : ''}
                  ${p.taste.budget ? `<div>💰 بودجه: ${esc(p.taste.budget)}</div>` : ''}
                  ${p.feedback ? `<div>💬 نظر: ${esc(p.feedback)}</div>` : ''}
                  ${p.expertNotes[0] ? `<div class="muted">📝 ${esc(p.expertNotes[0].text)}</div>` : ''}
                </div>
              </article>`
                )
                .join('')
            : '<div class="empty-state"><strong>کارتی در این فیلتر یافت نشد.</strong></div>'
        }
      </div>
    </section>
  `;
}

/* ---------- نمودارهای SVG خالص و پنجره‌های جزئیات تحلیل تماس (فاز ۱) ---------- */

function buildStackedCallSvgChart(buckets, { height = 215, colStep = 34, barWidth = 20 } = {}) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const maxVal = Math.max(1, ...safeBuckets.map((b) => b.total || 0));
  const padTop = 26;
  const padBottom = 38;
  const padX = 18;
  const chartH = height - padTop - padBottom;
  const width = Math.max(320, padX * 2 + safeBuckets.length * colStep);

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = Math.round(padTop + chartH * (1 - ratio));
      const label = faNumber(Math.round(maxVal * ratio));
      return `
        <line x1="${padX - 4}" y1="${y}" x2="${width - padX + 4}" y2="${y}" class="svg-grid-line" />
        <text x="${padX - 6}" y="${y + 3}" text-anchor="end" class="svg-axis-label">${esc(label)}</text>
      `;
    })
    .join('');

  const cols = safeBuckets
    .map((b, idx) => {
      const cx = padX + idx * colStep + colStep / 2;
      const x = Math.round(cx - barWidth / 2);
      const baseY = padTop + chartH;

      const answeredH = b.answered > 0 ? Math.max(3, Math.round((b.answered / maxVal) * chartH)) : 0;
      const missedH = b.missed > 0 ? Math.max(3, Math.round((b.missed / maxVal) * chartH)) : 0;
      const outboundH = b.outbound > 0 ? Math.max(3, Math.round((b.outbound / maxVal) * chartH)) : 0;

      // حفظ سقف ارتفاع کل برای جلوگیری از سرریز در مقادیر کوچک
      const rawSum = answeredH + missedH + outboundH;
      const scale = rawSum > chartH ? chartH / rawSum : 1;
      const hA = Math.round(answeredH * scale);
      const hM = Math.round(missedH * scale);
      const hO = Math.round(outboundH * scale);

      const yA = baseY - hA;
      const yM = yA - hM;
      const yO = yM - hO;
      const topY = Math.min(yA, yM, yO);

      const tip = `${b.fullLabel || b.label} — کل: ${faNumber(b.total)} | پاسخ‌داده: ${faNumber(b.answered)} | از دست رفته: ${faNumber(b.missed)} | خروجی: ${faNumber(b.outbound)} (کلیک برای مشاهده تماس‌ها)`;

      return `
        <g class="call-bar-col" data-call-bucket="${esc(b.key)}" role="button" tabindex="0" aria-label="${esc(tip)}">
          <title>${esc(tip)}</title>
          <rect x="${Math.round(cx - colStep / 2 + 2)}" y="${padTop}" width="${colStep - 4}" height="${chartH + padBottom - 8}" class="call-bar-hit" rx="6" />
          ${hA > 0 ? `<rect x="${x}" y="${yA}" width="${barWidth}" height="${hA}" class="svg-call-answered" rx="3" />` : ''}
          ${hM > 0 ? `<rect x="${x}" y="${yM}" width="${barWidth}" height="${hM}" class="svg-call-missed" rx="3" />` : ''}
          ${hO > 0 ? `<rect x="${x}" y="${yO}" width="${barWidth}" height="${hO}" class="svg-call-outbound" rx="3" />` : ''}
          ${b.total > 0 ? `<text x="${cx}" y="${Math.max(13, topY - 5)}" text-anchor="middle" class="svg-call-count">${esc(faNumber(b.total))}</text>` : ''}
          <text x="${cx}" y="${baseY + 18}" text-anchor="middle" class="svg-axis-label">${esc(b.label)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="svg-chart-wrap">
      <div class="call-legend small">
        <span><i class="legend-swatch answered"></i> پاسخ‌داده ورودی</span>
        <span><i class="legend-swatch missed"></i> از دست رفته</span>
        <span><i class="legend-swatch outbound"></i> خروجی</span>
        <span class="muted">· برای مشاهده لیست تماس‌ها روی هر ستون کلیک کنید</span>
      </div>
      <div class="svg-scroll-x">
        <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="call-chart-svg" role="img" aria-label="نمودار میله‌ای انباشته تماس‌ها">
          ${gridLines}
          ${cols}
        </svg>
      </div>
    </div>
  `;
}

function buildSalesGapHistogramSvg(histogram, masked) {
  const safeHist = Array.isArray(histogram) ? histogram : [];
  const maxVal = Math.max(1, ...safeHist.map((b) => b.count || 0));
  const height = 210;
  const padTop = 26;
  const padBottom = 38;
  const padX = 24;
  const colStep = 26;
  const barWidth = 16;
  const chartH = height - padTop - padBottom;
  const width = Math.max(340, padX * 2 + safeHist.length * colStep);

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = Math.round(padTop + chartH * (1 - ratio));
      return `
        <line x1="${padX - 4}" y1="${y}" x2="${width - padX + 4}" y2="${y}" class="svg-grid-line" />
        <text x="${padX - 6}" y="${y + 3}" text-anchor="end" class="svg-axis-label">${esc(faNumber(Math.round(maxVal * ratio)))}</text>
      `;
    })
    .join('');

  const cols = safeHist
    .map((b, idx) => {
      const cx = padX + idx * colStep + colStep / 2;
      const x = Math.round(cx - barWidth / 2);
      const baseY = padTop + chartH;
      const h = b.count > 0 ? Math.max(5, Math.round((b.count / maxVal) * chartH)) : 0;
      const y = baseY - h;
      const tip = `${b.fullLabel} — ${faNumber(b.count)} مشتری تبدیل‌شده · فروش: ${fmtMoney(b.revenue, masked)} (کلیک برای جزئیات)`;
      return `
        <g class="call-bar-col" data-gap-bucket="${esc(b.key)}" role="button" tabindex="0" aria-label="${esc(tip)}">
          <title>${esc(tip)}</title>
          <rect x="${Math.round(cx - colStep / 2 + 1)}" y="${padTop}" width="${colStep - 2}" height="${chartH + padBottom - 8}" class="call-bar-hit" rx="5" />
          ${h > 0 ? `<rect x="${x}" y="${y}" width="${barWidth}" height="${h}" class="svg-call-gap" rx="3" />` : `<rect x="${x}" y="${baseY - 2}" width="${barWidth}" height="2" class="svg-call-zero" rx="1" />`}
          ${b.count > 0 ? `<text x="${cx}" y="${Math.max(13, y - 5)}" text-anchor="middle" class="svg-call-count">${esc(faNumber(b.count))}</text>` : ''}
          <text x="${cx}" y="${baseY + 18}" text-anchor="middle" class="svg-axis-label">${esc(b.label)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="svg-chart-wrap">
      <div class="call-legend small">
        <span><i class="legend-swatch gap"></i> تعداد مشتریان سفارش‌دهنده بر حسب فاصله روز از آخرین تماس (۰ تا ۳۰ روز)</span>
        <span class="muted">· کلیک روی هر ستون = جزئیات تماس و سفارش</span>
      </div>
      <div class="svg-scroll-x">
        <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="call-chart-svg" role="img" aria-label="هیستوگرام فاصله آخرین تماس تا اولین سفارش">
          ${gridLines}
          ${cols}
        </svg>
      </div>
    </div>
  `;
}

function renderCallDateFilterBar(range, masked, role) {
  const canToggleMask = role.isAdmin || hasPermission(role, 'priv.view') || hasPermission(role, 'accounting.view');
  return `
    <section class="panel call-range-bar">
      <div class="panel-header">
        <div>
          <h3>📅 بازه‌ی تحلیل تماس‌ها (${esc(range.label)})</h3>
          <p class="small muted">
            ${range.from || range.to ? `از ${displayJalali(range.from || 'ابتدا')} تا ${displayJalali(range.to || 'امروز')}` : 'تمام تماس‌های ثبت‌شده و گزارش‌های PBX'}
          </p>
        </div>
        ${
          canToggleMask
            ? `<button type="button" class="btn btn-sm ${masked ? 'btn-gold' : ''}" data-call-toggle-mask="1">
                ${masked ? '👁️ نمایش مبالغ' : '🙈 مخفی‌سازی مبالغ'}
              </button>`
            : '<span class="pill pill-muted">🔒 مبالغ برای این نقش مخفی است</span>'
        }
      </div>
      <div class="chip-bar">
        <button type="button" class="chip ${crmUi.rangePreset === '7d' ? 'active' : ''}" data-crange="7d">۷ روز اخیر</button>
        <button type="button" class="chip ${crmUi.rangePreset === '30d' ? 'active' : ''}" data-crange="30d">۳۰ روز اخیر</button>
        <button type="button" class="chip ${crmUi.rangePreset === 'month' ? 'active' : ''}" data-crange="month">ماه جاری</button>
        <button type="button" class="chip ${crmUi.rangePreset === 'all' ? 'active' : ''}" data-crange="all">همه زمان‌ها</button>
        <button type="button" class="chip ${crmUi.rangePreset === 'custom' ? 'active' : ''}" data-crange="custom">بازه دلخواه</button>
      </div>
      ${
        crmUi.rangePreset === 'custom'
          ? `<div class="form-grid-2 mt-2">
              <div class="field">
                <label for="call-range-from">از تاریخ شمسی</label>
                <input class="input ltr" id="call-range-from" data-jdate placeholder="1404/01/01" value="${esc(crmUi.customFrom)}" />
              </div>
              <div class="field">
                <label for="call-range-to">تا تاریخ شمسی</label>
                <input class="input ltr" id="call-range-to" data-jdate placeholder="1404/12/29" value="${esc(crmUi.customTo)}" />
              </div>
            </div>`
          : ''
      }
    </section>
  `;
}

function openCallsBucketDialog(title, calls, ctx) {
  const role = ctx.store.getRoleState();
  const canCreate = hasPermission(role, 'crm.create');
  const list = Array.isArray(calls) ? calls : [];

  openDialog({
    title: `${title} (${faNumber(list.length)} تماس)`,
    html: list.length
      ? `<div class="stack scroll-y-lg">
          ${list
            .slice(0, 120)
            .map(
              (c) => `
            <article class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${c.direction === 'inbound' ? '📲 ورودی' : '📞 خروجی'} · ${esc(c.customerName)}</strong>
                  <div class="small muted">
                    <span class="ltr">${esc(c.displayPhone)}</span> · ${displayJalali(c.date)} · ساعت: ${esc(c.time || 'نامشخص')} · اپراتور: <strong>${esc(c.operator)}</strong>
                    ${c.durationSec ? ` · مدت: ${esc(formatDurationPersian(c.durationSec))}` : ''}
                  </div>
                </div>
                <span class="pill pill-${esc(c.missed ? 'bad' : resultTone(c.result))}">${esc(c.missed ? 'از دست رفته' : c.result || 'پاسخ داده شد')}</span>
              </div>
              <div class="small"><strong>${esc(c.topic)}:</strong> ${esc(c.summary || 'بدون توضیح')}</div>
              <div class="toolbar mt-1">
                ${c.phone ? `<button type="button" class="btn btn-sm" data-dlg-profile="${esc(c.phone)}">پروفایل مشتری</button>` : ''}
                ${c.missed && canCreate ? `<button type="button" class="btn btn-sm btn-gold" data-dlg-callback="${esc(c.displayPhone)}" data-dlg-cbname="${esc(c.customerName)}" data-dlg-cbdate="${esc(c.date)}" data-dlg-cbtime="${esc(c.time || '')}">🔁 ثبت تماس مجدد</button>` : ''}
              </div>
            </article>`
            )
            .join('')}
          ${list.length > 120 ? `<p class="small muted">نمایش ۱۲۰ مورد اول از ${faNumber(list.length)} تماس.</p>` : ''}
        </div>`
      : '<div class="empty-state"><strong>تماسی در این ستون ثبت نشده است.</strong></div>',
    onMount(body, close) {
      body.querySelectorAll('[data-dlg-profile]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          ctx.actions.openCustomerProfile?.(btn.dataset.dlgProfile);
        });
      });
      body.querySelectorAll('[data-dlg-callback]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          openCallFormModal(ctx, {
            phone: btn.dataset.dlgCallback,
            name: btn.dataset.dlgCbname,
            direction: 'outbound',
            topic: 'پیگیری سفارش و ارسال',
            summary: `تماس مجدد در پی تماس از دست رفته (${displayJalali(btn.dataset.dlgCbdate)} ${btn.dataset.dlgCbtime || ''})`.trim(),
          });
        });
      });
    },
  });
}

function openSalesGapDialog(bucket, ctx, masked) {
  const entries = bucket?.entries || [];
  openDialog({
    title: `💰 اثر تماس بر فروش — ${bucket.fullLabel} (${faNumber(entries.length)} مشتری)`,
    html: entries.length
      ? `<div class="stack scroll-y-lg">
          ${entries
            .map(
              (item) => `
            <article class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${esc(item.name)}</strong>
                  <div class="small muted ltr">${esc(item.displayPhone)}</div>
                </div>
                <span class="pill pill-ok">${esc(fmtMoney(item.revenue, masked))}</span>
              </div>
              <div class="small">
                <div>☎️ آخرین تماس پیش از سفارش: ${displayJalali(item.call.date)} ${esc(item.call.time || '')} · اپراتور: ${esc(item.call.operator)} · ${esc(item.call.topic)}</div>
                <div>🛍️ اولین سفارش پس از تماس: ${displayJalali(item.order.date)} (${esc(item.order.product || 'سفارش')}) · فاصله: <strong>${faNumber(item.gapDays)} روز</strong></div>
              </div>
              <div class="toolbar mt-1">
                <button type="button" class="btn btn-sm btn-primary" data-gap-profile="${esc(item.phone)}">باز کردن پروفایل</button>
              </div>
            </article>`
            )
            .join('')}
        </div>`
      : '<div class="empty-state"><strong>تبدیلی در این فاصله روز ثبت نشده است.</strong></div>',
    onMount(body, close) {
      body.querySelectorAll('[data-gap-profile]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          ctx.actions.openCustomerProfile?.(btn.dataset.gapProfile);
        });
      });
    },
  });
}

function openOperatorRenameDialog(oldName, ctx, onDone) {
  const role = ctx.store.getRoleState();
  if (!role.isAdmin && !hasPermission(role, 'crm.operator_edit')) {
    showToast('تغییر نام اپراتور فقط برای نقش مدیر مجاز است.', 'bad');
    return;
  }

  openDialog({
    title: `✏️ تغییر نام اپراتور «${oldName}» (ویژه مدیر)`,
    html: `
      <form id="op-rename-form" class="stack">
        <p class="small muted">نام جدید در تمام تماس‌های ثبت‌شده و گزارش‌های PBX این اپراتور اعمال و در لاگ تغییرات ثبت می‌شود.</p>
        <div class="field">
          <label for="op-new-name">نام جدید اپراتور / داخلی *</label>
          <input class="input" id="op-new-name" required value="${esc(oldName)}" />
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="op-ren-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره تغییر نام</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#op-ren-cancel')?.addEventListener('click', close);
      body.querySelector('#op-rename-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const nextName = cleanText(body.querySelector('#op-new-name')?.value, 60);
        if (!nextName || nextName === oldName) {
          close();
          return;
        }
        let changedApp = 0;
        let changedPbx = 0;
        ctx.store.update((s) => {
          for (const c of s.calls || []) {
            if ((c.operator || 'نامشخص') === oldName) {
              c.operator = nextName;
              changedApp += 1;
            }
          }
        }, `تغییر نام اپراتور تماس‌ها از «${oldName}» به «${nextName}»`);
        crmRepo.mutate((d) => {
          for (const p of d.pbxCalls || []) {
            if ((p.extName || p.operator || 'نامشخص') === oldName) {
              p.extName = nextName;
              p.operator = nextName;
              changedPbx += 1;
            }
          }
        });
        close();
        showToast(`نام اپراتور در ${faNumber(changedApp + changedPbx)} تماس به «${nextName}» تغییر یافت.`, 'ok');
        onDone?.();
      });
    },
  });
}

function renderSalesImpactCards(report, masked) {
  const si = report.salesImpact;
  return `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">کل مشتریان تماس‌گرفته‌شده</span>
        <strong class="kpi-value">${faNumber(si.calledCustomersCount)} نفر</strong>
        <span class="kpi-sub">شماره‌های یکتا در بازه انتخابی</span>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">خرید ظرف ۳۰ روز پس از تماس</span>
        <strong class="kpi-value">${faNumber(si.convertedCustomersCount)} نفر</strong>
        <span class="kpi-sub">نرخ تبدیل: ${esc(fmtPercent(si.conversionRate))}</span>
      </div>
      <div class="kpi-card gold-bar">
        <span class="kpi-label">جمع فروش منتسب (ظرف ۳۰ روز)</span>
        <strong class="kpi-value">${esc(fmtMoney(si.attributedRevenue, masked))}</strong>
        <span class="kpi-sub">${masked ? 'حالت نمایش مخفی فعال است' : 'مجموع سفارش‌های غیرکنسل پس از تماس'}</span>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📈 هیستوگرام فاصله «آخرین تماس تا اولین سفارش» (۰ تا ۳۰ روز)</h3>
        <span class="pill pill-gold">تبدیل: ${esc(fmtPercent(si.conversionRate))}</span>
      </div>
      ${buildSalesGapHistogramSvg(si.histogram, masked)}
    </section>

    <section class="panel">
      <h3>💰 بیشترین فروش در میان مشتریان پیگیری‌شده (${faNumber(si.topCustomers.length)} نفر)</h3>
      ${
        si.topCustomers.length
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>مشتری</th>
                    <th>تعداد تماس</th>
                    <th>آخرین تماس</th>
                    <th>اولین سفارش بعد از تماس</th>
                    <th>فاصله (روز)</th>
                    <th>جمع فروش منتسب</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  ${si.topCustomers
                    .slice(0, 30)
                    .map(
                      (row) => `
                    <tr>
                      <td>
                        <strong>${esc(row.name)}</strong>
                        <div class="small muted ltr">${esc(row.displayPhone)}</div>
                      </td>
                      <td>${faNumber(row.callCount)}</td>
                      <td>${displayJalali(row.lastCallDate)}</td>
                      <td>${displayJalali(row.firstOrderDate)}</td>
                      <td><span class="pill pill-info">${faNumber(row.gapDays)} روز</span></td>
                      <td><strong>${esc(fmtMoney(row.revenue, masked))}</strong></td>
                      <td><button type="button" class="btn btn-sm" data-open-profile="${esc(row.phone)}">پروفایل</button></td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state"><strong>در این بازه هنوز سفارشی ظرف ۳۰ روز پس از تماس ثبت نشده است.</strong></div>'
      }
    </section>
  `;
}

/**
 * رندر کامل پنل‌های تحلیل تماس‌ها (فاز ۱) — قابل استفاده مشترک در CRM و مشتریان
 */
function renderCallAnalyticsPanels(state, profiles, role, masked, { includeBirthdays = false, includeSalesImpact = true } = {}) {
  if (!hasPermission(role, 'crm.stats') && !hasPermission(role, 'crm.view')) {
    return {
      report: null,
      html: '<section class="panel empty-state"><strong>🔒 دسترسی به گزارش تحلیل تماس‌ها (crm.stats) فعال نیست.</strong></section>',
    };
  }

  const allCalls = collectUnifiedCalls(state, profiles);
  const rangeSpec = resolveCallDateRange(crmUi.rangePreset, crmUi.customFrom, crmUi.customTo);
  const report = buildCallAnalyticsReport(allCalls, profiles, rangeSpec);
  const canCreate = hasPermission(role, 'crm.create');
  const canEditOperator = role.isAdmin || hasPermission(role, 'crm.operator_edit');

  const hourlySum = report.hourly.reduce((acc, b) => acc + b.total, 0);
  const filteredMissed = report.missedCalls.filter((m) => {
    if (crmUi.missedFilter === 'pending') return !m.calledBack;
    if (crmUi.missedFilter === 'called_back') return m.calledBack;
    return true;
  });
  const calledBackCount = report.missedCalls.filter((m) => m.calledBack).length;

  let bdayHtml = '';
  if (includeBirthdays) {
    const bdaysMonth = profiles.filter((p) => p.daysToBirthday !== null && p.daysToBirthday <= 30);
    const bdayCalled = bdaysMonth.filter((p) => p.birthdayCalledRecently).length;
    bdayHtml = `
      <section class="kpi-grid">
        <div class="kpi-card gold-bar"><span class="kpi-label">🎂 تولدهای ۳۰ روز آینده</span><strong class="kpi-value">${faNumber(bdaysMonth.length)}</strong></div>
        <div class="kpi-card ok"><span class="kpi-label">✅ تماس تبریک انجام‌شده</span><strong class="kpi-value">${faNumber(bdayCalled)}</strong></div>
        <div class="kpi-card info"><span class="kpi-label">📞 کل تماس‌های ثبت‌شده (همه زمان‌ها)</span><strong class="kpi-value">${faNumber(allCalls.length)}</strong></div>
      </section>
    `;
  }

  const html = `
    ${bdayHtml}
    ${renderCallDateFilterBar(report.range, masked, role)}

    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">کل تماس‌های بازه</span>
        <strong class="kpi-value">${faNumber(report.kpis.total)}</strong>
        <span class="kpi-sub">ورودی: ${faNumber(report.kpis.inbound)} · خروجی: ${faNumber(report.kpis.outbound)}</span>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">نرخ پاسخگویی (پاسخ‌داده ÷ ورودی)</span>
        <strong class="kpi-value">${esc(fmtPercent(report.kpis.answerRate))}</strong>
        <span class="kpi-sub">پاسخ‌داده: ${faNumber(report.kpis.answeredInbound)} از ${faNumber(report.kpis.inbound)} ورودی</span>
      </div>
      <div class="kpi-card bad">
        <span class="kpi-label">تماس‌های از دست رفته</span>
        <strong class="kpi-value">${faNumber(report.kpis.missedTotal)}</strong>
        <span class="kpi-sub">تماس مجدد انجام‌شده: ${faNumber(calledBackCount)} مورد</span>
      </div>
      <div class="kpi-card gold-bar">
        <span class="kpi-label">میانگین مدت مکالمه</span>
        <strong class="kpi-value">${esc(formatDurationPersian(report.kpis.avgDurationSec))}</strong>
        <span class="kpi-sub">${report.kpis.unknownTimeCount ? `بدون ساعت مشخص: ${faNumber(report.kpis.unknownTimeCount)} تماس` : 'همه تماس‌ها دارای ساعت معتبر'}</span>
      </div>
    </section>

    <!-- ۱. توزیع ساعتی (۰ تا ۲۳ + نامشخص) -->
    <section class="panel">
      <div class="panel-header">
        <h3>🕒 تماس‌ها به تفکیک ساعت (۰ تا ۲۳${report.kpis.unknownTimeCount ? ' + نامشخص' : ''})</h3>
        <span class="pill pill-info">جمع ستون‌ها: ${faNumber(hourlySum)} تماس</span>
      </div>
      ${buildStackedCallSvgChart(report.hourly, { height: 220, colStep: 32, barWidth: 18 })}
    </section>

    <!-- ۲. توزیع روز هفته (شنبه تا جمعه) -->
    <section class="panel">
      <div class="panel-header">
        <h3>📆 تماس‌ها به تفکیک روز هفته (شنبه تا جمعه)</h3>
        <span class="pill pill-muted">شروع هفته: شنبه</span>
      </div>
      ${buildStackedCallSvgChart(report.weekdays, { height: 210, colStep: 68, barWidth: 32 })}
    </section>

    <!-- ۳. تماس‌های از دست رفته -->
    <section class="panel">
      <div class="panel-header">
        <div>
          <h3>📵 تماس‌های از دست رفته (${faNumber(report.missedCalls.length)} مورد)</h3>
          <p class="small muted">نرخ پاسخگویی خط ورودی: <strong>${esc(fmtPercent(report.kpis.answerRate))}</strong></p>
        </div>
        <div class="chip-bar">
          <button type="button" class="chip ${crmUi.missedFilter === 'all' ? 'active' : ''}" data-mflt="all">همه (${faNumber(report.missedCalls.length)})</button>
          <button type="button" class="chip ${crmUi.missedFilter === 'pending' ? 'active' : ''}" data-mflt="pending">نیازمند تماس مجدد (${faNumber(report.missedCalls.length - calledBackCount)})</button>
          <button type="button" class="chip ${crmUi.missedFilter === 'called_back' ? 'active' : ''}" data-mflt="called_back">تماس مجدد شده (${faNumber(calledBackCount)})</button>
        </div>
      </div>
      ${
        filteredMissed.length
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>مشتری / شماره</th>
                    <th>روز</th>
                    <th>ساعت</th>
                    <th>دفعات از دست رفتن شماره</th>
                    <th>تماس مجدد انجام شد؟</th>
                    <th>اقدام</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredMissed
                    .slice(0, 80)
                    .map(
                      (m) => `
                    <tr>
                      <td>
                        <strong>${esc(m.customerName)}</strong>
                        <div class="small muted ltr">${esc(m.displayPhone)}</div>
                      </td>
                      <td>${esc(m.weekdayLabel)} · ${displayJalali(m.date)}</td>
                      <td class="ltr">${esc(m.time || 'نامشخص')}</td>
                      <td><span class="pill ${m.repeatCount > 1 ? 'pill-bad' : 'pill-warn'}">${faNumber(m.repeatCount)} بار</span></td>
                      <td>
                        ${
                          m.calledBack
                            ? `<span class="pill pill-ok">✅ بله</span><div class="small muted">${displayJalali(m.calledBackAt)}</div>`
                            : '<span class="pill pill-bad">❌ خیر</span>'
                        }
                      </td>
                      <td>
                        <div class="toolbar">
                          ${
                            canCreate
                              ? `<button type="button" class="btn btn-sm btn-gold" data-missed-cb="${esc(m.displayPhone)}" data-missed-name="${esc(m.customerName)}" data-missed-date="${esc(m.date)}" data-missed-time="${esc(m.time || '')}">🔁 ثبت تماس مجدد</button>`
                              : ''
                          }
                          ${m.phone ? `<button type="button" class="btn btn-sm" data-open-profile="${esc(m.phone)}">پروفایل</button>` : ''}
                        </div>
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state"><strong>عالی!</strong><span>تماس از دست رفته‌ای در این فیلتر وجود ندارد.</span></div>'
      }
    </section>

    <!-- ۴. به تفکیک داخلی / اپراتور -->
    <section class="panel">
      <div class="panel-header">
        <h3>🎧 عملکرد به تفکیک داخلی / اپراتور (${faNumber(report.operators.length)} نفر)</h3>
        <span class="small muted">${canEditOperator ? 'کلیک روی ردیف = تماس‌ها · ویرایش نام فقط برای مدیر فعال است' : 'کلیک روی هر ردیف = مشاهده تماس‌های همان اپراتور'}</span>
      </div>
      ${
        report.operators.length
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>اپراتور / داخلی</th>
                    <th>کل تماس‌ها</th>
                    <th>ورودی / خروجی</th>
                    <th>میانگین مدت مکالمه</th>
                    <th>نرخ از دست رفته</th>
                    ${canEditOperator ? '<th>مدیریت نام</th>' : ''}
                  </tr>
                </thead>
                <tbody>
                  ${report.operators
                    .map(
                      (op) => `
                    <tr class="acc-clickable-row" data-call-bucket="${esc(op.key)}">
                      <td><strong>${esc(op.operator)}</strong></td>
                      <td><strong>${faNumber(op.total)}</strong></td>
                      <td class="small muted">${faNumber(op.inbound)} ورودی / ${faNumber(op.outbound)} خروجی</td>
                      <td>${esc(formatDurationPersian(op.avgDurationSec))}</td>
                      <td><span class="pill ${op.missedRate > 0.2 ? 'pill-bad' : op.missedRate > 0.08 ? 'pill-warn' : 'pill-ok'}">${esc(fmtPercent(op.missedRate))} (${faNumber(op.missed)})</span></td>
                      ${
                        canEditOperator
                          ? `<td><button type="button" class="btn btn-sm" data-op-rename="${esc(op.operator)}">✏️ تغییر نام</button></td>`
                          : ''
                      }
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<p class="small muted">تماسی در این بازه ثبت نشده است.</p>'
      }
    </section>

    <!-- ۵. اثر تماس‌ها بر فروش (۰ تا ۳۰ روز) -->
    ${includeSalesImpact ? renderSalesImpactCards(report, masked) : ''}

    <!-- ۶. فراوانی موضوع و نتیجه تماس‌ها (قابل کلیک) -->
    <div class="two-col">
      <section class="panel">
        <h3>📞 فراوانی موضوع تماس‌ها</h3>
        ${renderClickableSummaryRows(report.topics)}
      </section>
      <section class="panel">
        <h3>📊 توزیع نتایج تماس‌ها</h3>
        ${renderClickableSummaryRows(report.results, 'ok')}
      </section>
    </div>
  `;

  return { html, report };
}

function renderClickableSummaryRows(items, tone = '') {
  if (!items || !items.length) return '<p class="muted small">داده‌ای برای نمایش وجود ندارد.</p>';
  const max = Math.max(...items.map((x) => x.count), 1);
  return `<div class="bar-list">
    ${items
      .map((item) => {
        const pct = Math.max(4, Math.round((item.count / max) * 100));
        return `<button type="button" class="bar-row bar-row-btn" data-call-bucket="${esc(item.key)}">
          <div class="bar-row-head">
            <span>${esc(item.label)}</span>
            <span class="muted">${faNumber(item.count)} تماس</span>
          </div>
          <progress class="bar-progress ${esc(tone)}" max="100" value="${pct}"></progress>
        </button>`;
      })
      .join('')}
  </div>`;
}

function bindCallAnalyticsEvents(root, ctx, report, rerender) {
  attachJalaliPickers(root);

  root.querySelector('[data-call-toggle-mask]')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.settings.masked = !s.settings.masked;
    });
    rerender();
  });

  root.querySelectorAll('[data-crange]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.rangePreset = btn.dataset.crange;
      rerender();
    });
  });

  root.querySelector('#call-range-from')?.addEventListener('change', (e) => {
    crmUi.customFrom = e.target.value.trim();
    rerender();
  });
  root.querySelector('#call-range-to')?.addEventListener('change', (e) => {
    crmUi.customTo = e.target.value.trim();
    rerender();
  });

  root.querySelectorAll('[data-mflt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.missedFilter = btn.dataset.mflt;
      rerender();
    });
  });

  // دکمه ثبت تماس مجدد در جدول تماس‌های از دست رفته
  root.querySelectorAll('[data-missed-cb]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openCallFormModal(ctx, {
        phone: btn.dataset.missedCb,
        name: btn.dataset.missedName,
        direction: 'outbound',
        topic: 'پیگیری سفارش و ارسال',
        summary: `تماس مجدد در پی تماس از دست رفته (${displayJalali(btn.dataset.missedDate)} ${btn.dataset.missedTime || ''})`.trim(),
      });
    });
  });

  // دکمه ویرایش نام اپراتور (فقط مدیر)
  root.querySelectorAll('[data-op-rename]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openOperatorRenameDialog(btn.dataset.opRename, ctx, rerender);
    });
  });

  if (!report) return;

  // نگاشت سریع همه سطل‌های قابل کلیک (ساعت، روز هفته، اپراتور، موضوع، نتیجه)
  const bucketMap = new Map();
  for (const b of report.hourly) bucketMap.set(b.key, { title: `🕒 ${b.fullLabel}`, calls: b.calls });
  for (const b of report.weekdays) bucketMap.set(b.key, { title: `📆 تماس‌های ${b.fullLabel}`, calls: b.calls });
  for (const op of report.operators) bucketMap.set(op.key, { title: `🎧 تماس‌های اپراتور ${op.operator}`, calls: op.calls });
  for (const t of report.topics) bucketMap.set(t.key, { title: `📞 موضوع: ${t.label}`, calls: t.calls });
  for (const r of report.results) bucketMap.set(r.key, { title: `📊 نتیجه: ${r.label}`, calls: r.calls });

  const openBucketByKey = (key) => {
    const found = bucketMap.get(key);
    if (found) openCallsBucketDialog(found.title, found.calls, ctx);
  };

  root.querySelectorAll('[data-call-bucket]').forEach((el) => {
    el.addEventListener('click', () => openBucketByKey(el.dataset.callBucket));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openBucketByKey(el.dataset.callBucket);
      }
    });
  });

  // کلیک روی ستون‌های هیستوگرام اثر تماس بر فروش (۰ تا ۳۰ روز)
  const gapMap = new Map(report.salesImpact.histogram.map((b) => [b.key, b]));
  const masked = ctx.store.isMoneyMasked();
  const openGapByKey = (key) => {
    const found = gapMap.get(key);
    if (found) openSalesGapDialog(found, ctx, masked);
  };

  root.querySelectorAll('[data-gap-bucket]').forEach((el) => {
    el.addEventListener('click', () => openGapByKey(el.dataset.gapBucket));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openGapByKey(el.dataset.gapBucket);
      }
    });
  });
}

function renderBirthdayAndCallStatsTab(state, profiles, role, masked) {
  return renderCallAnalyticsPanels(state, profiles, role, masked, {
    includeBirthdays: true,
    includeSalesImpact: true,
  });
}

function renderSalesImpactTab(state, profiles, role, masked) {
  if (!hasPermission(role, 'crm.stats') && !hasPermission(role, 'crm.view')) {
    return {
      report: null,
      html: '<section class="panel empty-state"><strong>🔒 دسترسی به گزارش اثر تماس بر فروش فعال نیست.</strong></section>',
    };
  }
  const allCalls = collectUnifiedCalls(state, profiles);
  const rangeSpec = resolveCallDateRange(crmUi.rangePreset, crmUi.customFrom, crmUi.customTo);
  const report = buildCallAnalyticsReport(allCalls, profiles, rangeSpec);
  const html = `
    ${renderCallDateFilterBar(report.range, masked, role)}
    ${renderSalesImpactCards(report, masked)}
  `;
  return { html, report };
}

function renderImportTab(canImport) {
  if (!canImport) {
    return '<section class="panel empty-state"><strong>🔒 دسترسی ایمپورت CRM و PBX برای نقش فعلی فعال نیست.</strong></section>';
  }
  return `
    <div class="two-col">
      <section class="panel">
        <h3>⬆️ ایمپورت ۱۸ ستونی مشتریان CRM (ادغام غیرمخرب)</h3>
        <p class="small muted">
          سرستون‌های فارسی (نام، تلفن/موبایل، تولد، شهر، نحوه آشنایی، محصول علاقه، سبک، رنگ، معیار، دلیل، بودجه، حذفی‌ها، تماس بعدی، پیشنهاد/انتقاد، یادداشت کارشناس) خودکار تشخیص داده می‌شوند. اطلاعات قبلی پاک نمی‌شود و یادداشت‌های تکراری (۲۲ نویسه اول) ادغام می‌شوند.
        </p>
        <div class="toolbar">
          <label class="btn btn-primary btn-sm">
            📂 انتخاب فایل اکسل (.xlsx / .csv)
            <input type="file" id="crm-imp18-file" accept=".xlsx,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-sm" id="crm-imp18-tpl">📄 دانلود نمونه ۱۸ ستونی</button>
        </div>

        ${
          crmUi.importDrafts.length
            ? `<div class="stack mt-2">
                <div class="toolbar justify-between">
                  <strong>پیش‌نمایش پیش از ثبت: ${faNumber(crmUi.importDrafts.length)} ردیف معتبر</strong>
                  <button type="button" class="btn btn-gold btn-sm" id="crm-imp18-commit">✅ تأیید و ادغام در CRM</button>
                </div>
                <div class="scroll-y-md stack">
                  ${crmUi.importDrafts
                    .slice(0, 40)
                    .map(
                      (d) => `
                    <div class="item-check-row small">
                      <strong>${esc(d.name || 'بدون نام')}</strong> · <span class="mono">${esc(d.displayPhone)}</span> · ${esc(d.city || '—')}
                      ${d.taste.favProduct ? ` · ❤️ ${esc(d.taste.favProduct)}` : ''}
                      ${d.note ? `<div class="muted">📝 ${esc(d.note)}</div>` : ''}
                    </div>`
                    )
                    .join('')}
                </div>
              </div>`
            : '<p class="small muted">فایلی انتخاب نشده است.</p>'
        }
      </section>

      <section class="panel">
        <h3>☎️ ورود گزارش خط تلفن (PBX اکسل / CSV)</h3>
        <p class="small muted">
          فایل خروجی مرکز تلفن را انتخاب کنید تا تماس‌های ورودی/خروجی، ساعت، مدت مکالمه، داخلی/اپراتور و تماس‌های از دست رفته به تحلیل تماس‌ها و صف تماس روزانه اضافه شوند.
        </p>
        <label class="btn btn-gold btn-sm">
          📥 انتخاب فایل گزارش PBX (.xlsx / .csv)
          <input type="file" id="crm-pbx-imp" accept=".xlsx,.csv,.txt" hidden />
        </label>
      </section>
    </div>
  `;
}

function bindCrmSubTabEvents(root, ctx, profiles, activeReport) {
  root.querySelectorAll('[data-qbuck]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.queueBucket = btn.dataset.qbuck;
      renderCrmView(root, ctx);
    });
  });

  root.querySelectorAll('[data-q-log]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCallFormModal(ctx, {
        phone: formatDisplayPhone(btn.dataset.qLog),
        name: btn.dataset.qName,
        topic: btn.dataset.qTopic,
      });
    });
  });

  // رویدادهای تحلیل تماس‌ها و اثر بر فروش
  if (crmUi.subTab === 'stats' || crmUi.subTab === 'sales_impact') {
    bindCallAnalyticsEvents(root, ctx, activeReport, () => renderCrmView(root, ctx));
  }

  // زیرتب سلیقه‌ها
  root.querySelector('#tst-with-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = false;
    crmUi.tasteSelectedVal = '';
    renderCrmView(root, ctx);
  });
  root.querySelector('#tst-without-btn')?.addEventListener('click', () => {
    crmUi.tasteOnlyWithout = true;
    crmUi.tasteSelectedVal = '';
    renderCrmView(root, ctx);
  });
  root.querySelector('#tst-field-sel')?.addEventListener('change', (e) => {
    crmUi.tasteField = e.target.value;
    crmUi.tasteSelectedVal = '';
    crmUi.tasteOnlyWithout = false;
    renderCrmView(root, ctx);
  });
  root.querySelectorAll('[data-tval]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.tasteOnlyWithout = false;
      crmUi.tasteSelectedVal = btn.dataset.tval;
      renderCrmView(root, ctx);
    });
  });

  // زیرتب مشتریان CRM
  root.querySelectorAll('[data-cflt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      crmUi.cardFilter = btn.dataset.cflt;
      renderCrmView(root, ctx);
    });
  });
  root.querySelector('#crm-cards-search')?.addEventListener('input', (e) => {
    crmUi.cardQuery = e.target.value;
    const pos = e.target.selectionStart ?? e.target.value.length;
    renderCrmView(root, ctx);
    const next = root.querySelector('#crm-cards-search');
    if (next) {
      next.focus();
      next.setSelectionRange(pos, pos);
    }
  });
  root.querySelector('#crm-exp-18')?.addEventListener('click', () => {
    exportCrm18Csv(profiles);
    showToast('خروجی ۱۸ ستونی CRM با موفقیت دانلود شد.', 'ok');
  });
  root.querySelector('#crm-dl-tpl18')?.addEventListener('click', () => {
    downloadCrmEmptyTemplate();
    showToast('فایل نمونه خالی ۱۸ ستونی دانلود شد.', 'ok');
  });

  // زیرتب ایمپورت
  root.querySelector('#crm-imp18-tpl')?.addEventListener('click', () => {
    downloadCrmEmptyTemplate();
    showToast('فایل نمونه خالی ۱۸ ستونی دانلود شد.', 'ok');
  });
  root.querySelector('#crm-imp18-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetFile(file);
      crmUi.importDrafts = mapRowsToCrmImport(rows);
      showToast(`${faNumber(crmUi.importDrafts.length)} ردیف برای پیش‌نمایش آماده شد.`, crmUi.importDrafts.length ? 'ok' : 'warn');
      renderCrmView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل CRM', 'bad');
    }
    e.target.value = '';
  });
  root.querySelector('#crm-imp18-commit')?.addEventListener('click', () => {
    const cnt = commitCrmImport(crmUi.importDrafts);
    crmUi.importDrafts = [];
    ctx.store.update(() => {}, `ایمپورت و ادغام ${cnt} پروفایل مشتری CRM (۱۸ ستونی)`);
    showToast(`${faNumber(cnt)} پروفایل با موفقیت ادغام و ذخیره شد.`, 'ok');
    renderCrmView(root, ctx);
  });
  root.querySelector('#crm-pbx-imp')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rows = await readSpreadsheetFile(file);
      const imported = mapRowsToPbxCalls(rows, ctx.store.getState().settings.operatorName || 'خط تلفن');
      if (!imported.length) {
        showToast('ردیف معتبری در فایل PBX یافت نشد.', 'warn');
        return;
      }
      let addedCount = 0;
      crmRepo.mutate((d) => {
        for (const c of imported) {
          const canon = toCanonicalPhone(c.phone);
          if (!canon) continue;
          const timeClean = normalizeCallTime(c.time, c.date);
          const ts = computeCallTimestamp(c.date, timeClean);
          d.pbxCalls.unshift({
            id: c.id,
            phone: canon,
            customerName: c.customerName || '',
            date: c.date,
            time: timeClean,
            ts,
            direction: c.direction === 'outbound' ? 'outbound' : 'inbound',
            durationSec: Math.max(0, Math.round(Number(c.durationSec) || 0)),
            missed: Boolean(c.missed),
            result: c.result || (c.missed ? 'بی‌پاسخ' : 'پاسخ داده شد'),
            topic: c.topic || 'تماس خط تلفن (PBX)',
            operator: c.operator || 'خط فروش',
            extName: c.operator || 'خط فروش',
            summary: c.summary || '',
          });
          addedCount += 1;
        }
      });
      ctx.store.update(() => {}, `ورود ${addedCount} تماس از گزارش مرکز تلفن (PBX)`);
      showToast(`${faNumber(addedCount)} تماس خط تلفن (PBX) وارد شد.`, 'ok');
      renderCrmView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل PBX', 'bad');
    }
    e.target.value = '';
  });
}

/**
 * فرم کامل ثبت گزارش تماس (بخش ۹ + فاز ۱) با جستجوی زنده مشتری، ساعت و مدت مکالمه، قفل نام اپراتور برای غیردسترسی مدیر، یادآوری خودکار و ویرایش سلیقه
 */
function openCallFormModal(ctx, preset = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  if (!hasPermission(role, 'crm.create')) {
    showToast('مجوز ثبت گزارش تماس برای نقش فعلی فعال نیست.', 'bad');
    return;
  }

  const allProfiles = buildAllCustomerProfiles(state);
  const tasteStats = collectTasteAnalytics(allProfiles);
  const canEditOperator = role.isAdmin || hasPermission(role, 'crm.operator_edit');
  const defaultOp = canEditOperator
    ? localStorage.getItem('emperor_last_call_op') || state.settings.operatorName || ''
    : state.settings.operatorName || 'اپراتور';
  const now = new Date();
  const defaultTime =
    normalizeCallTime(preset.time) ||
    `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const defaultDir = preset.direction === 'inbound' ? 'inbound' : 'outbound';
  const defaultDur = Number.isFinite(Number(preset.durationSec)) ? Math.max(0, Math.round(Number(preset.durationSec))) : '';
  const masked = ctx.store.isMoneyMasked();

  openDialog({
    title: '☎️ ثبت گزارش تماس (با جستجوی زنده مشتری و ویرایش سلیقه)',
    html: `
      <form id="call-form-v2" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="cf2-dir">جهت تماس</label>
            <select class="select" id="cf2-dir">
              <option value="outbound" ${defaultDir === 'outbound' ? 'selected' : ''}>📞 خروجی (تماس ما با مشتری)</option>
              <option value="inbound" ${defaultDir === 'inbound' ? 'selected' : ''}>📲 ورودی (تماس مشتری با ما)</option>
            </select>
          </div>
          <div class="field">
            <label for="cf2-phone">شماره تماس (جستجوی زنده) *</label>
            <input class="input ltr" id="cf2-phone" required placeholder="0912..." value="${esc(preset.phone || '')}" />
          </div>
          <div class="field">
            <label for="cf2-name">نام مشتری *</label>
            <input class="input" id="cf2-name" required value="${esc(preset.name || '')}" />
          </div>
          <div class="field">
            <label for="cf2-op">نام اپراتور ${canEditOperator ? '(ذخیره خودکار)' : '(فقط مدیر قابل تغییر)'}</label>
            <input class="input" id="cf2-op" value="${esc(defaultOp)}" ${canEditOperator ? '' : 'readonly'} />
          </div>
          <div class="field">
            <label for="cf2-time">ساعت تماس (HH:MM)</label>
            <input class="input ltr" id="cf2-time" type="time" value="${esc(defaultTime)}" />
          </div>
          <div class="field">
            <label for="cf2-dur">مدت مکالمه (ثانیه)</label>
            <input class="input ltr" id="cf2-dur" type="number" min="0" max="14400" placeholder="مثلاً 120" value="${esc(defaultDur)}" />
          </div>
          <div class="field">
            <label for="cf2-topic">موضوع تماس</label>
            <select class="select" id="cf2-topic">
              ${CALL_TOPICS.map((t) => `<option value="${esc(t)}" ${preset.topic === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="cf2-res">نتیجه تماس</label>
            <select class="select" id="cf2-res">
              ${CALL_RESULTS.map((r) => `<option value="${esc(r)}" ${preset.result === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="cf2-prod">محصول مورد سوال</label>
            <input class="input" id="cf2-prod" placeholder="مثلاً نیم‌بوت چرم هورس" />
          </div>
          <div class="field">
            <label for="cf2-ord">سفارش مربوطه (اختیاری)</label>
            <select class="select" id="cf2-ord"><option value="">— انتخاب سفارش —</option></select>
          </div>
          <div class="field">
            <label for="cf2-rem">یادآوری پیگیری خودکار</label>
            <select class="select" id="cf2-rem">
              <option value="0">نیاز ندارد</option>
              <option value="1">فردا</option>
              <option value="3">۳ روز دیگر</option>
              <option value="7">یک هفته دیگر</option>
            </select>
          </div>
        </div>

        <div id="cf2-live-history" class="card small muted">شماره را وارد کنید تا سابقه خرید و سلیقه مشتری نمایش داده شود.</div>

        <div class="field">
          <label for="cf2-sum">گزارش و توضیحات مکالمه</label>
          <textarea class="textarea" id="cf2-sum" rows="3">${esc(preset.summary || '')}</textarea>
        </div>

        <details class="prof-section">
          <summary class="prof-summary"><span>🎨 ویرایش هم‌زمان سلیقه‌های مشتری حین تماس</span></summary>
          <div class="prof-section-body form-grid-2">
            ${TASTE_FIELDS.map(
              (f) => `
              <div class="field">
                <label for="cf2-t-${esc(f.key)}">${esc(f.label)}</label>
                <input class="input" id="cf2-t-${esc(f.key)}" list="cf2-dl-${esc(f.key)}" placeholder="${esc(f.placeholder)}" />
                <datalist id="cf2-dl-${esc(f.key)}">
                  ${(tasteStats.byField[f.key]?.top25 || []).map((v) => `<option value="${esc(v)}"></option>`).join('')}
                </datalist>
              </div>`
            ).join('')}
          </div>
        </details>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cf2-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ثبت گزارش تماس و ذخیره سلیقه</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      const phoneEl = body.querySelector('#cf2-phone');
      const nameEl = body.querySelector('#cf2-name');
      const ordSel = body.querySelector('#cf2-ord');
      const histBox = body.querySelector('#cf2-live-history');

      const lookupLive = () => {
        const canon = toCanonicalPhone(phoneEl.value);
        const found = canon ? allProfiles.find((x) => x.phone === canon) : null;
        if (!found) {
          histBox.textContent = canon
            ? 'شماره جدید است — با ثبت تماس، پروفایل مخاطب جدید خودکار ساخته می‌شود.'
            : 'شماره موبایل را وارد کنید تا سابقه مشتری نمایش داده شود.';
          ordSel.innerHTML = '<option value="">— انتخاب سفارش —</option>';
          return;
        }
        if (!nameEl.value.trim() && found.hasRealName) nameEl.value = found.name;
        histBox.innerHTML = `
          <strong>${esc(found.name)} (#${faNumber(found.code)})</strong> · ${faNumber(found.orderCount)} سفارش (${esc(fmtMoney(found.netSales, masked))}) · سطح ${esc(found.tier)}
          <div class="muted mt-1">${esc(found.smartNote)}</div>
        `;
        ordSel.innerHTML = `<option value="">— انتخاب سفارش —</option>${found.orders
          .map((o) => `<option value="${esc(o.id)}">#${faNumber(o.stableCode)} · ${esc(o.product)} (${displayJalali(o.date)})</option>`)
          .join('')}`;
        for (const f of TASTE_FIELDS) {
          const inp = body.querySelector(`#cf2-t-${f.key}`);
          if (inp && !inp.value && found.taste[f.key]) inp.value = found.taste[f.key];
        }
      };

      phoneEl.addEventListener('input', lookupLive);
      lookupLive();

      body.querySelector('#cf2-cancel')?.addEventListener('click', close);
      body.querySelector('#call-form-v2')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const canon = toCanonicalPhone(phoneEl.value);
        if (!canon) {
          showToast('لطفاً شماره موبایل معتبر ایران وارد کنید.', 'bad');
          return;
        }
        const submitNow = new Date();
        const today = toJalaliISO(submitNow);
        const rawTimeInput = body.querySelector('#cf2-time')?.value || '';
        const timeStr =
          normalizeCallTime(rawTimeInput) ||
          `${String(submitNow.getHours()).padStart(2, '0')}:${String(submitNow.getMinutes()).padStart(2, '0')}`;
        const ts = computeCallTimestamp(today, timeStr) || submitNow.getTime();
        const durationSec = Math.max(0, Math.round(Number(body.querySelector('#cf2-dur')?.value) || 0));

        const op = canEditOperator
          ? cleanText(body.querySelector('#cf2-op').value, 50) || state.settings.operatorName || 'اپراتور'
          : state.settings.operatorName || 'اپراتور';
        if (canEditOperator) {
          try {
            localStorage.setItem('emperor_last_call_op', op);
          } catch {
            // ignore
          }
        }

        const customerName = cleanText(nameEl.value, 80) || 'مخاطب جدید';
        const topic = body.querySelector('#cf2-topic').value;
        const result = body.querySelector('#cf2-res').value;
        const remDays = Number(body.querySelector('#cf2-rem').value) || 0;
        const summary = cleanText(body.querySelector('#cf2-sum').value, 500);
        const productAsked = cleanText(body.querySelector('#cf2-prod').value, 100);
        const orderId = body.querySelector('#cf2-ord').value;
        const direction = body.querySelector('#cf2-dir').value;

        ctx.store.update((s) => {
          s.calls.unshift({
            id: uid('call'),
            date: today,
            time: timeStr,
            ts,
            direction,
            durationSec,
            operator: op,
            customerName,
            phone: formatDisplayPhone(canon),
            topic,
            productAsked,
            orderId,
            result,
            followUpDate: remDays > 0 ? addDaysToJalali(today, remDays) : '',
            followUpDone: result === 'سفارش ثبت شد' || result === 'پاسخ داده شد',
            missed: result === 'بی‌پاسخ' || result === 'عدم پاسخ',
            summary: productAsked ? `[${productAsked}] ${summary}` : summary,
          });
        }, `ثبت گزارش تماس (${topic}) با ${customerName}`);

        // ذخیره هم‌زمان مخاطب جدید، یادآوری خودکار و سلیقه‌های ویرایش‌شده
        crmRepo.mutate((d) => {
          crmRepo.ensureCustomerCode(canon);
          const curCx = d.cx[canon] || { name: '', city: '', instagram: '', note: '', expenses: [], del: false };
          if (!curCx.name && customerName) curCx.name = customerName;
          curCx.del = false;
          d.cx[canon] = curCx;

          const curCd = d.cd[canon] || { sourceMask: 8, taste: {}, notes: [] };
          curCd.sourceMask = (curCd.sourceMask || 0) | 8;
          curCd.taste = curCd.taste || {};
          for (const f of TASTE_FIELDS) {
            const v = cleanText(body.querySelector(`#cf2-t-${f.key}`)?.value, 160);
            if (v) curCd.taste[f.key] = v;
          }
          if (summary) {
            curCd.notes = Array.isArray(curCd.notes) ? curCd.notes : [];
            curCd.notes.unshift({ date: today, text: `${topic}: ${summary}` });
          }
          d.cd[canon] = curCd;

          if (remDays > 0) {
            d.rem.unshift({
              id: uid('rem'),
              phone: canon,
              date: addDaysToJalali(today, remDays),
              text: `${topic}${summary ? ` — ${summary.slice(0, 80)}` : ''}`,
              done: false,
            });
          }
        });

        close();
        showToast('گزارش تماس، سلیقه و یادآوری پیگیری ثبت شد.', 'ok');
      });
    },
  });
}

export {
  setCrmInitialState,
  renderCrmView,
  openCallFormModal,
  renderCallAnalyticsPanels,
  bindCallAnalyticsEvents,
};
