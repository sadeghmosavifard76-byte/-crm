/**
 * پنجره بزرگ و جامع «پروفایل واحد مشتری» (بخش‌های ۲، ۳، ۵، ۶، ۷، ۸، ۹)
 *
 * ویژگی‌ها:
 * - دیالوگ عریض دسترسی‌پذیر (<dialog>) با بخش‌های تاشو (<details>) و حفظ وضعیت باز/بسته
 * - اولین بخش تاشو همیشه «سفارش‌ها و سابقه خرید» با ویرایش کامل مالی هر سفارش (پرداخت، مرجوعی، تعویض، کنسل، بیعانه، هزینه)
 * - بازرسم خودکار و فوری بلافاصله پس از هر تغییر
 */

import { esc, safeUrl, cleanText, uid } from '../core/security.js';
import { faNumber, formatToman, parseAmount, toJalaliISO, displayJalali } from '../core/jalali.js';
import { crmRepo, buildAllCustomerProfiles, buildCustomerTimeline, collectTasteAnalytics, splitTasteValues, parseBirthdayInput, addDaysToJalali, daysBetweenJalali, toCanonicalPhone, OM_PAYMENT_LABELS, TASTE_FIELDS } from '../core/crmEngine.js';
import { ORDER_STATUSES } from '../core/store.js';
import { accRepo, Reports, Calc, EXPENSE_CATEGORIES, getAccountingContextHelpers } from '../core/accountingEngine.js';
import { buildMessengerUrl } from '../services/messaging.js';
import { attachTomanFormatter, attachJalaliPickers } from '../ui/jalaliPicker.js';
import { showToast } from '../ui/feedback.js';

const EXP_CAT_MAP = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.key, c]));

let activeProfileDialog = null;
let activeProfilePhone = '';
let timelineFilter = 'all'; // 'all' | 'call' | 'message' | 'order' | 'note' | 'edit'
let timelineLimit = 50;

function classifyReminderGroup(remDate, today) {
  const diff = daysBetweenJalali(remDate, today);
  if (diff === null) return 'later';
  if (diff > 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff >= -7) return 'week';
  return 'later';
}

function callResultTone(res) {
  if (res === 'بی‌پاسخ' || res === 'عدم پاسخ') return 'bad';
  if (res === 'نیاز به پیگیری' || res === 'درخواست پیگیری مجدد') return 'warn';
  return 'ok';
}

function refreshOpenCustomerProfile(ctx) {
  if (activeProfileDialog?.open && activeProfilePhone) {
    renderProfileIntoDialog(activeProfileDialog, activeProfilePhone, ctx);
  }
}

function openCustomerProfileModal(ctx, phoneOrRaw) {
  const canon = toCanonicalPhone(phoneOrRaw);
  if (!canon) {
    showToast('شماره موبایل معتبر نیست.', 'warn');
    return;
  }

  if (!activeProfileDialog) {
    activeProfileDialog = document.createElement('dialog');
    activeProfileDialog.className = 'app-dialog profile-dialog';
    activeProfileDialog.addEventListener('click', (e) => {
      if (e.target === activeProfileDialog) activeProfileDialog.close();
    });
    activeProfileDialog.addEventListener('close', () => {
      activeProfilePhone = '';
    });
    document.body.appendChild(activeProfileDialog);
  }

  activeProfilePhone = canon;
  timelineFilter = 'all';
  timelineLimit = 50;
  renderProfileIntoDialog(activeProfileDialog, canon, ctx);
  if (!activeProfileDialog.open) {
    activeProfileDialog.showModal();
  }
}

function renderProfileIntoDialog(dialog, canonPhone, ctx) {
  const state = ctx.store.getState();
  const allProfiles = buildAllCustomerProfiles(state);
  const p = allProfiles.find((x) => x.phone === canonPhone);
  if (!p) {
    dialog.close();
    return;
  }

  const tasteStats = collectTasteAnalytics(allProfiles);
  const openMap = crmRepo.getDetailsOpenState();
  const today = toJalaliISO();
  const unshippedCnt = p.orders.filter((o) => o.unshipped).length;
  const masked = ctx.store.isMoneyMasked();
  const fmtT = (v) => (masked ? '•••' : formatToman(v));

  const accData = accRepo.getData();
  const { omMap } = getAccountingContextHelpers();
  const linkedAccExpenses = Reports.getCustomerLinkedExpenses(accData, canonPhone);
  const linkedAccTotal = linkedAccExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const autoBp = Calc.computeAutoApproxBuyBp(
    (state.orders || []).filter((o) => !o.archived),
    accData.orderFin,
    omMap
  );
  let custOrdersProfit = 0;
  for (const o of p.orders) {
    const r = Calc.calculateOrderFinancial(o, accData.settings, accData.orderFin?.[o.id] || {}, o.om || {}, autoBp);
    if (!r.cancelled && !r.depositOnly) custOrdersProfit += r.profit;
  }
  const combinedCustomerCosts = p.manualCostsTotal + linkedAccTotal;
  const netProfitFromCustomer = custOrdersProfit - combinedCustomerCosts;

  const fullTimeline = buildCustomerTimeline(p, state);
  const timelineFiltered = timelineFilter === 'all' ? fullTimeline : fullTimeline.filter((t) => t.type === timelineFilter);
  const timelineVisible = timelineFiltered.slice(0, timelineLimit);
  const TL_CHIPS = [
    { key: 'all', label: `همه (${faNumber(fullTimeline.length)})` },
    { key: 'call', label: `تماس (${faNumber(fullTimeline.filter((x) => x.type === 'call').length)})` },
    { key: 'message', label: `پیام (${faNumber(fullTimeline.filter((x) => x.type === 'message').length)})` },
    { key: 'order', label: `سفارش (${faNumber(fullTimeline.filter((x) => x.type === 'order').length)})` },
    { key: 'note', label: `یادداشت (${faNumber(fullTimeline.filter((x) => x.type === 'note').length)})` },
    { key: 'edit', label: `ویرایش (${faNumber(fullTimeline.filter((x) => x.type === 'edit').length)})` },
  ];

  // گروه‌بندی یادآوری‌ها
  const remGroups = { overdue: [], today: [], week: [], later: [] };
  for (const r of p.reminders) {
    if (r.done) continue;
    remGroups[classifyReminderGroup(r.date, today)].push(r);
  }

  // ساخت خلاصه ۳ ردیفی سلیقه‌ها (بخش ۶)
  const saidLikes = [
    ...splitTasteValues(p.taste.favProduct),
    ...splitTasteValues(p.taste.style),
    ...splitTasteValues(p.taste.color),
    ...splitTasteValues(p.taste.criteria),
    ...splitTasteValues(p.taste.reason),
  ];
  const boughtChips = [
    ...p.topProducts.slice(0, 6).map(([n, c]) => `${n} ×${faNumber(c)}`),
    ...p.topColors.slice(0, 4).map(([n, c]) => `رنگ ${n} ×${faNumber(c)}`),
    ...p.topSizes.slice(0, 4).map(([n, c]) => `سایز ${faNumber(n)} ×${faNumber(c)}`),
  ];
  const excludeChips = splitTasteValues(p.taste.excludes, true);

  // جعبه باشگاه مشتریان (بخش ۵)
  const clubTone = p.tier === 'Gold' ? 'gold' : p.tier === 'Pro' ? 'info' : 'muted';
  const clubStatusLine =
    p.successfulCount === 0
      ? 'هنوز خرید موفق امتیازدار ندارد.'
      : p.nextTier && p.nextTier.remaining > 0
        ? `${faNumber(p.nextTier.remaining)} امتیاز تا سطح ${p.nextTier.name}`
        : 'در بالاترین سطح باشگاه (Gold) قرار دارد 👑';

  dialog.innerHTML = `
    <div class="dialog-header">
      <div class="stack">
        <div class="toolbar">
          <h2>${esc(p.name)}</h2>
          <span class="pill pill-muted">کد مشتری: ${faNumber(p.code)}</span>
          <span class="mono ltr small">${esc(p.displayPhone)}</span>
        </div>
        <div class="toolbar">
          ${p.tags.map((t) => `<span class="pill pill-${esc(t.tone)}">${esc(t.label)}</span>`).join('')}
          ${p.city ? `<span class="small muted">📍 ${esc(p.city)}</span>` : ''}
          ${p.instagram ? `<span class="small muted ltr">@${esc(p.instagram)}</span>` : ''}
        </div>
      </div>
      <div class="toolbar">
        <a class="btn btn-sm" href="${safeUrl(`tel:${p.displayPhone}`)}" title="تماس مستقیم">📞 تماس</a>
        <a class="btn btn-sm" href="${safeUrl(buildMessengerUrl('sms', p.displayPhone, ''))}" title="پیامک">💬 پیامک</a>
        <a class="btn btn-sm btn-primary" href="${safeUrl(buildMessengerUrl('whatsapp', p.displayPhone, `سلام ${p.name} عزیز 🌹`))}" target="_blank" rel="noopener noreferrer">🟢 واتساپ</a>
        <button type="button" class="icon-btn" id="prof-close-x" aria-label="بستن پروفایل">✕</button>
      </div>
    </div>

    <div class="dialog-body">
      <!-- 2. کارت‌های KPI مالی + سود خالص از این مشتری -->
      <section class="kpi-grid">
        <div class="kpi-card info">
          <span class="kpi-label">خرید ناخالص</span>
          <strong class="kpi-value">${fmtT(p.grossSales)}</strong>
          <span class="kpi-sub">${faNumber(p.orderCount)} سفارش غیرکنسل${p.cancelCount ? ` · ${faNumber(p.cancelCount)} کنسلی` : ''}</span>
        </div>
        <div class="kpi-card warn">
          <span class="kpi-label">مرجوعی / تعویض</span>
          <strong class="kpi-value">${fmtT(p.totalReturns)}</strong>
          <span class="kpi-sub">${faNumber(p.returnCount)} مرجوعی · ${faNumber(p.exchangeCount)} تعویض</span>
        </div>
        <div class="kpi-card ok">
          <span class="kpi-label">فروش خالص</span>
          <strong class="kpi-value">${fmtT(p.netSales)}</strong>
        </div>
        <div class="kpi-card bad">
          <span class="kpi-label">هزینه‌های ما</span>
          <strong class="kpi-value">${fmtT(p.totalCosts + linkedAccTotal)}</strong>
          <span class="kpi-sub">سفارش: ${fmtT(p.orderCostsTotal)} · دستی/حسابداری: ${fmtT(combinedCustomerCosts)}</span>
        </div>
        <div class="kpi-card ${netProfitFromCustomer >= 0 ? 'ok' : 'bad'}">
          <span class="kpi-label">سود خالص از این مشتری</span>
          <strong class="kpi-value">${fmtT(netProfitFromCustomer)}</strong>
          <span class="kpi-sub">سود سفارش‌ها (${fmtT(custOrdersProfit)}) − هزینه‌های مشتری</span>
        </div>
      </section>

      <!-- 3. جعبه باشگاه مشتریان -->
      <section class="card club-box club-${esc(clubTone)}">
        <div class="toolbar justify-between">
          <div>
            <strong>🏅 باشگاه مشتریان: سطح ${esc(p.tier)} · ${faNumber(p.points)} امتیاز</strong>
            <div class="small muted">
              فرمول: (${faNumber(p.successfulCount)} خرید موفق × ۵) + (${faNumber(Math.floor(p.pointsEligibleAmount / 1000000))} امتیاز از مبلغ خرید) · ${esc(clubStatusLine)}
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-gold" id="prof-club-msg">🏅 ارسال پیام امتیاز و جایگاه</button>
        </div>
      </section>

      <!-- 4. یادداشت هوشمند خودکار -->
      <section class="card smart-note-box">
        <strong>💡 تحلیل هوشمند خودکار</strong>
        <p class="small mt-1">${esc(p.smartNote)}</p>
      </section>

      <!-- 5. منابع اطلاعات + تولد کامل و سن -->
      <section class="toolbar justify-between card">
        <div class="toolbar">
          <span class="small fw-bold">منابع اطلاعات:</span>
          ${
            p.sources.length
              ? p.sources.map((s) => `<span class="pill pill-muted">${esc(s)}</span>`).join('')
              : '<span class="small muted">ثبت دستی</span>'
          }
        </div>
        <div class="small">
          🎂 تولد: <strong>${esc(p.birthday.full || p.birthday.mmdd || 'ثبت‌نشده')}</strong>
          ${p.age ? ` (سن: ${faNumber(p.age)} سال)` : ''}
          ${p.daysToBirthday !== null ? ` · ${p.daysToBirthday === 0 ? 'امروز!' : `${faNumber(p.daysToBirthday)} روز دیگر`}` : ''}
        </div>
      </section>

      <!-- 10 (اولین بخش تاشو همیشه). سفارش‌ها و سابقه خرید -->
      <details class="prof-section" data-sec="orders" ${openMap.orders !== false ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🧾 سفارش‌ها و سابقه خرید (${faNumber(p.orders.length)})</span>
          ${unshippedCnt > 0 ? `<span class="pill pill-warn">${faNumber(unshippedCnt)} ارسال‌نشده</span>` : ''}
        </summary>
        <div class="prof-section-body stack">
          ${
            p.orders.length
              ? p.orders
                  .map((o) => {
                    const st = ORDER_STATUSES[o.status] || { label: o.status, tone: 'muted' };
                    return `
                  <article class="order-card">
                    <div class="order-card-top">
                      <div>
                        <strong>سفارش #${faNumber(o.stableCode)} · ${esc(o.product)}</strong>
                        <div class="small muted">
                          ${displayJalali(o.date)} · ${esc(o.color || '—')} / سایز ${esc(o.size || '—')} · پرداخت: ${esc(OM_PAYMENT_LABELS[o.om.payment] || 'ثبت‌نشده')}
                        </div>
                      </div>
                      <div class="toolbar">
                        <span class="pill pill-${esc(o.om.cancelled ? 'bad' : st.tone)}">${esc(o.om.cancelled ? 'کنسل‌شده' : st.label)}</span>
                        ${o.om.depositOnly ? '<span class="pill pill-warn">فقط بیعانه</span>' : ''}
                      </div>
                    </div>
                    <div class="toolbar justify-between small">
                      <span>مبلغ: <strong>${fmtT(o.amountToman)}</strong> · هزینه سفارش: ${fmtT(o.om.orderCost)}</span>
                      ${o.returned ? `<span class="pill pill-warn">برگشتی: ${fmtT(o.returned)}</span>` : ''}
                    </div>
                    ${o.exchangeSummary ? `<div class="small pill pill-gold">${esc(o.exchangeSummary)}</div>` : ''}
                    <div class="order-actions">
                      <button type="button" class="btn btn-sm btn-primary" data-prof-edit-om="${esc(o.id)}">✏️ ویرایش مالی / مرجوعی / تعویض</button>
                      <button type="button" class="btn btn-sm" data-prof-open-ord="${esc(o.id)}">📦 جزئیات کامل و بارکد</button>
                      <button type="button" class="btn btn-sm btn-danger" data-prof-del-ord="${esc(o.id)}">🗄️ حذف/بایگانی سفارش</button>
                    </div>
                  </article>`;
                  })
                  .join('')
              : '<p class="muted small">هنوز سفارشی برای این شماره ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 6. سلیقه‌ها -->
      <details class="prof-section" data-sec="taste" ${openMap.taste ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🎨 سلیقه‌ها و ذائقه خرید</span>
          <span class="pill ${p.hasTaste ? 'pill-ok' : 'pill-muted'}">${p.hasTaste ? 'ثبت‌شده' : 'خالی'}</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="taste-summary-box stack">
            <div class="small">
              <strong>❤️ علاقه‌هایی که مشتری گفته:</strong>
              ${saidLikes.length ? saidLikes.map((x) => `<span class="pill pill-info">${esc(x)}</span>`).join(' ') : '<span class="muted">ثبت نشده</span>'}
            </div>
            <div class="small">
              <strong>🛒 چیزهایی که خریده:</strong>
              ${boughtChips.length ? boughtChips.map((x) => `<span class="pill pill-ok">${esc(x)}</span>`).join(' ') : '<span class="muted">خریدی ثبت نشده</span>'}
            </div>
            <div class="small">
              <strong>🚫 حذفی‌ها (چیزهایی که نمی‌خواهد):</strong>
              ${excludeChips.length ? excludeChips.map((x) => `<span class="pill pill-bad">${esc(x)}</span>`).join(' ') : '<span class="muted">موردی ثبت نشده</span>'}
            </div>
          </div>

          <form id="prof-taste-form" class="stack">
            <div class="form-grid-2">
              ${TASTE_FIELDS.map(
                (f) => `
                <div class="field">
                  <label for="pt-${esc(f.key)}">${esc(f.label)}</label>
                  <input class="input" id="pt-${esc(f.key)}" list="ptl-${esc(f.key)}" placeholder="${esc(f.placeholder)}" value="${esc(p.taste[f.key] || '')}" />
                  <datalist id="ptl-${esc(f.key)}">
                    ${(tasteStats.byField[f.key]?.top25 || []).map((v) => `<option value="${esc(v)}"></option>`).join('')}
                  </datalist>
                </div>`
              ).join('')}
            </div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره سلیقه‌ها</button>
            </div>
          </form>
        </div>
      </details>

      <!-- 7. اطلاعات پایه و تولد -->
      <details class="prof-section" data-sec="info" ${openMap.info ? 'open' : ''}>
        <summary class="prof-summary">
          <span>👤 اطلاعات پایه، اینستاگرام و تولد</span>
        </summary>
        <div class="prof-section-body">
          <form id="prof-info-form" class="stack">
            <div class="form-grid-2">
              <div class="field"><label for="pi-name">نام مشتری (اولویت بالا)</label><input class="input" id="pi-name" value="${esc(p.hasRealName ? p.name : '')}" /></div>
              <div class="field"><label for="pi-city">شهر</label><input class="input" id="pi-city" value="${esc(p.city)}" /></div>
              <div class="field"><label for="pi-ig">آیدی اینستاگرام (بدون @)</label><input class="input ltr" id="pi-ig" value="${esc(p.instagram)}" /></div>
              <div class="field">
                <label for="pi-bday">تولد (ماه/روز یا سال/ماه/روز)</label>
                <input class="input ltr" id="pi-bday" placeholder="مثلاً 09/14 یا 1374/09/14" value="${esc(p.birthday.full || p.birthday.mmdd)}" />
              </div>
              <div class="field"><label for="pi-next">تاریخ تماس بعدی</label>
                <div class="toolbar">
                  <input class="input ltr flex-1" id="pi-next" value="${esc(p.nextCall)}" />
                  <button type="button" class="btn btn-sm" data-jalali-trigger="pi-next" aria-label="تقویم">📅</button>
                </div>
              </div>
              <div class="field"><label for="pi-fb">پیشنهاد و انتقاد مشتری</label><input class="input" id="pi-fb" value="${esc(p.feedback)}" /></div>
            </div>
            <div class="field"><label for="pi-note">یادداشت اصلی پروفایل</label><textarea class="textarea" id="pi-note">${esc(p.note)}</textarea></div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">💾 ذخیره اطلاعات</button>
            </div>
          </form>
        </div>
      </details>

      <!-- 8. یادآوری تماس -->
      <details class="prof-section" data-sec="reminders" ${openMap.reminders ? 'open' : ''}>
        <summary class="prof-summary">
          <span>⏰ یادآوری تماس (${faNumber(p.openReminders.length)} باز)</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="toolbar">
            <span class="small muted">انتخاب سریع:</span>
            <button type="button" class="btn btn-sm" data-rem-quick="1">فردا</button>
            <button type="button" class="btn btn-sm" data-rem-quick="3">۳ روز</button>
            <button type="button" class="btn btn-sm" data-rem-quick="7">هفته</button>
            <button type="button" class="btn btn-sm" data-rem-quick="14">۲ هفته</button>
            <button type="button" class="btn btn-sm" data-rem-quick="30">ماه</button>
          </div>
          <form id="prof-rem-form" class="toolbar">
            <input class="input ltr w-date" id="pr-date" value="${esc(addDaysToJalali(today, 1))}" required />
            <button type="button" class="btn btn-sm" data-jalali-trigger="pr-date" aria-label="تقویم">📅</button>
            <input class="input flex-1" id="pr-text" placeholder="موضوع یادآوری تماس..." required />
            <button type="submit" class="btn btn-primary btn-sm">＋ ثبت یادآوری</button>
          </form>

          ${renderReminderGroupHtml('🔴 عقب‌افتاده', remGroups.overdue, 'bad')}
          ${renderReminderGroupHtml('🟡 امروز', remGroups.today, 'warn')}
          ${renderReminderGroupHtml('🔵 ۷ روز آینده', remGroups.week, 'info')}
          ${renderReminderGroupHtml('⚪ بعدتر', remGroups.later, 'muted')}
          ${p.openReminders.length === 0 ? '<p class="muted small">یادآوری بازی برای این مشتری ثبت نشده است.</p>' : ''}
        </div>
      </details>

      <!-- 9. تماس‌ها (۱۲ تماس آخر) -->
      <details class="prof-section" data-sec="calls" ${openMap.calls ? 'open' : ''}>
        <summary class="prof-summary">
          <span>📞 تماس‌ها (${faNumber(p.callsStats.total)})</span>
          <span class="small muted">پاسخ: ${faNumber(p.callsStats.answered)} · بی‌پاسخ: ${faNumber(p.callsStats.missed)}</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="toolbar justify-end">
            <button type="button" class="btn btn-primary btn-sm" id="prof-add-call">＋ ثبت تماس جدید</button>
          </div>
          ${
            p.calls.length
              ? p.calls
                  .slice(0, 12)
                  .map(
                    (c) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${c.direction === 'inbound' ? '📲 ورودی' : '📞 خروجی'} · ${esc(c.topic)}</strong>
                      <div class="small muted">${displayJalali(c.date)} ${esc(c.time || '')} · اپراتور: ${esc(c.operator || '—')}</div>
                    </div>
                    <span class="pill pill-${esc(callResultTone(c.result))}">${esc(c.result || '—')}</span>
                  </div>
                  <div class="small">${esc(c.summary || 'بدون توضیح')}</div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تماسی برای این مشتری ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 11. هزینه‌های ما برای این مشتری -->
      <details class="prof-section" data-sec="expenses" ${openMap.expenses ? 'open' : ''}>
        <summary class="prof-summary">
          <span>💸 هزینه‌های ما برای این مشتری (${faNumber(p.manualExpenses.length + linkedAccExpenses.length)})</span>
          <span class="pill pill-muted">${fmtT(combinedCustomerCosts)}</span>
        </summary>
        <div class="prof-section-body stack">
          <form id="prof-exp-form" class="toolbar">
            <input class="input flex-1" id="pe-title" placeholder="شرح هزینه (مثلاً ارسال هدیه، پیک اختصاصی...)" required />
            <input class="input ltr w-date" id="pe-date" value="${esc(today)}" />
            <input class="input ltr w-date" id="pe-amt" data-toman-input placeholder="مبلغ (تومان)" required />
            <button type="submit" class="btn btn-primary btn-sm">＋ افزودن</button>
          </form>
          ${
            linkedAccExpenses.length
              ? `<div class="stack">
                  <strong class="small muted">ثبت‌شده از بخش حسابداری (${faNumber(linkedAccExpenses.length)})</strong>
                  ${linkedAccExpenses
                    .map((ex) => {
                      const cat = EXP_CAT_MAP[ex.type] || { label: ex.type || 'سایر', icon: '🧾' };
                      return `<div class="toolbar justify-between item-check-row">
                        <span>
                          <span class="pill pill-info">${esc(cat.icon)} ${esc(cat.label)}</span>
                          <strong>${esc(ex.note || ex.title || 'هزینه')}</strong>
                          <span class="small muted">(${displayJalali(ex.date)})</span>
                        </span>
                        <strong>${fmtT(ex.amount)}</strong>
                      </div>`;
                    })
                    .join('')}
                </div>`
              : ''
          }
          ${
            p.manualExpenses.length
              ? p.manualExpenses
                  .map(
                    (ex) => `
                <div class="toolbar justify-between item-check-row">
                  <span><strong>${esc(ex.title)}</strong> <span class="small muted">(${displayJalali(ex.date)})</span></span>
                  <span class="toolbar">
                    <strong>${fmtT(ex.amount)}</strong>
                    <button type="button" class="btn btn-sm btn-danger" data-del-cxexp="${esc(ex.id)}">حذف</button>
                  </span>
                </div>`
                  )
                  .join('')
              : linkedAccExpenses.length === 0
                ? '<p class="muted small">هزینه‌ای برای این مشتری ثبت نشده است.</p>'
                : ''
          }
        </div>
      </details>

      <!-- 12. تاریخچه خط تلفن (PBX) تا ۲۵ تماس -->
      <details class="prof-section" data-sec="pbx" ${openMap.pbx ? 'open' : ''}>
        <summary class="prof-summary">
          <span>☎️ تاریخچه تماس با خط تلفن (PBX) (${faNumber(p.pbxCalls.length)})</span>
        </summary>
        <div class="prof-section-body stack">
          ${
            p.pbxCalls.length
              ? p.pbxCalls
                  .map(
                    (x) => `
                <div class="toolbar justify-between item-check-row small">
                  <span>
                    ${x.direction === 'inbound' ? '📥 ورودی' : '📤 خروجی'} · ${displayJalali(x.date)} ${esc(x.time || '')}
                    ${x.extName ? `· ${esc(x.extName)}` : ''}
                  </span>
                  <span class="pill ${x.missed ? 'pill-bad' : 'pill-ok'}">
                    ${x.missed ? 'بی‌پاسخ' : `${faNumber(x.durationSec || 0)} ثانیه`}
                  </span>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">تماس خط تلفنی برای این شماره ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 12b. خط زمانی واحد فعالیت مشتری (Timeline) -->
      <details class="prof-section" data-sec="timeline" ${openMap.timeline !== false ? 'open' : ''}>
        <summary class="prof-summary">
          <span>🕒 خط زمانی فعالیت مشتری (${faNumber(fullTimeline.length)} رویداد)</span>
          <span class="small muted">جدیدترین اول · تماس، پیام، سفارش، یادداشت و ویرایش</span>
        </summary>
        <div class="prof-section-body stack">
          <div class="chip-bar">
            ${TL_CHIPS.map(
              (c) => `<button type="button" class="chip ${timelineFilter === c.key ? 'active' : ''}" data-tl-flt="${esc(c.key)}">${esc(c.label)}</button>`
            ).join('')}
          </div>
          ${
            timelineVisible.length
              ? `<div class="stack">
                  ${timelineVisible
                    .map(
                      (ev) => `<div class="order-card">
                        <div class="order-card-top">
                          <div class="toolbar">
                            <span class="pill pill-${esc(ev.tone)}">${esc(ev.icon)} ${esc(ev.typeLabel)}</span>
                            <strong>${esc(ev.title)}</strong>
                          </div>
                          <span class="small muted">
                            ${ev.date ? displayJalali(ev.date) : '—'}${ev.time ? ` · ${esc(faNumber(ev.time))}` : ''} · توسط: <strong>${esc(ev.actor || 'سیستم')}</strong>
                          </span>
                        </div>
                        ${ev.detail ? `<div class="small muted">${esc(ev.detail)}</div>` : ''}
                      </div>`
                    )
                    .join('')}
                </div>
                ${
                  timelineFiltered.length > timelineVisible.length
                    ? `<div class="toolbar justify-center mt-2">
                         <button type="button" class="btn btn-sm btn-primary" id="prof-tl-more">
                           نمایش بیشتر (${faNumber(timelineFiltered.length - timelineVisible.length)} رویداد دیگر)
                         </button>
                       </div>`
                    : ''
                }`
              : '<p class="muted small">رویدادی در این دسته برای مشتری ثبت نشده است.</p>'
          }
        </div>
      </details>

      <!-- 13. دکمه‌های پایین پروفایل -->
      <div class="toolbar justify-between mt-2">
        <div class="toolbar">
          ${
            !p.isBuyer
              ? '<button type="button" class="btn btn-sm btn-danger" id="prof-soft-del">🗑️ حذف مخاطب غیرخریدار</button>'
              : '<span class="small muted">مشتریان دارای سفارش حذف نمی‌شوند (حفاظت داده).</span>'
          }
        </div>
        <button type="button" class="btn" id="prof-close-btn">بستن پروفایل</button>
      </div>
    </div>
  `;

  // ذخیره خودکار وضعیت باز/بسته هر details
  dialog.querySelectorAll('details[data-sec]').forEach((det) => {
    det.addEventListener('toggle', () => {
      crmRepo.setDetailOpenState(det.dataset.sec, det.open);
    });
  });

  attachJalaliPickers(dialog);
  attachTomanFormatter(dialog);

  dialog.querySelector('#prof-close-x')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('#prof-close-btn')?.addEventListener('click', () => dialog.close());

  dialog.querySelectorAll('[data-tl-flt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      timelineFilter = btn.dataset.tlFlt || 'all';
      timelineLimit = 50;
      renderProfileIntoDialog(dialog, canonPhone, ctx);
    });
  });
  dialog.querySelector('#prof-tl-more')?.addEventListener('click', () => {
    timelineLimit += 50;
    renderProfileIntoDialog(dialog, canonPhone, ctx);
  });

  // ارسال پیام امتیاز و جایگاه باشگاه
  dialog.querySelector('#prof-club-msg')?.addEventListener('click', () => {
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
            : 'شما در بالاترین سطح (Gold) هستید 👑',
        code: p.code,
      },
    });
  });

  // ذخیره اطلاعات پایه و تولد
  dialog.querySelector('#prof-info-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = cleanText(dialog.querySelector('#pi-name').value, 80);
    const city = cleanText(dialog.querySelector('#pi-city').value, 50);
    const instagram = cleanText(dialog.querySelector('#pi-ig').value, 50).replace(/^@+/, '');
    const bRaw = cleanText(dialog.querySelector('#pi-bday').value, 20);
    const nextCall = cleanText(dialog.querySelector('#pi-next').value, 20);
    const feedback = cleanText(dialog.querySelector('#pi-fb').value, 300);
    const note = cleanText(dialog.querySelector('#pi-note').value, 500);
    const bp = parseBirthdayInput(bRaw);

    crmRepo.mutate((d) => {
      const curCx = d.cx[canonPhone] || { expenses: [], del: false };
      d.cx[canonPhone] = { ...curCx, name, city, instagram, note, del: false };
      if (bp.mmdd) d.crm[canonPhone] = { mmdd: bp.mmdd, full: bp.full };
      else if (!bRaw) delete d.crm[canonPhone];

      const curCd = d.cd[canonPhone] || { sourceMask: 1, taste: {}, notes: [] };
      curCd.nextCall = nextCall;
      curCd.feedback = feedback;
      if (bp.mmdd) curCd.sourceMask = (curCd.sourceMask || 0) | 2;
      d.cd[canonPhone] = curCd;
    });

    showToast('اطلاعات مشتری و تولد ذخیره شد.', 'ok');
    renderProfileIntoDialog(dialog, canonPhone, ctx);
  });

  // ذخیره سلیقه‌ها
  dialog.querySelector('#prof-taste-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nextTaste = {};
    for (const f of TASTE_FIELDS) {
      nextTaste[f.key] = cleanText(dialog.querySelector(`#pt-${f.key}`)?.value, 160);
    }
    crmRepo.mutate((d) => {
      const curCd = d.cd[canonPhone] || { sourceMask: 8, taste: {}, notes: [] };
      curCd.taste = nextTaste;
      d.cd[canonPhone] = curCd;
    });
    showToast('سلیقه‌های مشتری ذخیره شد.', 'ok');
    renderProfileIntoDialog(dialog, canonPhone, ctx);
  });

  // دکمه‌های سریع تاریخ یادآوری
  dialog.querySelectorAll('[data-rem-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.dataset.remQuick);
      const dateInput = dialog.querySelector('#pr-date');
      if (dateInput) dateInput.value = addDaysToJalali(today, days);
      dialog.querySelector('#pr-text')?.focus();
    });
  });

  // ثبت یادآوری جدید
  dialog.querySelector('#prof-rem-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const date = cleanText(dialog.querySelector('#pr-date').value, 20) || today;
    const text = cleanText(dialog.querySelector('#pr-text').value, 200);
    if (!text) return;
    crmRepo.mutate((d) => {
      d.rem.unshift({ id: uid('rem'), phone: canonPhone, date, text, done: false });
    });
    showToast('یادآوری تماس ثبت شد.', 'ok');
    renderProfileIntoDialog(dialog, canonPhone, ctx);
  });

  // انجام شدن یادآوری
  dialog.querySelectorAll('[data-rem-done]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.remDone;
      crmRepo.mutate((d) => {
        const item = d.rem.find((r) => r.id === id);
        if (item) item.done = true;
      });
      showToast('یادآوری انجام‌شده ثبت شد.', 'ok');
      renderProfileIntoDialog(dialog, canonPhone, ctx);
    });
  });

  // ثبت تماس از داخل پروفایل
  dialog.querySelector('#prof-add-call')?.addEventListener('click', () => {
    ctx.actions.openCallForm({ phone: p.displayPhone, name: p.name });
  });

  // افزودن هزینه دستی مشتری
  dialog.querySelector('#prof-exp-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = cleanText(dialog.querySelector('#pe-title').value, 100);
    const date = cleanText(dialog.querySelector('#pe-date').value, 20) || today;
    const amount = parseAmount(dialog.querySelector('#pe-amt').value);
    if (!title || amount <= 0) return;
    crmRepo.mutate((d) => {
      const curCx = d.cx[canonPhone] || { name: p.hasRealName ? p.name : '', city: p.city, expenses: [], del: false };
      curCx.expenses = Array.isArray(curCx.expenses) ? curCx.expenses : [];
      curCx.expenses.unshift({ id: uid('cxe'), title, date, amount });
      d.cx[canonPhone] = curCx;
    });
    showToast('هزینه دستی ثبت شد.', 'ok');
    renderProfileIntoDialog(dialog, canonPhone, ctx);
  });

  dialog.querySelectorAll('[data-del-cxexp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delCxexp;
      crmRepo.mutate((d) => {
        const curCx = d.cx[canonPhone];
        if (curCx && Array.isArray(curCx.expenses)) {
          curCx.expenses = curCx.expenses.filter((x) => x.id !== id);
        }
      });
      renderProfileIntoDialog(dialog, canonPhone, ctx);
    });
  });

  // ویرایش متای مالی هر سفارش (بخش ۳)
  dialog.querySelectorAll('[data-prof-edit-om]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = p.orders.find((o) => o.id === btn.dataset.profEditOm);
      if (ord) openOrderMetaEditor(ord, () => renderProfileIntoDialog(dialog, canonPhone, ctx));
    });
  });

  dialog.querySelectorAll('[data-prof-open-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.actions.openOrderDetail(btn.dataset.profOpenOrd);
    });
  });

  dialog.querySelectorAll('[data-prof-del-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.profDelOrd;
      ctx.store.update((s) => {
        const target = s.orders.find((o) => o.id === id);
        if (target) target.archived = true;
      }, 'انتقال سفارش به بایگانی از پروفایل مشتری');
      showToast('سفارش به بایگانی منتقل شد.', 'ok');
      renderProfileIntoDialog(dialog, canonPhone, ctx);
    });
  });

  // حذف نرم مخاطب غیرخریدار
  dialog.querySelector('#prof-soft-del')?.addEventListener('click', () => {
    if (p.orderCount > 0) return;
    crmRepo.mutate((d) => {
      const curCx = d.cx[canonPhone] || {};
      d.cx[canonPhone] = { ...curCx, del: true };
    });
    showToast('مخاطب با حذف نرم از فهرست خارج شد.', 'ok');
    dialog.close();
  });
}

function renderReminderGroupHtml(title, list, tone) {
  if (!list.length) return '';
  return `
    <div class="stack">
      <strong class="small">${esc(title)} (${faNumber(list.length)})</strong>
      ${list
        .map(
          (r) => `
        <div class="toolbar justify-between item-check-row">
          <span class="small">
            <span class="pill pill-${esc(tone)}">${displayJalali(r.date)}</span>
            ${esc(r.text)}
          </span>
          <button type="button" class="btn btn-sm btn-primary" data-rem-done="${esc(r.id)}">✓ انجام شد</button>
        </div>`
        )
        .join('')}
    </div>
  `;
}

function openOrderMetaEditor(order, onSaved) {
  const om = order.om || {};
  const dlg = document.createElement('dialog');
  dlg.className = 'app-dialog';
  dlg.innerHTML = `
    <div class="dialog-header">
      <h2>✏️ ویرایش مالی سفارش #${faNumber(order.stableCode)}</h2>
      <button type="button" class="icon-btn" data-om-close aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body">
      <form id="om-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="om-pay">روش پرداخت</label>
            <select class="select" id="om-pay">
              ${Object.entries(OM_PAYMENT_LABELS)
                .map(([k, lbl]) => `<option value="${esc(k)}" ${om.payment === k ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="om-type">نوع وضعیت</label>
            <select class="select" id="om-type">
              <option value="none" ${om.type === 'none' ? 'selected' : ''}>عادی (ندارد)</option>
              <option value="return" ${om.type === 'return' ? 'selected' : ''}>مرجوعی</option>
              <option value="exchange" ${om.type === 'exchange' ? 'selected' : ''}>تعویض</option>
            </select>
          </div>
          <div class="field">
            <label for="om-ret">مبلغ برگشتی (تومان؛ خالی = کل سفارش در مرجوعی)</label>
            <input class="input ltr" id="om-ret" data-toman-input value="${esc(om.returnAmount || '')}" />
          </div>
          <div class="field">
            <label for="om-cost">هزینه‌ی این سفارش برای ما (تومان)</label>
            <input class="input ltr" id="om-cost" data-toman-input value="${esc(om.orderCost || 0)}" />
          </div>
          <div class="field">
            <label for="om-oldp">کالای قبلی (در تعویض)</label>
            <input class="input" id="om-oldp" value="${esc(om.oldProduct || order.product)}" />
          </div>
          <div class="field">
            <label for="om-newp">کالای جدید (در تعویض)</label>
            <input class="input" id="om-newp" value="${esc(om.newProduct || '')}" />
          </div>
          <div class="field">
            <label for="om-newpr">قیمت کالای جدید (تومان)</label>
            <input class="input ltr" id="om-newpr" data-toman-input value="${esc(om.newPrice || '')}" />
          </div>
        </div>
        <div class="toolbar">
          <label class="small"><input type="checkbox" id="om-cancel" ${om.cancelled ? 'checked' : ''} /> کنسل‌شده (در فروش و امتیاز حساب نشود)</label>
          <label class="small"><input type="checkbox" id="om-dep" ${om.depositOnly ? 'checked' : ''} /> فقط بیعانه (در امتیاز باشگاه حساب نشود)</label>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" data-om-close>انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره تغییرات سفارش</button>
        </div>
      </form>
    </div>
  `;

  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  document.body.appendChild(dlg);
  attachTomanFormatter(dlg);

  dlg.querySelectorAll('[data-om-close]').forEach((b) => b.addEventListener('click', () => dlg.close()));
  dlg.querySelector('#om-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    crmRepo.mutate((d) => {
      d.om[order.id] = {
        payment: dlg.querySelector('#om-pay').value,
        type: dlg.querySelector('#om-type').value,
        returnAmount: parseAmount(dlg.querySelector('#om-ret').value),
        orderCost: parseAmount(dlg.querySelector('#om-cost').value),
        oldProduct: cleanText(dlg.querySelector('#om-oldp').value, 90),
        newProduct: cleanText(dlg.querySelector('#om-newp').value, 90),
        newPrice: parseAmount(dlg.querySelector('#om-newpr').value),
        cancelled: dlg.querySelector('#om-cancel').checked,
        depositOnly: dlg.querySelector('#om-dep').checked,
      };
    });
    showToast('اطلاعات مالی سفارش ذخیره شد.', 'ok');
    dlg.close();
    if (typeof onSaved === 'function') onSaved();
  });

  dlg.showModal();
}

export {
  refreshOpenCustomerProfile,
  openCustomerProfileModal,
};
