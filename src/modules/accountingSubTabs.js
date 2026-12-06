/**
 * زیرتب‌های تخصصی حسابداری «امپراطور چرم» (بخش‌های ۴-۶ تا ۴-۱۱)
 *
 * شامل:
 * - مطالبات پلتفرم‌های اقساطی (اسنپ‌پی/دیجی‌پی/ترب‌پی)، تسویه گروهی، سن مطالبات و بیعانه‌های باز
 * - تأمین‌کننده‌ها و حساب پرداختنی (بدهی، پرداخت با تخصیص چندسفارشی، نرخ مرجوعی)
 * - صندوق، بانک (فقط ۴ رقم آخر کارت)، انتقال، برداشت/سرمایه مالک، مغایرت‌گیری، چک‌ها و موجودی کالا
 * - دفتر روزنامه دوطرفه (سند خودکار و دستی تراز) و ترازنامه آزمایشی
 * - گزارش‌های جامع (فروشنده، دسته، تأمین‌کننده، پرداخت، شهر، محصول، رنگ/سایز، دلیل مرجوعی، پورسانت، LTV، ممیزی)
 */

import { esc, cleanText, hasPermission } from '../core/security.js';
import { faNumber, toJalaliISO } from '../core/jalali.js';
import { downloadBlob } from '../services/importExport.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { accRepo, Money, Dates, Calc, Ledger, Reports, buildSafeCsv, PAYMENT_METHOD_KEYS, CHART_OF_ACCOUNTS, detectProductCategory } from '../core/accountingEngine.js';
import { detectColorAndSize, normalizeSupplierName } from '../core/crmEngine.js';

const PAY_LABEL = Object.fromEntries(PAYMENT_METHOD_KEYS.map((p) => [p.key, p.label]));
const ACC_LABEL = Object.fromEntries(CHART_OF_ACCOUNTS.map((a) => [a.key, `${a.code} · ${a.label}`]));

function fmt(n, masked, approx = false) {
  return Money.format(n, { masked, approx });
}

/* ============================================================================
 * ۱. تب مطالبات اقساطی و بیعانه‌های باز (Receivables & Deposits)
 * ============================================================================ */

function renderReceivablesTab(container, { ctx, state, accData, omMap, role, actor, masked }) {
  const rec = Reports.computeReceivables(state.orders, accData, omMap);
  const canSettle = hasPermission(role, 'acc.settle');
  const canCsv = hasPermission(role, 'acc.csv');

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card warn-bar">
        <span class="kpi-label">جمع مطالبات در انتظار تسویه</span>
        <strong class="kpi-value">${esc(fmt(rec.totalPending, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.pending.length)} سفارش اقساطی</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">سن ۰ تا ۷ روز</span>
        <strong class="kpi-value">${esc(fmt(rec.aging.d0_7, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count0_7)} سفارش</span>
      </div>
      <div class="kpi-card warn-bar">
        <span class="kpi-label">سن ۸ تا ۳۰ روز</span>
        <strong class="kpi-value">${esc(fmt(rec.aging.d8_30, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count8_30)} سفارش</span>
      </div>
      <div class="kpi-card bad-bar">
        <span class="kpi-label">سن بالای ۳۱ روز (معوق)</span>
        <strong class="kpi-value">${esc(fmt(rec.aging.d31_plus, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.aging.count31_plus)} سفارش</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">اختلاف کمیسیون واقعی با تخمینی</span>
        <strong class="kpi-value ${rec.totalFeeVariance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(rec.totalFeeVariance, masked))}</strong>
        <span class="kpi-sub">${faNumber(rec.settled.length)} تسویه‌شده</span>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>💳 مطالبات در انتظار تسویه پلتفرم‌ها (اسنپ‌پی / دیجی‌پی / ترب‌پی)</h3>
        <div class="toolbar">
          ${canSettle && rec.pending.length ? '<button type="button" class="btn btn-primary btn-sm" id="rec-batch-btn">✅ تسویه گروهی انتخاب‌شده‌ها</button>' : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="rec-csv-btn">⬇️ خروجی CSV مطالبات</button>' : ''}
        </div>
      </div>
      ${
        rec.pending.length
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    ${canSettle ? '<th><input type="checkbox" id="rec-chk-all" aria-label="انتخاب همه" /></th>' : ''}
                    <th>سفارش</th><th>تاریخ</th><th>مشتری</th><th>پلتفرم</th>
                    <th>فروش خالص</th><th>کمیسیون تخمینی</th><th>خالص قابل دریافت</th><th>سن</th>
                  </tr>
                </thead>
                <tbody>
                  ${rec.pending
                    .map(
                      (r) => `<tr>
                        ${canSettle ? `<td><input type="checkbox" class="rec-chk" value="${esc(r.orderId)}" aria-label="انتخاب سفارش" /></td>` : ''}
                        <td>#${faNumber(r.code || r.orderId)}</td>
                        <td class="small">${esc(r.date)}</td>
                        <td>${esc(r.customerName)}</td>
                        <td><span class="pill pill-info">${esc(PAY_LABEL[r.payKey] || r.payKey)}</span></td>
                        <td>${esc(fmt(r.netSales, masked))}</td>
                        <td class="muted">${esc(fmt(r.estimatedFee, masked))}</td>
                        <td><strong>${esc(fmt(r.expectedNet, masked))}</strong></td>
                        <td><span class="pill ${r.ageDays > 30 ? 'pill-bad' : r.ageDays > 7 ? 'pill-warn' : 'pill-ok'}">${faNumber(r.ageDays)} روز</span></td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
          : '<div class="empty-state">همه‌ی مطالبات اقساطی تسویه شده‌اند 🎉</div>'
      }
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🧾 بیعانه‌های باز (در سود محاسبه نشده‌اند)</h3>
          <span class="pill pill-warn">${faNumber(rec.deposits.length)} مورد</span>
        </div>
        ${
          rec.deposits.length
            ? `<div class="table-wrap">
                <table>
                  <thead><tr><th>سفارش</th><th>مشتری</th><th>کل سفارش</th><th>بیعانه</th><th>مانده</th><th>عملیات</th></tr></thead>
                  <tbody>
                    ${rec.deposits
                      .map(
                        (d) => `<tr>
                          <td>#${faNumber(d.code || d.orderId)}</td>
                          <td>${esc(d.customerName)}</td>
                          <td>${esc(fmt(d.gross, masked))}</td>
                          <td class="ok-text">${esc(fmt(d.deposit, masked))}</td>
                          <td class="bad-text"><strong>${esc(fmt(d.remaining, masked))}</strong></td>
                          <td><button type="button" class="btn btn-sm" data-open-prof="${esc(d.phone)}">👤 پروفایل و یادآوری</button></td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : '<div class="empty-state">بیعانه باز ثبت نشده است.</div>'
        }
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3>✅ تسویه‌های انجام‌شده اخیر</h3>
          <span class="pill pill-ok">${faNumber(rec.settled.length)} مورد</span>
        </div>
        ${
          rec.settled.length
            ? `<div class="table-wrap">
                <table>
                  <thead><tr><th>سفارش</th><th>پلتفرم</th><th>تاریخ تسویه</th><th>واریز واقعی</th><th>کمیسیون واقعی</th><th>اختلاف</th></tr></thead>
                  <tbody>
                    ${rec.settled
                      .slice(0, 20)
                      .map(
                        (s) => `<tr>
                          <td>#${faNumber(s.code || s.orderId)}</td>
                          <td>${esc(PAY_LABEL[s.payKey] || s.payKey)}</td>
                          <td class="small">${esc(s.settledAt)}</td>
                          <td>${esc(fmt(s.settledAmount, masked))}</td>
                          <td>${esc(fmt(s.realFee, masked))}</td>
                          <td class="${s.feeVariance > 0 ? 'bad-text' : 'ok-text'}">${esc(fmt(s.feeVariance, masked))}</td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : '<div class="empty-state">هنوز تسویه‌ای ثبت نشده است.</div>'
        }
      </div>
    </div>
  `;

  container.querySelector('#rec-chk-all')?.addEventListener('change', (e) => {
    container.querySelectorAll('.rec-chk').forEach((c) => {
      c.checked = e.target.checked;
    });
  });

  container.querySelectorAll('[data-open-prof]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openCustomerProfile?.(btn.dataset.openProf));
  });

  container.querySelector('#rec-batch-btn')?.addEventListener('click', () => {
    const selectedIds = Array.from(container.querySelectorAll('.rec-chk:checked')).map((c) => c.value);
    if (!selectedIds.length) {
      showToast('حداقل یک سفارش را برای تسویه انتخاب کنید.', 'warn');
      return;
    }
    const items = rec.pending.filter((x) => selectedIds.includes(x.orderId));
    const estNet = items.reduce((a, x) => a + x.expectedNet, 0);
    const estFee = items.reduce((a, x) => a + x.estimatedFee, 0);

    openDialog({
      title: `تسویه گروهی (${faNumber(items.length)} سفارش)`,
      html: `
        <form id="rec-settle-form" class="view-container gap-sm">
          <div class="small muted">مبلغ قابل انتظار: <strong>${esc(fmt(estNet, masked))}</strong> · کمیسیون تخمینی: <strong>${esc(fmt(estFee, masked))}</strong></div>
          <div class="form-grid-2">
            <div class="field">
              <label for="st-amt">مبلغ واریزی واقعی کل (تومان)</label>
              <input class="input ltr" id="st-amt" value="${estNet}" required />
            </div>
            <div class="field">
              <label for="st-fee">کمیسیون واقعی کسرشده کل (تومان)</label>
              <input class="input ltr" id="st-fee" value="${estFee}" required />
            </div>
            <div class="field">
              <label for="st-date">تاریخ واریز (شمسی)</label>
              <input class="input ltr" id="st-date" value="${esc(toJalaliISO())}" required />
            </div>
          </div>
          <div class="toolbar justify-end">
            <button type="submit" class="btn btn-primary">ثبت تسویه گروهی</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#rec-settle-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const amt = Money.parseToman(body.querySelector('#st-amt').value);
          const fee = Money.parseToman(body.querySelector('#st-fee').value);
          const dt = body.querySelector('#st-date').value.trim();
          if (!amt.ok || !fee.ok) {
            showToast(amt.error || fee.error, 'bad');
            return;
          }
          try {
            accRepo.settleBatchOrders(selectedIds, {
              settledTotal: amt.value,
              settledAt: dt,
              realFeeTotal: fee.value,
              actor,
            });
            showToast('تسویه گروهی با موفقیت ثبت شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#rec-csv-btn')?.addEventListener('click', () => {
    const headers = ['سفارش', 'تاریخ', 'مشتری', 'پلتفرم', 'وضعیت', 'فروش خالص', 'کمیسیون تخمینی', 'واریز واقعی', 'کمیسیون واقعی', 'اختلاف کمیسیون', 'سن (روز)'];
    const all = [...rec.pending, ...rec.settled];
    const rows = all.map((r) => [
      r.code || r.orderId, r.date, r.customerName, PAY_LABEL[r.payKey] || r.payKey,
      r.status === 'settled' ? 'تسویه‌شده' : 'در انتظار',
      r.netSales, r.estimatedFee, r.settledAmount, r.realFee, r.feeVariance, r.ageDays,
    ]);
    downloadBlob(`emperor-receivables-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * ۲. تب تأمین‌کننده‌ها و حساب پرداختنی (Suppliers AP)
 * ============================================================================ */

function renderSuppliersTab(container, { state, accData, omMap, role, actor, masked }) {
  const suppliers = Reports.computeSupplierLedgers(state.orders, accData, omMap);
  const canEdit = hasPermission(role, 'acc.supplier');
  const totalDebt = suppliers.reduce((a, s) => a + Math.max(0, s.balance), 0);
  const warnRateBp = accData.settings.returnRateWarnBp || 1000;

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card bad-bar">
        <span class="kpi-label">کل بدهی به تأمین‌کنندگان</span>
        <strong class="kpi-value">${esc(fmt(totalDebt, masked))}</strong>
        <span class="kpi-sub">${faNumber(suppliers.length)} تأمین‌کننده</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">بیشترین بدهی</span>
        <strong class="kpi-value">${esc(suppliers[0]?.name || '—')}</strong>
        <span class="kpi-sub">${esc(fmt(suppliers[0]?.balance || 0, masked))}</span>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>🏭 لیست تأمین‌کننده‌ها، مانده بدهی و کیفیت سودآوری</h3>
        ${
          canEdit
            ? `<div class="toolbar">
                 <button type="button" class="btn btn-sm" id="sup-new-btn">＋ تأمین‌کننده جدید</button>
                 <button type="button" class="btn btn-primary btn-sm" id="sup-pay-btn">💸 ثبت پرداخت به تأمین‌کننده</button>
               </div>`
            : ''
        }
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>نام تأمین‌کننده</th><th>تعداد سفارش</th><th>جمع خرید</th><th>پرداختی</th>
              <th>مانده بدهی</th><th>سود ایجادشده</th><th>نرخ مرجوعی</th>
            </tr>
          </thead>
          <tbody>
            ${suppliers
              .map(
                (s) => `<tr>
                  <td><strong>${esc(s.name)}</strong>${s.phone ? `<div class="small muted ltr">${esc(s.phone)}</div>` : ''}</td>
                  <td>${faNumber(s.ordersCount)}</td>
                  <td>${esc(fmt(s.totalPurchases, masked))}</td>
                  <td class="ok-text">${esc(fmt(s.totalPaid, masked))}</td>
                  <td class="${s.balance > 0 ? 'bad-text' : 'ok-text'}"><strong>${esc(fmt(s.balance, masked))}</strong></td>
                  <td class="${s.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(s.profit, masked))}</td>
                  <td><span class="pill ${s.returnRateBp >= warnRateBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(s.returnRateBp)}</span></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#sup-new-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن تأمین‌کننده جدید',
      html: `
        <form id="sup-form" class="view-container gap-sm">
          <div class="field"><label for="sn-name">نام کارگاه / تأمین‌کننده *</label><input class="input" id="sn-name" required /></div>
          <div class="form-grid-2">
            <div class="field"><label for="sn-phone">تلفن تماس</label><input class="input ltr" id="sn-phone" /></div>
            <div class="field"><label for="sn-open">مانده بدهی اولیه (تومان)</label><input class="input ltr" id="sn-open" value="0" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#sup-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            accRepo.saveSupplier({
              name: body.querySelector('#sn-name').value,
              phone: body.querySelector('#sn-phone').value,
              openingBalance: body.querySelector('#sn-open').value,
            }, actor);
            showToast('تأمین‌کننده ثبت شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#sup-pay-btn')?.addEventListener('click', () => {
    const accounts = accData.accounts || [];
    openDialog({
      title: 'ثبت پرداخت به تأمین‌کننده (با تخصیص به سفارش‌ها)',
      html: `
        <form id="sup-pay-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="sp-sup">تأمین‌کننده</label>
              <select class="select" id="sp-sup">
                ${suppliers.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (مانده: ${esc(fmt(s.balance, masked))})</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="sp-from">از حساب</label>
              <select class="select" id="sp-from">
                ${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label for="sp-amt">مبلغ پرداختی (تومان) *</label><input class="input ltr" id="sp-amt" required /></div>
            <div class="field"><label for="sp-date">تاریخ پرداخت (شمسی)</label><input class="input ltr" id="sp-date" value="${esc(toJalaliISO())}" required /></div>
            <div class="field">
              <label for="sp-method">روش پرداخت</label>
              <select class="select" id="sp-method">
                <option value="کارت‌به‌کارت">کارت‌به‌کارت</option>
                <option value="نقد">نقد</option>
                <option value="چک">چک</option>
              </select>
            </div>
            <div class="field"><label for="sp-note">توضیح</label><input class="input" id="sp-note" placeholder="شماره پیگیری یا شرح" /></div>
          </div>
          <div class="field">
            <label>تخصیص به سفارش‌های تسویه‌نشده این تأمین‌کننده (اختیاری)</label>
            <div id="sp-alloc-list" class="stack"></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت پرداخت</button></div>
        </form>
      `,
      onMount(body, close) {
        const supSel = body.querySelector('#sp-sup');
        const allocEl = body.querySelector('#sp-alloc-list');
        const renderAllocs = () => {
          const s = suppliers.find((x) => x.id === supSel.value);
          if (!s?.unpaidOrders?.length) {
            allocEl.innerHTML = '<div class="small muted">سفارش پرداخت‌نشده‌ای برای این تأمین‌کننده ثبت نشده است.</div>';
            return;
          }
          allocEl.innerHTML = s.unpaidOrders
            .map(
              (o) => `<label class="item-check-row toolbar justify-between">
                <span><input type="checkbox" class="sp-al-chk" value="${esc(o.orderId)}" data-buy="${o.buy}" /> #${faNumber(o.code || o.orderId)} · ${esc(o.product)} (${esc(o.date)})</span>
                <strong>${esc(fmt(o.buy, masked))}</strong>
              </label>`
            )
            .join('');
        };
        renderAllocs();
        supSel?.addEventListener('change', renderAllocs);

        body.querySelector('#sup-pay-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const allocations = Array.from(body.querySelectorAll('.sp-al-chk:checked')).map((c) => ({
            orderId: c.value,
            amount: Number(c.dataset.buy) || 0,
          }));
          try {
            accRepo.addPayment({
              kind: 'supplier',
              supplierId: supSel.value,
              from: body.querySelector('#sp-from').value,
              amount: body.querySelector('#sp-amt').value,
              date: body.querySelector('#sp-date').value,
              method: body.querySelector('#sp-method').value,
              note: body.querySelector('#sp-note').value,
              allocations,
            }, actor);
            showToast('پرداخت به تأمین‌کننده ثبت و به سفارش‌ها تخصیص یافت.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });
}

/* ============================================================================
 * ۳. تب صندوق، بانک، چک‌ها و موجودی کالا (Cash, Bank, Cheques & Inventory)
 * ============================================================================ */

function renderBankChequeTab(container, { state, accData, omMap, role, actor, masked }) {
  const balances = Reports.computeAccountBalances(state.orders, accData, omMap);
  const cheques = (accData.cheques || []).filter((c) => !c.deletedAt);
  const inventory = accData.inventory || [];
  const canCheque = hasPermission(role, 'acc.cheque');
  const today = toJalaliISO();

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>🏦 صندوق، کارت‌های بانکی و کیف پول‌ها</h3>
        ${
          canCheque
            ? `<div class="toolbar">
                 <button type="button" class="btn btn-sm" id="acc-add-btn">＋ حساب / کارت جدید</button>
                 <button type="button" class="btn btn-primary btn-sm" id="acc-move-btn">⇄ انتقال / برداشت / سرمایه مالک</button>
               </div>`
            : ''
        }
      </div>
      <div class="kpi-grid">
        ${balances
          .map(
            (a) => `<div class="kpi-card">
              <span class="kpi-label">${esc(a.name)}${a.last4 ? ` · ****${faNumber(a.last4)}` : ''}</span>
              <strong class="kpi-value ${a.computedBalance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(a.computedBalance, masked))}</strong>
              <span class="kpi-sub">
                ${
                  a.variance !== null
                    ? `اختلاف مغایرت (${esc(a.reconciledAt)}): <strong class="${a.variance === 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(a.variance, masked))}</strong>`
                    : 'هنوز مغایرت‌گیری نشده'
                }
              </span>
              ${canCheque ? `<button type="button" class="btn btn-sm mt-1" data-reconcile="${esc(a.id)}">⚖️ مغایرت‌گیری</button>` : ''}
            </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-header">
          <h3>🧾 چک‌های دریافتی و پرداختی</h3>
          ${canCheque ? '<button type="button" class="btn btn-primary btn-sm" id="chq-add-btn">＋ ثبت چک</button>' : ''}
        </div>
        ${
          cheques.length
            ? `<div class="table-wrap">
                <table>
                  <thead><tr><th>نوع</th><th>شماره / بانک</th><th>طرف حساب</th><th>مبلغ</th><th>سررسید</th><th>وضعیت</th></tr></thead>
                  <tbody>
                    ${cheques
                      .map(
                        (c) => `<tr>
                          <td><span class="pill ${c.dir === 'in' ? 'pill-ok' : 'pill-warn'}">${c.dir === 'in' ? 'دریافتی' : 'پرداختی'}</span></td>
                          <td class="small">${esc(c.no)} · ${esc(c.bank)}</td>
                          <td>${esc(c.partyName)}</td>
                          <td><strong>${esc(fmt(c.amount, masked))}</strong></td>
                          <td class="small">${esc(c.due)}</td>
                          <td>
                            ${
                              canCheque
                                ? `<select class="select small" data-chq-status="${esc(c.id)}" aria-label="وضعیت چک">
                                     <option value="pending" ${c.status === 'pending' ? 'selected' : ''}>در جریان</option>
                                     <option value="cleared" ${c.status === 'cleared' ? 'selected' : ''}>وصول‌شده</option>
                                     <option value="bounced" ${c.status === 'bounced' ? 'selected' : ''}>برگشتی</option>
                                   </select>`
                                : esc(c.status)
                            }
                          </td>
                        </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
            : '<div class="empty-state">چکی ثبت نشده است.</div>'
        }
      </div>

      <div class="panel">
        <div class="panel-header">
          <h3>📦 موجودی کالا (میانگین موزون)</h3>
          ${canCheque ? '<button type="button" class="btn btn-sm" id="inv-add-btn">＋ ورود / تعدیل موجودی</button>' : ''}
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>کد / محصول</th><th>رنگ / سایز</th><th>موجودی</th><th>بهای میانگین موزون</th><th>وضعیت</th></tr></thead>
            <tbody>
              ${inventory
                .map((it) => {
                  const low = it.qty <= it.minQty;
                  const slow = (Dates.toEpochDay(today) - (Dates.toEpochDay(it.lastMovedDate) || 0)) >= 45;
                  return `<tr>
                    <td><strong>${esc(it.name)}</strong><div class="small muted">${esc(it.sku)}</div></td>
                    <td class="small">${esc(it.color)} / ${esc(it.size)}</td>
                    <td><strong>${faNumber(it.qty)}</strong></td>
                    <td>${esc(fmt(it.avgCost, masked))}</td>
                    <td>
                      ${low ? '<span class="pill pill-bad">موجودی کم</span>' : slow ? '<span class="pill pill-warn">کم‌گردش</span>' : '<span class="pill pill-ok">مناسب</span>'}
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-chq-status]').forEach((sel) => {
    sel.addEventListener('change', () => {
      accRepo.updateChequeStatus(sel.dataset.chqStatus, sel.value, actor);
      showToast('وضعیت چک به‌روزرسانی شد.', 'ok');
    });
  });

  container.querySelectorAll('[data-reconcile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const acc = balances.find((a) => a.id === btn.dataset.reconcile);
      if (!acc) return;
      openDialog({
        title: `مغایرت‌گیری · ${acc.name}`,
        html: `
          <form id="rec-acc-form" class="view-container gap-sm">
            <div class="small muted">مانده ثبت‌شده در سیستم: <strong>${esc(fmt(acc.computedBalance, masked))}</strong></div>
            <div class="field">
              <label for="ra-actual">موجودی واقعی شمارش‌شده / پیامک بانک (تومان)</label>
              <input class="input ltr" id="ra-actual" value="${acc.computedBalance}" required />
            </div>
            <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت مغایرت‌گیری</button></div>
          </form>
        `,
        onMount(body, close) {
          body.querySelector('#rec-acc-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            try {
              accRepo.reconcileAccount(acc.id, body.querySelector('#ra-actual').value, actor);
              showToast('مغایرت‌گیری ثبت شد.', 'ok');
              close();
            } catch (err) {
              showToast(err.message, 'bad');
            }
          });
        },
      });
    });
  });

  container.querySelector('#acc-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن صندوق / کارت بانکی / کیف پول',
      html: `
        <form id="new-acc-form" class="view-container gap-sm">
          <div class="field"><label for="na-name">نام حساب *</label><input class="input" id="na-name" required /></div>
          <div class="form-grid-2">
            <div class="field">
              <label for="na-kind">نوع حساب</label>
              <select class="select" id="na-kind">
                <option value="bank">کارت / حساب بانکی</option>
                <option value="cash">صندوق / تنخواه</option>
                <option value="wallet">کیف پول پلتفرم</option>
              </select>
            </div>
            <div class="field"><label for="na-last4">فقط ۴ رقم آخر کارت (امنیتی)</label><input class="input ltr" id="na-last4" maxlength="4" placeholder="1234" /></div>
            <div class="field"><label for="na-open">مانده اولیه (تومان)</label><input class="input ltr" id="na-open" value="0" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ذخیره حساب</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#new-acc-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            accRepo.saveAccount({
              name: body.querySelector('#na-name').value,
              kind: body.querySelector('#na-kind').value,
              last4: body.querySelector('#na-last4').value,
              openingBalance: body.querySelector('#na-open').value,
            }, actor);
            showToast('حساب جدید اضافه شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#acc-move-btn')?.addEventListener('click', () => {
    const accounts = accData.accounts || [];
    openDialog({
      title: 'انتقال بین حساب‌ها / برداشت شخصی / سرمایه‌گذاری مالک',
      html: `
        <form id="move-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="mv-kind">نوع عملیات (جدا از هزینه‌های فروشگاه)</label>
              <select class="select" id="mv-kind">
                <option value="transfer">انتقال بین حساب‌ها / شارژ تنخواه</option>
                <option value="owner_draw">برداشت شخصی مالک</option>
                <option value="owner_invest">سرمایه‌گذاری / تزریق نقدینگی مالک</option>
              </select>
            </div>
            <div class="field"><label for="mv-amt">مبلغ (تومان) *</label><input class="input ltr" id="mv-amt" required /></div>
            <div class="field">
              <label for="mv-from">حساب مبدأ</label>
              <select class="select" id="mv-from">${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
            </div>
            <div class="field">
              <label for="mv-to">حساب مقصد</label>
              <select class="select" id="mv-to">${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select>
            </div>
            <div class="field"><label for="mv-date">تاریخ (شمسی)</label><input class="input ltr" id="mv-date" value="${esc(today)}" required /></div>
            <div class="field"><label for="mv-note">توضیح</label><input class="input" id="mv-note" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت تراکنش</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#move-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            accRepo.addPayment({
              kind: body.querySelector('#mv-kind').value,
              from: body.querySelector('#mv-from').value,
              to: body.querySelector('#mv-to').value,
              amount: body.querySelector('#mv-amt').value,
              date: body.querySelector('#mv-date').value,
              note: body.querySelector('#mv-note').value,
            }, actor);
            showToast('تراکنش حساب ثبت شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#chq-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'ثبت چک دریافتی / پرداختی',
      html: `
        <form id="chq-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field">
              <label for="cq-dir">نوع چک</label>
              <select class="select" id="cq-dir">
                <option value="out">پرداختی (بدهی ما)</option>
                <option value="in">دریافتی (طلب ما)</option>
              </select>
            </div>
            <div class="field"><label for="cq-no">شماره چک / صیادی *</label><input class="input ltr" id="cq-no" required /></div>
            <div class="field"><label for="cq-bank">نام بانک *</label><input class="input" id="cq-bank" required /></div>
            <div class="field"><label for="cq-amt">مبلغ (تومان) *</label><input class="input ltr" id="cq-amt" required /></div>
            <div class="field"><label for="cq-due">تاریخ سررسید (شمسی) *</label><input class="input ltr" id="cq-due" value="${esc(today)}" required /></div>
            <div class="field"><label for="cq-party">طرف حساب *</label><input class="input" id="cq-party" required /></div>
          </div>
          <div class="field"><label for="cq-note">توضیح</label><input class="input" id="cq-note" /></div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت چک</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#chq-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            accRepo.saveCheque({
              dir: body.querySelector('#cq-dir').value,
              no: body.querySelector('#cq-no').value,
              bank: body.querySelector('#cq-bank').value,
              amount: body.querySelector('#cq-amt').value,
              due: body.querySelector('#cq-due').value,
              partyName: body.querySelector('#cq-party').value,
              note: body.querySelector('#cq-note').value,
            }, actor);
            showToast('چک ثبت شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#inv-add-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'ورود خرید جدید یا تعدیل موجودی (میانگین موزون)',
      html: `
        <form id="inv-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field"><label for="iv-sku">کد کالا (SKU)</label><input class="input ltr" id="iv-sku" placeholder="مثلاً DRB-BRN-42" /></div>
            <div class="field"><label for="iv-name">نام مدل *</label><input class="input" id="iv-name" required /></div>
            <div class="field"><label for="iv-color">رنگ</label><input class="input" id="iv-color" /></div>
            <div class="field"><label for="iv-size">سایز</label><input class="input" id="iv-size" /></div>
            <div class="field"><label for="iv-delta">تغییر تعداد (مثبت=ورود، منفی=خروج)</label><input class="input ltr" id="iv-delta" value="1" required /></div>
            <div class="field"><label for="iv-cost">قیمت خرید واحد (تومان)</label><input class="input ltr" id="iv-cost" value="0" /></div>
            <div class="field"><label for="iv-min">حد هشدار موجودی کم</label><input class="input ltr" id="iv-min" value="2" /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت در انبار</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#inv-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          try {
            accRepo.adjustInventory({
              sku: body.querySelector('#iv-sku').value,
              name: body.querySelector('#iv-name').value,
              color: body.querySelector('#iv-color').value,
              size: body.querySelector('#iv-size').value,
              qtyDelta: body.querySelector('#iv-delta').value,
              unitCost: body.querySelector('#iv-cost').value,
              minQty: body.querySelector('#iv-min').value,
            }, actor);
            showToast('موجودی و بهای میانگین موزون به‌روزرسانی شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });
}

/* ============================================================================
 * ۴. تب دفتر روزنامه دوطرفه و ترازنامه آزمایشی (Ledger)
 * ============================================================================ */

function renderLedgerTab(container, { summary, accData, role, actor, masked }) {
  const entries = Ledger.buildAutoEntries(summary, accData);
  const tb = Ledger.computeTrialBalance(entries);
  const canLedger = hasPermission(role, 'acc.ledger');
  const canCsv = hasPermission(role, 'acc.csv');

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>⚖️ ترازنامه آزمایشی دوره (${esc(summary.startIso)} تا ${esc(summary.endIso)})</h3>
        <div class="toolbar">
          <span class="pill ${tb.balanced ? 'pill-ok' : 'pill-bad'}">${tb.balanced ? '✅ تراز کامل' : '❌ عدم تراز'}</span>
          ${canLedger ? '<button type="button" class="btn btn-primary btn-sm" id="ldg-manual-btn">＋ ثبت سند دستی دوطرفه</button>' : ''}
          ${canCsv ? '<button type="button" class="btn btn-sm" id="ldg-csv-btn">⬇️ خروجی CSV اسناد</button>' : ''}
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>کد و عنوان حساب</th><th>گردش بدهکار</th><th>گردش بستانکار</th><th>مانده</th></tr></thead>
          <tbody>
            ${tb.accounts
              .map(
                (a) => `<tr>
                  <td><strong>${esc(a.code)} · ${esc(a.label)}</strong></td>
                  <td>${esc(fmt(a.debit, masked))}</td>
                  <td>${esc(fmt(a.credit, masked))}</td>
                  <td class="${a.balance >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(a.balance, masked))}</td>
                </tr>`
              )
              .join('')}
            <tr>
              <td><strong>جمع کل ترازنامه</strong></td>
              <td><strong>${esc(fmt(tb.totalDebit, masked))}</strong></td>
              <td><strong>${esc(fmt(tb.totalCredit, masked))}</strong></td>
              <td><strong>${tb.balanced ? '۰ تومان (تراز)' : 'نامتوازن'}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <h3>📒 دفتر روزنامه (${faNumber(entries.length)} سند)</h3>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>تاریخ</th><th>نوع</th><th>شرح سند</th><th>ردیف‌های بدهکار / بستانکار</th></tr></thead>
          <tbody>
            ${entries
              .slice(0, 60)
              .map(
                (e) => `<tr>
                  <td class="small">${esc(e.date)}</td>
                  <td><span class="pill ${e.auto ? 'pill-info' : 'pill-gold'}">${e.auto ? 'خودکار' : 'دستی'}</span></td>
                  <td>${esc(e.desc)}</td>
                  <td class="small">
                    ${(e.lines || [])
                      .map(
                        (l) => `<div>${esc(ACC_LABEL[l.account] || l.account)}: ${l.debit > 0 ? `<span class="ok-text">بد ${esc(fmt(l.debit, masked, false))}</span>` : `<span class="bad-text">بس ${esc(fmt(l.credit, masked, false))}</span>`}</div>`
                      )
                      .join('')}
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#ldg-manual-btn')?.addEventListener('click', () => {
    const accOpts = CHART_OF_ACCOUNTS.map((a) => `<option value="${esc(a.key)}">${esc(a.code)} · ${esc(a.label)}</option>`).join('');
    openDialog({
      title: 'ثبت سند دستی دوطرفه (تراز بدهکار و بستانکار اجباری)',
      html: `
        <form id="manual-jrn-form" class="view-container gap-sm">
          <div class="form-grid-2">
            <div class="field"><label for="mj-date">تاریخ شمسی *</label><input class="input ltr" id="mj-date" value="${esc(toJalaliISO())}" required /></div>
            <div class="field"><label for="mj-desc">شرح سند *</label><input class="input" id="mj-desc" required /></div>
            <div class="field"><label for="mj-d-acc">حساب بدهکار</label><select class="select" id="mj-d-acc">${accOpts}</select></div>
            <div class="field"><label for="mj-d-amt">مبلغ بدهکار (تومان)</label><input class="input ltr" id="mj-d-amt" required /></div>
            <div class="field"><label for="mj-c-acc">حساب بستانکار</label><select class="select" id="mj-c-acc">${accOpts}</select></div>
            <div class="field"><label for="mj-c-amt">مبلغ بستانکار (تومان)</label><input class="input ltr" id="mj-c-amt" required /></div>
          </div>
          <div class="toolbar justify-end"><button type="submit" class="btn btn-primary">ثبت سند</button></div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#manual-jrn-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const dAmt = Money.parseToman(body.querySelector('#mj-d-amt').value);
          const cAmt = Money.parseToman(body.querySelector('#mj-c-amt').value);
          if (!dAmt.ok || !cAmt.ok) {
            showToast(dAmt.error || cAmt.error, 'bad');
            return;
          }
          try {
            accRepo.addManualJournal({
              date: body.querySelector('#mj-date').value,
              desc: body.querySelector('#mj-desc').value,
              lines: [
                { account: body.querySelector('#mj-d-acc').value, debit: dAmt.value, credit: 0 },
                { account: body.querySelector('#mj-c-acc').value, debit: 0, credit: cAmt.value },
              ],
            }, actor);
            showToast('سند تراز در دفتر روزنامه ثبت شد.', 'ok');
            close();
          } catch (err) {
            showToast(err.message, 'bad');
          }
        });
      },
    });
  });

  container.querySelector('#ldg-csv-btn')?.addEventListener('click', () => {
    const headers = ['تاریخ', 'نوع', 'شرح', 'حساب', 'بدهکار', 'بستانکار'];
    const rows = [];
    for (const e of entries) {
      for (const l of e.lines || []) {
        rows.push([e.date, e.auto ? 'خودکار' : 'دستی', e.desc, ACC_LABEL[l.account] || l.account, l.debit, l.credit]);
      }
    }
    downloadBlob(`emperor-ledger-${toJalaliISO().replace(/\//g, '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

/* ============================================================================
 * ۵. تب گزارش‌های سودآوری، پورسانت فروشندگان، LTV و لاگ ممیزی (Reports & Audit)
 * ============================================================================ */

const reportSortState = {};

function sortBreakdownList(tableId, list) {
  const st = reportSortState[tableId] || { key: 'profit', dir: 'desc' };
  const mul = st.dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    if (st.key === 'label') return String(a.label || '').localeCompare(String(b.label || ''), 'fa') * mul;
    return ((Number(a[st.key]) || 0) - (Number(b[st.key]) || 0)) * mul;
  });
}

function renderReportsAuditTab(container, shared) {
  const { ctx, state, summary, accData, omMap, cxMap, role, masked, month, deductCommission, openPaymentOrdersDialog } = shared;
  const bySeller = Reports.groupBreakdown(summary.rows, (r) => r.order.seller || 'نامشخص');
  const byCat = Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product));
  const bySup = Reports.groupBreakdown(summary.rows, (r) => normalizeSupplierName(r.order.supplier));
  const byPay = Reports.groupBreakdown(summary.rows, (r) => PAY_LABEL[r.payKey] || r.payKey);
  const byCity = Reports.groupBreakdown(summary.rows, (r) => r.order.city || 'نامشخص');
  const byProd = Reports.groupBreakdown(summary.rows, (r) => r.order.product || 'نامشخص');
  const byColorSize = Reports.groupBreakdown(summary.rows, (r) => {
    const cs = detectColorAndSize(r.order.product, r.order.color, r.order.size);
    return `${cs.color || 'نامشخص'} · سایز ${cs.size || '—'}`;
  }).slice(0, 20);
  const byMonth12 = Reports.computeMonthlyTrend(
    state.orders,
    accData,
    omMap,
    cxMap,
    month || summary.month,
    12,
    { deductSellerCommission: !!deductCommission }
  ).map((m) => ({
    label: m.ym,
    orders: m.orders || 0,
    sales: m.sales || 0,
    buyCost: m.buyCost || 0,
    profit: m.profit || 0,
    marginBp: m.marginBp || 0,
    returnRateBp: 0,
  }));
  const byReturnReason = Reports.groupBreakdown(
    summary.rows.filter((r) => r.om?.type === 'return' || r.om?.type === 'exchange'),
    (r) => r.fin?.returnReason || 'ثبت‌نشده'
  );
  const commissions = Calc.calculateSellerCommissions(summary.rows, accData.settings);
  const ltvList = Reports.computeCustomerLtv(state.orders, accData, omMap, cxMap).slice(0, 25);
  const canAudit = hasPermission(role, 'acc.audit');
  const canCsv = hasPermission(role, 'acc.csv');
  const auditLogs = canAudit ? accRepo.getAuditLog().slice(0, 80) : [];
  const warnRetBp = accData.settings.returnRateWarnBp || 1000;

  const sortedPay = sortBreakdownList('pay', byPay);

  const renderGroupTable = (tableId, title, rawList, { clickablePay = false, showTotal = true } = {}) => {
    const st = reportSortState[tableId] || { key: 'profit', dir: 'desc' };
    const list = tableId === 'pay' ? sortedPay : sortBreakdownList(tableId, rawList);
    const arrow = (k) => (st.key === k ? (st.dir === 'asc' ? ' ▴' : ' ▾') : '');
    const thBtn = (k, lbl) => `<th><button type="button" class="btn-link small" data-rep-sort="${esc(tableId)}" data-rep-key="${esc(k)}">${esc(lbl)}${arrow(k)}</button></th>`;
    const totOrders = list.reduce((a, x) => a + (x.orders || 0), 0);
    const totSales = list.reduce((a, x) => a + (x.sales || 0), 0);
    const totBuy = list.reduce((a, x) => a + (x.buyCost || 0), 0);
    const totProfit = list.reduce((a, x) => a + (x.profit || 0), 0);
    const totMargin = totSales > 0 ? Math.round((totProfit / totSales) * 10000) : 0;

    return `
      <div class="panel">
        <div class="panel-header">
          <h3>${esc(title)}</h3>
          <span class="pill pill-info">${faNumber(list.length)} ردیف</span>
        </div>
        ${
          list.length
            ? `<div class="table-wrap scroll-y-md">
                <table>
                  <thead>
                    <tr>
                      ${thBtn('label', 'عنوان')}
                      ${thBtn('orders', 'تعداد سفارش')}
                      ${thBtn('sales', 'فروش خالص')}
                      ${thBtn('buyCost', 'هزینه خرید')}
                      ${thBtn('profit', 'سود')}
                      ${thBtn('marginBp', 'درصد سود')}
                      ${thBtn('returnRateBp', 'نرخ مرجوعی')}
                    </tr>
                  </thead>
                  <tbody>
                    ${list
                      .map(
                        (x, idx) => `<tr ${clickablePay ? `class="acc-clickable-row" data-rep-pay-idx="${idx}"` : ''}>
                          <td><strong>${esc(x.label)}</strong></td>
                          <td>${faNumber(x.orders)}</td>
                          <td>${esc(fmt(x.sales, masked))}</td>
                          <td>${esc(fmt(x.buyCost || 0, masked))}</td>
                          <td class="${x.profit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(x.profit, masked))}</strong></td>
                          <td>${Money.formatPctFromBp(x.marginBp)}</td>
                          <td><span class="pill ${x.returnRateBp >= warnRetBp ? 'pill-bad' : 'pill-ok'}">${Money.formatPctFromBp(x.returnRateBp)}</span></td>
                        </tr>`
                      )
                      .join('')}
                    ${
                      showTotal
                        ? `<tr>
                            <td><strong>جمع کل</strong></td>
                            <td><strong>${faNumber(totOrders)}</strong></td>
                            <td><strong>${esc(fmt(totSales, masked))}</strong></td>
                            <td><strong>${esc(fmt(totBuy, masked))}</strong></td>
                            <td class="${totProfit >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(totProfit, masked))}</strong></td>
                            <td><strong>${Money.formatPctFromBp(totMargin)}</strong></td>
                            <td>—</td>
                          </tr>`
                        : ''
                    }
                  </tbody>
                </table>
              </div>`
            : '<div class="empty-state">داده‌ای برای این دوره ثبت نشده است.</div>'
        }
      </div>
    `;
  };

  container.innerHTML = `
    <div class="panel">
      <div class="panel-header">
        <h3>🏅 پورسانت فروشندگان (${esc(summary.startIso)} تا ${esc(summary.endIso)})</h3>
        ${canCsv ? '<button type="button" class="btn btn-sm" id="rep-comm-csv">⬇️ خروجی CSV پورسانت</button>' : ''}
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>فروشنده</th><th>تعداد سفارش</th><th>فروش سهم</th><th>سود سهم</th><th>نرخ پورسانت</th><th>مبلغ پورسانت</th></tr></thead>
          <tbody>
            ${commissions
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.seller)}</strong></td>
                  <td>${faNumber(c.orders)}</td>
                  <td>${esc(fmt(c.sales, masked))}</td>
                  <td class="${c.profit >= 0 ? 'ok-text' : 'bad-text'}">${esc(fmt(c.profit, masked))}</td>
                  <td>${Money.formatPctFromBp(c.rateBp)}</td>
                  <td class="ok-text"><strong>${esc(fmt(c.commission, masked))}</strong></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="two-col">
      ${renderGroupTable('seller', '👤 سودآوری به تفکیک فروشنده', bySeller)}
      ${renderGroupTable('supplier', '🏭 سودآوری به تفکیک تأمین‌کننده', bySup)}
    </div>
    <div class="two-col">
      ${renderGroupTable('pay', '💳 سودآوری به تفکیک روش پرداخت (کلیک برای سفارش‌ها)', byPay, { clickablePay: true })}
      ${renderGroupTable('month12', '📅 سودآوری به تفکیک ماه (۱۲ ماهه شمسی)', byMonth12, { showTotal: true })}
    </div>
    <div class="two-col">
      ${renderGroupTable('product', '🥾 سودآوری به تفکیک محصول (مدل · کامل)', byProd)}
      ${renderGroupTable('cat', '👜 سودآوری به تفکیک دسته‌ی محصول', byCat)}
    </div>
    <div class="two-col">
      ${renderGroupTable('city', '📍 سودآوری به تفکیک شهر', byCity)}
      ${renderGroupTable('returnReason', '↩️ گزارش دلایل مرجوعی و تعویض', byReturnReason, { showTotal: false })}
    </div>
    ${renderGroupTable('colorSize', '🎨 سودآوری به تفکیک رنگ و سایز (۲۰ برتر)', byColorSize, { showTotal: false })}

    <div class="panel">
      <div class="panel-header">
        <h3>💎 ارزش طول عمر مشتری (LTV) و ارتباط مستقیم با CRM</h3>
        <span class="pill pill-gold">${faNumber(ltvList.length)} مشتری برتر</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>مشتری</th><th>سفارش</th><th>فروش خالص</th><th>سود سفارش‌ها</th><th>هزینه ما برای مشتری</th><th>LTV خالص</th><th>CRM</th></tr></thead>
          <tbody>
            ${ltvList
              .map(
                (c) => `<tr>
                  <td><strong>${esc(c.name)}</strong><div class="small muted ltr">${esc(c.displayPhone)}</div></td>
                  <td>${faNumber(c.orders)}</td>
                  <td>${esc(fmt(c.netSales, masked))}</td>
                  <td>${esc(fmt(c.ordersProfit, masked))}</td>
                  <td class="${c.cxCosts > c.ordersProfit ? 'bad-text' : 'muted'}">${esc(fmt(c.cxCosts, masked))}</td>
                  <td class="${c.netLtv >= 0 ? 'ok-text' : 'bad-text'}"><strong>${esc(fmt(c.netLtv, masked))}</strong></td>
                  <td><button type="button" class="btn btn-sm" data-ltv-prof="${esc(c.phone)}">👤 پروفایل</button></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    ${
      canAudit
        ? `<div class="panel">
            <div class="panel-header">
              <h3>🛡️ لاگ ممیزی مالی فقط‌افزودنی (Audit Log · غیرقابل ویرایش)</h3>
              <span class="pill pill-info">${faNumber(auditLogs.length)} رویداد اخیر</span>
            </div>
            <div class="table-wrap scroll-y-md">
              <table>
                <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th><th>موجودیت</th><th>شناسه</th></tr></thead>
                <tbody>
                  ${auditLogs
                    .map(
                      (a) => `<tr>
                        <td class="small muted">${esc(new Date(a.at).toLocaleString('fa-IR'))}</td>
                        <td class="small"><strong>${esc(a.by)}</strong></td>
                        <td class="small"><span class="pill pill-info">${esc(a.action)}</span></td>
                        <td class="small">${esc(a.entity)}</td>
                        <td class="small ltr muted">${esc(String(a.entityId || '').slice(0, 14))}</td>
                      </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>`
        : '<div class="panel small muted">🛡️ مشاهده لاگ ممیزی مالی فقط با مجوز سرپرست (acc.audit) در دسترس است.</div>'
    }
  `;

  container.querySelectorAll('[data-rep-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tid = btn.dataset.repSort;
      const key = btn.dataset.repKey;
      const prev = reportSortState[tid] || { key: 'profit', dir: 'desc' };
      reportSortState[tid] = {
        key,
        dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc',
      };
      renderReportsAuditTab(container, shared);
    });
  });

  container.querySelectorAll('[data-rep-pay-idx]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const group = sortedPay[Number(tr.dataset.repPayIdx)];
      if (group && openPaymentOrdersDialog) {
        openPaymentOrdersDialog(group.label, group.rows || []);
      }
    });
  });

  container.querySelectorAll('[data-ltv-prof]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openCustomerProfile?.(btn.dataset.ltvProf));
  });

  container.querySelector('#rep-comm-csv')?.addEventListener('click', () => {
    const headers = ['فروشنده', 'بازه', 'تعداد سفارش', 'فروش سهم', 'سود سهم', 'نرخ (٪)', 'پورسانت (تومان)'];
    const rows = commissions.map((c) => [
      c.seller, `${summary.startIso} تا ${summary.endIso}`, c.orders, c.sales, c.profit, Money.bpToPct(c.rateBp), c.commission,
    ]);
    downloadBlob(`emperor-commissions-${summary.month.replace('/', '-')}.csv`, buildSafeCsv(headers, rows), 'text/csv;charset=utf-8');
  });
}

export {
  renderReceivablesTab,
  renderSuppliersTab,
  renderBankChequeTab,
  renderLedgerTab,
  renderReportsAuditTab,
};
