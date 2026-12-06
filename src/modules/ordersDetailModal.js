/**
 * دیالوگ یکپارچه جزئیات سفارش (مرحله ۳ — بدون هیچ زنجیرهٔ wrap)
 *
 * شامل تمام اکشن‌ها و بخش‌های مرجع در یک پیاده‌سازی واحد و امن:
 * - نام، وضعیت ارسال، کد سفارش (oc) و کد مشتری (cc)، انتخابگر وضعیت کاری (data-ws)، دکمه تعویض (data-wx)
 * - دلیل تطبیق (match_reason)، برچسب‌های نیاز به بررسی، تاریخ، محصول، مبلغ، تأمین‌کننده(ها)، فروشنده، آدرس، کدپستی
 * - مرسوله: روز فاصله تا ارسال (delay)، گیرنده، شهر، تاریخ، بارکد، لینک https://tracking.post.ir/?id=
 * - ثبت دستی بارکد با اعتبارسنجی تاریخ شمسی، هشدار غیر ۲۴ رقم، جلوگیری از بارکد تکراری و تأیید جایگزینی/حذف
 * - کپی تلفن/آدرس/بارکد (data-cp) با fallback و پیام «کپی شد»
 * - پیگیری دستی و یادداشت (وضعیت + متن + زمان)، ستاره (★)، سابقه ویرایش‌ها (edits[id])
 * - گالری عکس (حداکثر ۸ عکس، فشرده‌سازی ۱۲۸۰ JPEG، ۹۰ روز، بزرگ‌نمایی)
 * - لینک مستقیم به پروفایل مشتری و لیست سفارش‌های دیگر او، اتصال به اعداد حسابداری و بایگانی/بازگردانی با تأیید
 */

import { esc, safeUrl, cleanText, uid, can } from '../core/security.js';
import { faNumber, formatToman, parseAmount, displayJalali, toJalaliISO } from '../core/jalali.js';
import { PAYMENT_METHODS } from '../core/store.js';
import { SHIP_STATUSES, WORK_STATUSES, FOLLOWUP_STATUSES, ordersMetaRepo, checkManualBarcodeDuplicate, computeOrderDelayDays, validateOrderInput } from '../core/ordersEngine.js';
import { toCanonicalPhone, crmRepo } from '../core/crmEngine.js';
import { RETURN_REASONS, accRepo } from '../core/accountingEngine.js';
import { getOrderPhotos, addOrderPhoto, deleteOrderPhoto, daysUntilPhotoExpiry } from '../services/photoStore.js';
import { renderQrSvg, buildTrackingQrPayload, openShippingLabelQrModal } from '../services/qrEncoder.js';
import { openCameraBarcodeScannerModal } from '../services/barcodeScanner.js';
import { copyToClipboard } from '../services/messaging.js';
import { attachJalaliPickers, attachTomanFormatter } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';
import { syncLinkOrderBack } from './ordersLinkModal.js';

function openConfirmSubDialog(title, message, onConfirm) {
  const dlg = document.createElement('dialog');
  dlg.className = 'app-dialog';
  dlg.innerHTML = `
    <div class="dialog-header">
      <h2>${esc(title)}</h2>
      <button type="button" class="icon-btn" data-sub-no aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body stack">
      <p class="small">${esc(message)}</p>
      <div class="toolbar justify-end">
        <button type="button" class="btn btn-sm" data-sub-no>انصراف</button>
        <button type="button" class="btn btn-sm btn-danger" data-sub-yes>تأیید</button>
      </div>
    </div>
  `;
  const closeSub = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.querySelectorAll('[data-sub-no]').forEach((b) => b.addEventListener('click', closeSub));
  dlg.querySelector('[data-sub-yes]')?.addEventListener('click', () => {
    closeSub();
    onConfirm();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
}

function openOrderDetailModalUnified(ctx, orderId, { onEdit, onMessage } = {}) {
  const state = ctx.store.getState();
  const rawOrder = state.orders.find((o) => o.id === orderId);
  if (!rawOrder) return;

  ordersMetaRepo.ensureOrderCodes(state.orders);
  const o = ordersMetaRepo.enrichOrder(rawOrder);
  const role = ctx.store.getRoleState();

  const canEdit = can(role, 'o.edit') || can(role, 'orders.edit');
  const canFlag = can(role, 'o.flag');
  const canNote = can(role, 'o.note');
  const canPay = can(role, 'o.pay');
  const canImg = can(role, 'o.img');
  const canArchive = can(role, 'o.listdel');
  const canBarcode = can(role, 'p.barcode');
  const canClearBarcode = can(role, 'p.clear');
  const canSms = can(role, 'o.sms') || can(role, 'orders.message');
  const canAcc = can(role, 'accounting.view');

  const shipMeta = SHIP_STATUSES[o.shipStatus] || SHIP_STATUSES.unshipped;
  const edits = ordersMetaRepo.getEdits(o.id);
  const fieldHistory = Array.isArray(rawOrder.history) ? rawOrder.history : [];
  const isMasked = ctx.store.isMoneyMasked?.() || false;
  const fmtMoney = (v) => (isMasked ? '•••• تومان' : formatToman(v));
  const crmOm = crmRepo.getData()?.om?.[o.id] || null;
  const returnAmount = Number(rawOrder.returnInfo?.amount || (crmOm?.type === 'return' ? crmOm.returnAmount : 0) || 0);
  const hasReturn = Boolean(rawOrder.returnInfo || crmOm?.type === 'return');
  const qrMiniSvg = o.parcel?.barcode
    ? renderQrSvg(buildTrackingQrPayload(o), { className: 'qr-svg-mini', label: 'کد QR رهگیری پستی' })
    : '';

  // سفارش‌های دیگر همین مشتری
  const otherOrders = o.canonicalPhone
    ? state.orders
        .filter((x) => x.id !== o.id && toCanonicalPhone(x.phone) === o.canonicalPhone)
        .map((x) => ordersMetaRepo.enrichOrder(x))
        .slice(0, 6)
    : [];

  openDialog({
    title: `سفارش #${faNumber(o.oc || o.code)} · ${o.customerName}`,
    html: `
      <div class="stack">
        <div class="toolbar justify-between">
          <div class="toolbar">
            <span class="pill pill-${esc(shipMeta.tone)}">${esc(shipMeta.label)}</span>
            <span class="pill pill-info">کد سفارش: #${faNumber(o.oc || o.code)}</span>
            ${o.cc ? `<span class="pill pill-gold">کد مشتری: #${faNumber(o.cc)}</span>` : ''}
            ${o.rt === 'x' ? '<span class="pill pill-bad">🔄 نیاز به تعویض</span>' : ''}
            ${hasReturn ? `<span class="pill pill-bad">↩️ مرجوعی (${fmtMoney(returnAmount)})</span>` : ''}
            ${o.archived ? '<span class="pill pill-muted">🗄️ بایگانی‌شده</span>' : ''}
          </div>
          <div class="toolbar">
            ${
              canFlag
                ? `<button type="button" class="btn btn-sm ${o.flagged ? 'btn-gold' : ''}" id="od-flag" aria-label="ستاره‌دار">${o.flagged ? '★ نشان‌شده' : '☆ ستاره'}</button>`
                : ''
            }
            ${
              canPay
                ? `<button type="button" class="btn btn-sm ${o.rt === 'x' ? 'btn-danger' : ''}" data-wx="${esc(o.id)}">${o.rt === 'x' ? 'لغو تعویض' : '🔄 تعویض'}</button>`
                : ''
            }
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field">
            <label for="od-ws">وضعیت کاری سفارش</label>
            <select class="select" id="od-ws" data-ws="${esc(o.id)}" ${canEdit ? '' : 'disabled'}>
              ${Object.values(WORK_STATUSES)
                .map((w) => `<option value="${esc(w.key)}" ${o.ws === w.key ? 'selected' : ''}>${esc(w.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label>اطلاعات ثبت</label>
            <div class="small muted">${displayJalali(o.date)} · فروشنده: ${esc(o.seller)} · منبع: ${esc(o.src === 'link' ? 'لینک مشتری' : 'دستی/اکسل')}</div>
          </div>
        </div>

        ${
          o.match_reason || o.tags.length
            ? `<div class="toolbar">
                ${o.match_reason ? `<span class="pill pill-info">تطبیق: ${esc(o.match_reason)}</span>` : ''}
                ${o.tags.map((t) => `<span class="pill pill-warn">${esc(t)}</span>`).join('')}
              </div>`
            : ''
        }

        <div class="order-meta">
          <span><strong>موبایل:</strong> <span class="ltr mono">${esc(o.displayPhone || o.phone || '—')}</span></span>
          <span><strong>شهر:</strong> ${esc(o.city || 'نامشخص')}</span>
          <span><strong>محصول:</strong> ${esc(o.product)}</span>
          <span><strong>رنگ / سایز:</strong> ${esc(o.color || '—')} / ${esc(o.size || '—')}</span>
          <span><strong>مبلغ کل:</strong> ${fmtMoney(o.amountToman)}</span>
          <span><strong>دریافتی / روش:</strong> ${fmtMoney(o.deposit || 0)} (${esc(PAYMENT_METHODS[o.paymentMethod] || o.paymentMethod || '—')})</span>
          <span><strong>تأمین‌کننده:</strong> ${esc(o.sups.join(' + ') || o.supplier)}</span>
          <span><strong>کدپستی:</strong> <span class="ltr mono">${esc(o.postal_code || 'ثبت نشده')}</span></span>
        </div>

        <div class="field">
          <label>آدرس پستی</label>
          <div class="small">${esc(o.address || 'ثبت نشده')}</div>
        </div>

        <div class="toolbar">
          <button type="button" class="btn btn-sm" data-cp="${esc(o.displayPhone || o.phone || '')}" data-cp-lbl="تلفن">📋 کپی تلفن</button>
          <button type="button" class="btn btn-sm" data-cp="${esc(o.address || '')}" data-cp-lbl="آدرس">📋 کپی آدرس</button>
          ${
            o.parcel?.barcode
              ? `<button type="button" class="btn btn-sm" data-cp="${esc(o.parcel.barcode)}" data-cp-lbl="بارکد">📋 کپی بارکد</button>`
              : ''
          }
          <button type="button" class="btn btn-sm" id="od-qr-label">🏷️ برچسب QR پستی</button>
          ${o.displayPhone ? `<a class="btn btn-sm" href="${safeUrl(`tel:${o.displayPhone}`)}">📞 تماس</a>` : ''}
        </div>

        <!-- بخش مرسوله و ثبت دستی بارکد -->
        <div class="panel pad-sm stack">
          <div class="toolbar justify-between">
            <strong>📮 اطلاعات مرسوله و بارکد پستی</strong>
            ${
              o.delay !== null && o.delay !== undefined
                ? `<span class="pill ${o.delay > 7 ? 'pill-warn' : 'pill-ok'}">فاصله تا ارسال: ${faNumber(o.delay)} روز</span>`
                : ''
            }
          </div>
          ${
            o.parcel
              ? `<div class="qr-label-grid">
                   <div class="order-meta">
                     <span><strong>گیرنده:</strong> ${esc(o.parcel.receiver || o.customerName)}</span>
                     <span><strong>شهر مقصد:</strong> ${esc(o.parcel.city || o.city || '—')}</span>
                     <span><strong>تاریخ ارسال:</strong> ${displayJalali(o.parcel.date)}</span>
                     <span><strong>بارکد:</strong> <span class="mono ltr">${esc(o.parcel.barcode)}</span></span>
                   </div>
                   ${qrMiniSvg ? `<div class="qr-box">${qrMiniSvg}</div>` : ''}
                 </div>
                 <div class="toolbar">
                   <a class="btn btn-sm btn-primary" href="${safeUrl(`https://tracking.post.ir/?id=${encodeURIComponent(o.parcel.barcode)}`)}" target="_blank" rel="noopener noreferrer">🌐 استعلام در سایت پست ↗</a>
                   ${canSms ? '<button type="button" class="btn btn-sm btn-gold" id="od-send-barcode">💬 ارسال بارکد به مشتری</button>' : ''}
                   ${canClearBarcode ? '<button type="button" class="btn btn-sm btn-danger" id="od-clear-barcode">پاک کردن بارکد</button>' : ''}
                 </div>`
              : '<p class="small muted">هنوز مرسوله‌ای برای این سفارش ثبت نشده است.</p>'
          }
          ${
            canBarcode
              ? `<div class="form-grid-2">
                   <div class="field">
                     <label for="od-barcode">کد رهگیری ۲۴ رقمی</label>
                     <div class="toolbar">
                       <input class="input ltr mono flex-1" id="od-barcode" maxlength="30" placeholder="۲۴ رقم کد رهگیری پست" value="${esc(o.parcel?.barcode || '')}" />
                       <button type="button" class="btn btn-sm" id="od-scan-barcode" title="اسکن با دوربین یا بارکدخوان USB">📷 اسکن</button>
                     </div>
                   </div>
                   <div class="field">
                     <label for="od-ship-date">تاریخ ارسال (شمسی)</label>
                     <div class="toolbar">
                       <input class="input ltr flex-1" id="od-ship-date" value="${esc(o.parcel?.date || toJalaliISO())}" />
                       <button type="button" class="btn btn-sm" data-jalali-trigger="od-ship-date" aria-label="انتخاب تاریخ">📅</button>
                     </div>
                   </div>
                 </div>
                 <div class="toolbar justify-end">
                   <button type="button" class="btn btn-primary btn-sm" id="od-save-barcode">💾 ذخیره بارکد و ارسال‌شده</button>
                 </div>`
              : ''
          }
        </div>

        <!-- پیگیری دستی و یادداشت -->
        <div class="panel pad-sm stack">
          <div class="toolbar justify-between">
            <strong>📝 پیگیری دستی و یادداشت</strong>
            ${
              o.manualNote?.u
                ? `<span class="small muted">آخرین ثبت: ${esc(new Date(o.manualNote.u).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>`
                : ''
            }
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="od-fup-status">وضعیت پیگیری</label>
              <select class="select" id="od-fup-status" ${canNote ? '' : 'disabled'}>
                ${Object.entries(FOLLOWUP_STATUSES)
                  .map(([k, m]) => `<option value="${esc(k)}" ${(o.manualNote?.s || '') === k ? 'selected' : ''}>${esc(m.label)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="od-fup-text">متن یادداشت پیگیری</label>
              <input class="input" id="od-fup-text" value="${esc(o.manualNote?.t || o.notes || '')}" ${canNote ? '' : 'disabled'} />
            </div>
          </div>
          ${canNote ? '<div class="toolbar justify-end"><button type="button" class="btn btn-sm btn-primary" id="od-save-note">ذخیره یادداشت پیگیری</button></div>' : ''}
        </div>

        <!-- گالری عکس سفارش -->
        <div class="panel pad-sm">
          <div class="toolbar justify-between mb-2">
            <strong>📷 گالری عکس‌های سفارش (حداکثر ۸ عکس · نگهداری ۹۰ روزه روی دستگاه)</strong>
            ${
              canImg
                ? `<label class="btn btn-sm">＋ افزودن عکس<input type="file" id="od-photo-input" accept="image/*" hidden /></label>`
                : ''
            }
          </div>
          <div id="od-photos-area"><p class="muted small">در حال بارگذاری عکس‌ها...</p></div>
        </div>

        <!-- سفارش‌های دیگر همین مشتری -->
        ${
          otherOrders.length
            ? `<div class="panel pad-sm stack">
                 <strong class="small">🛍️ سفارش‌های دیگر این مشتری (${faNumber(otherOrders.length)})</strong>
                 <div class="toolbar">
                   ${otherOrders
                     .map(
                       (ot) => `<button type="button" class="chip" data-od-jump="${esc(ot.id)}">#${faNumber(ot.oc || ot.code)} · ${esc(ot.product)} (${displayJalali(ot.date)})</button>`
                     )
                     .join('')}
                 </div>
               </div>`
            : ''
        }

        <!-- سابقه تغییرات و تاریخچه فیلدبه‌فیلد سفارش -->
        ${
          fieldHistory.length || edits.length
            ? `<div class="panel pad-sm stack">
                 <strong class="small">📜 سابقه‌ی این سفارش (${faNumber(fieldHistory.length + edits.length)} رویداد)</strong>
                 ${fieldHistory
                   .slice(0, 12)
                   .map(
                     (h) => `<div class="small muted">• ${esc(new Date(h.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))} · <strong>${esc(h.by || 'کاربر')}</strong> · <strong>${esc(h.field)}</strong>: «${esc(String(h.from ?? '—'))}» ← «${esc(String(h.to ?? '—'))}»</div>`
                   )
                   .join('')}
                 ${edits
                   .slice(0, 8)
                   .map(
                     (ed) => `<div class="small muted">• ${esc(new Date(ed.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))} · <strong>${esc(ed.by)}</strong>: ${esc(ed.summary)}</div>`
                   )
                   .join('')}
               </div>`
            : ''
        }

        <!-- دکمه‌های پایانی -->
        <div class="toolbar">
          <button type="button" class="btn btn-sm btn-gold" id="od-customer-profile">👤 پروفایل مشتری</button>
          ${canAcc ? '<button type="button" class="btn btn-sm btn-primary" id="od-acc-edit">🧮 اعداد حسابداری</button>' : ''}
          ${canSms ? '<button type="button" class="btn btn-sm" id="od-msg-center">💬 مرکز پیام</button>' : ''}
          ${canEdit ? '<button type="button" class="btn btn-sm" id="od-edit">✏️ ویرایش کامل</button>' : ''}
          ${canPay || canEdit ? '<button type="button" class="btn btn-sm btn-danger" id="od-return-btn">↩️ ثبت مرجوعی کامل / جزئی</button>' : ''}
          ${
            canArchive
              ? `<button type="button" class="btn btn-sm btn-danger" id="od-archive">${o.archived ? '↩ بازگردانی از بایگانی' : '🗄️ بایگانی سفارش'}</button>`
              : ''
          }
        </div>
      </div>
    `,
    onMount(body, close) {
      attachJalaliPickers(body);

      // کپی با fallback و پیام «کپی شد»
      body.querySelectorAll('[data-cp]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const val = btn.dataset.cp;
          if (!val) {
            showToast('مقداری برای کپی ثبت نشده است.', 'warn');
            return;
          }
          const ok = await copyToClipboard(val);
          showToast(ok ? `${btn.dataset.cpLbl || 'متن'} کپی شد.` : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
        });
      });

      // تغییر وضعیت کاری (data-ws)
      body.querySelector('#od-ws')?.addEventListener('change', (e) => {
        const nextWs = e.target.value;
        ordersMetaRepo.setOm(o.id, { ws: nextWs });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, `تغییر وضعیت کاری به ${WORK_STATUSES[nextWs]?.label || nextWs}`);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) {
            if (nextWs === 'cancelled') t.status = 'cancelled';
            else if (nextWs === 'sent') t.status = 'shipped';
            else if (nextWs === 'transit') t.status = 'packing';
            else t.status = 'pending';
            t.updatedAt = Date.now();
            syncLinkOrderBack(s, t);
          }
        }, `تغییر وضعیت کاری سفارش #${o.oc || o.code}`);
        showToast('وضعیت کاری ذخیره شد.', 'ok');
      });

      // دکمه تعویض (data-wx)
      body.querySelector('[data-wx]')?.addEventListener('click', () => {
        const nextRt = o.rt === 'x' ? '' : 'x';
        ordersMetaRepo.setOm(o.id, { rt: nextRt });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, nextRt === 'x' ? 'علامت‌گذاری نیاز به تعویض' : 'برداشتن علامت تعویض');
        showToast(nextRt === 'x' ? 'سفارش به حالت «نیاز به تعویض» درآمد.' : 'علامت تعویض برداشته شد.', 'ok');
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ستاره
      body.querySelector('#od-flag')?.addEventListener('click', () => {
        const next = ordersMetaRepo.toggleFlag(o.id, o.flagged);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) t.flagged = next;
        });
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ذخیره یادداشت پیگیری دستی
      body.querySelector('#od-save-note')?.addEventListener('click', () => {
        const sVal = body.querySelector('#od-fup-status')?.value || '';
        const tVal = body.querySelector('#od-fup-text')?.value || '';
        ordersMetaRepo.setNote(o.id, { s: sVal, t: tVal });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, `به‌روزرسانی یادداشت پیگیری (${FOLLOWUP_STATUSES[sVal]?.label || 'یادداشت'})`);
        ctx.store.update((s) => {
          const t = s.orders.find((x) => x.id === o.id);
          if (t) {
            t.notes = cleanText(tVal, 400);
            t.updatedAt = Date.now();
          }
        });
        showToast('یادداشت پیگیری ذخیره شد.', 'ok');
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      });

      // ثبت دستی بارکد با اعتبارسنجی تاریخ، هشدار غیر ۲۴ رقم، جلوگیری از تکرار و تأیید جایگزینی
      const commitManualBarcode = (bc, shipDate) => {
        const delay = computeOrderDelayDays(o.date, shipDate);
        ctx.store.update((s) => {
          const target = s.orders.find((x) => x.id === o.id);
          if (target) {
            target.barcode = bc;
            target.shipStatus = 'shipped';
            target.status = 'shipped';
            target.delay = delay;
            target.match_reason = 'ثبت دستی بارکد';
            target.parcel = {
              receiver: target.customerName,
              city: target.city || '',
              date: shipDate,
              barcode: bc,
            };
            target.updatedAt = Date.now();
            syncLinkOrderBack(s, target);
          }
          if (!s.parcels.some((p) => p.barcode === bc)) {
            s.parcels.unshift({
              id: uid('prc'),
              date: shipDate,
              name: o.customerName,
              city: o.city,
              barcode: bc,
              orderId: o.id,
              source: 'manual',
            });
          }
        }, `ثبت دستی بارکد برای سفارش #${o.oc || o.code}`);
        ordersMetaRepo.setOm(o.id, { ws: 'sent' });
        ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, `ثبت بارکد ${bc} (${shipDate})`);
        showToast('بارکد ثبت و وضعیت سفارش «ارسال‌شده» شد.', 'ok');
        openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
      };

      body.querySelector('#od-qr-label')?.addEventListener('click', () => {
        openShippingLabelQrModal(o);
      });

      body.querySelector('#od-scan-barcode')?.addEventListener('click', () => {
        openCameraBarcodeScannerModal({
          title: `📷 اسکن بارکد سفارش #${faNumber(o.oc || o.code)}`,
          onDetected(code) {
            const inp = body.querySelector('#od-barcode');
            if (inp) {
              inp.value = code;
              inp.focus();
            }
            showToast(`کد ${code} اسکن شد؛ برای ثبت دکمه ذخیره بارکد را بزنید.`, 'ok');
          },
        });
      });

      body.querySelector('#od-save-barcode')?.addEventListener('click', () => {
        const rawBc = body.querySelector('#od-barcode')?.value.trim() || '';
        const rawDate = body.querySelector('#od-ship-date')?.value.trim() || toJalaliISO();
        if (!rawBc) {
          showToast('ابتدا شماره بارکد را وارد کنید.', 'warn');
          return;
        }
        const dateCheck = validateOrderInput({
          date: rawDate,
          customerName: o.customerName,
          product: o.product,
          amount: o.amountToman,
        });
        if (!dateCheck.ok) {
          showToast(dateCheck.error, 'bad');
          return;
        }
        const dupCheck = checkManualBarcodeDuplicate(ctx.store.getState().orders, o.id, rawBc);
        if (!dupCheck.ok) {
          showToast(dupCheck.error, 'bad');
          return;
        }
        const needConfirm = Boolean(o.parcel?.barcode && o.parcel.barcode !== dupCheck.barcode) || Boolean(dupCheck.warning);
        if (needConfirm) {
          const msg = [
            o.parcel?.barcode && o.parcel.barcode !== dupCheck.barcode
              ? `این سفارش قبلاً بارکد ${o.parcel.barcode} داشته است. آیا جایگزین شود؟`
              : '',
            dupCheck.warning,
          ]
            .filter(Boolean)
            .join(' — ');
          openConfirmSubDialog('تأیید ثبت بارکد', msg, () => commitManualBarcode(dupCheck.barcode, dateCheck.normalizedDate));
        } else {
          commitManualBarcode(dupCheck.barcode, dateCheck.normalizedDate);
        }
      });

      // ثبت مرجوعی کامل یا جزئی با اتصال هم‌زمان به CRM، حسابداری و برگشت موجودی انبار
      body.querySelector('#od-return-btn')?.addEventListener('click', () => {
        const dlg = document.createElement('dialog');
        dlg.className = 'app-dialog';
        const defaultAmt = returnAmount > 0 ? returnAmount : (o.amountToman || 0);
        dlg.innerHTML = `
          <div class="dialog-header">
            <h2>↩️ ثبت مرجوعی سفارش #${faNumber(o.oc || o.code)}</h2>
            <button type="button" class="icon-btn" data-ret-close aria-label="بستن">✕</button>
          </div>
          <form id="od-ret-form" class="dialog-body stack">
            <div class="form-grid-2">
              <div class="field">
                <label for="ret-kind">نوع مرجوعی</label>
                <select class="select" id="ret-kind">
                  <option value="full" ${!rawOrder.returnInfo || rawOrder.returnInfo.kind === 'full' ? 'selected' : ''}>مرجوعی کامل (کل مبلغ سفارش)</option>
                  <option value="partial" ${rawOrder.returnInfo?.kind === 'partial' ? 'selected' : ''}>مرجوعی جزئی (مبلغ دلخواه)</option>
                </select>
              </div>
              <div class="field">
                <label for="ret-amount">مبلغ برگشتی به مشتری (تومان)</label>
                <input class="input ltr" id="ret-amount" data-toman-input inputmode="numeric" value="${esc(defaultAmt)}" />
              </div>
              <div class="field">
                <label for="ret-reason">دلیل مرجوعی *</label>
                <select class="select" id="ret-reason">
                  ${RETURN_REASONS.map((r) => `<option value="${esc(r)}" ${rawOrder.returnInfo?.reason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label for="ret-note">توضیح تکمیلی</label>
                <input class="input" id="ret-note" placeholder="مثلاً تغییر سایز از ۴۲ به ۴۳" value="${esc(rawOrder.returnInfo?.note || '')}" />
              </div>
            </div>
            <label class="small">
              <input type="checkbox" id="ret-restock" checked />
              برگشت کالا به موجودی انبار (+۱ عدد برای «${esc(o.product)}»)
            </label>
            <div class="toolbar justify-end">
              <button type="button" class="btn btn-sm" data-ret-close>انصراف</button>
              <button type="submit" class="btn btn-sm btn-danger">✔ ثبت نهایی مرجوعی</button>
            </div>
          </form>
        `;
        const closeRet = () => {
          dlg.close();
          dlg.remove();
        };
        dlg.querySelectorAll('[data-ret-close]').forEach((b) => b.addEventListener('click', closeRet));
        attachTomanFormatter(dlg);

        const kindSel = dlg.querySelector('#ret-kind');
        const amtInp = dlg.querySelector('#ret-amount');
        const syncKind = () => {
          if (kindSel.value === 'full') {
            amtInp.value = String(o.amountToman || 0);
            amtInp.readOnly = true;
          } else {
            amtInp.readOnly = false;
          }
        };
        kindSel?.addEventListener('change', syncKind);
        syncKind();

        dlg.querySelector('#od-ret-form')?.addEventListener('submit', (ev) => {
          ev.preventDefault();
          const kind = kindSel.value === 'partial' ? 'partial' : 'full';
          const refundAmt = kind === 'full' ? (o.amountToman || 0) : parseAmount(amtInp.value);
          if (refundAmt <= 0 || refundAmt > (o.amountToman || refundAmt)) {
            showToast('مبلغ مرجوعی باید بیشتر از صفر و حداکثر برابر مبلغ سفارش باشد.', 'bad');
            return;
          }
          const reason = dlg.querySelector('#ret-reason').value || 'سایر';
          const note = cleanText(dlg.querySelector('#ret-note').value, 240);
          const restocked = Boolean(dlg.querySelector('#ret-restock').checked);
          const actor = ctx.store.getState().settings.operatorName || 'کاربر';

          // ۱) ثبت در CRM (om.type = 'return' بدون cancelled=true تا در گزارش فروش خالص و دلایل مرجوعی دقیق بیاید)
          crmRepo.mutate((d) => {
            d.om = d.om || {};
            d.om[o.id] = {
              ...(d.om[o.id] || {}),
              type: 'return',
              returnAmount: refundAmt,
              cancelled: false,
              updatedAt: Date.now(),
            };
          });

          // ۲) همگام‌سازی دلیل مرجوعی در حسابداری
          let accPeriodWarn = false;
          try {
            accRepo.saveOrderFin(o.id, o.date, { returnReason: reason, returnNote: note }, { actor });
          } catch {
            accPeriodWarn = true;
          }

          // ۳) برگشت کالا به انبار
          if (restocked) {
            const accFin = accRepo.getData()?.orderFin?.[o.id];
            const unitCost = Number(accFin?.buy || o.accounting?.buyCost || 0);
            accRepo.adjustInventory(
              {
                name: o.product,
                color: o.color || '',
                size: String(o.size || ''),
                qtyDelta: 1,
                unitCost,
              },
              actor
            );
          }

          // ۴) ثبت در سفارش + سابقه فیلدبه‌فیلد + Audit Log
          const retSummary = `${kind === 'full' ? 'مرجوعی کامل' : 'مرجوعی جزئی'} (${formatToman(refundAmt)}) — ${reason}`;
          ctx.store.update((s) => {
            const t = s.orders.find((x) => x.id === o.id);
            if (t) {
              t.returnInfo = {
                kind,
                amount: refundAmt,
                reason,
                note,
                restocked,
                at: Date.now(),
                by: actor,
              };
              t.history = Array.isArray(t.history) ? t.history : [];
              t.history.unshift({
                at: Date.now(),
                date: toJalaliISO(),
                by: actor,
                field: 'مرجوعی',
                from: hasReturn ? `مرجوعی (${formatToman(returnAmount)})` : 'عادی',
                to: retSummary + (restocked ? ' + برگشت به انبار' : ''),
              });
              if (t.history.length > 100) t.history.length = 100;
              t.updatedAt = Date.now();
            }
          }, `ثبت ${retSummary} برای سفارش #${o.oc || o.code}`);

          ordersMetaRepo.recordEdit(o.id, actor, retSummary);
          closeRet();
          showToast(
            accPeriodWarn
              ? 'مرجوعی و برگشت انبار ثبت شد (توجه: دوره حسابداری این ماه بسته است).'
              : 'مرجوعی ثبت و در CRM، حسابداری و انبار اعمال شد ✔',
            accPeriodWarn ? 'warn' : 'ok'
          );
          openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
        });

        document.body.appendChild(dlg);
        dlg.showModal();
      });

      // پاک کردن بارکد با تأیید
      body.querySelector('#od-clear-barcode')?.addEventListener('click', () => {
        openConfirmSubDialog(
          'حذف بارکد از سفارش',
          'بارکد از این سفارش جدا می‌شود و وضعیت ارسال به «ارسال‌نشده» برمی‌گردد. ادامه می‌دهید؟',
          () => {
            ctx.store.update((s) => {
              const t = s.orders.find((x) => x.id === o.id);
              if (t) {
                t.barcode = '';
                t.parcel = null;
                t.delay = null;
                t.shipStatus = 'unshipped';
                t.status = 'pending';
                t.match_reason = '';
                t.updatedAt = Date.now();
                syncLinkOrderBack(s, t);
              }
            }, `حذف بارکد سفارش #${o.oc || o.code}`);
            ordersMetaRepo.setOm(o.id, { ws: 'review' });
            ordersMetaRepo.recordEdit(o.id, ctx.store.getState().settings.operatorName, 'پاک کردن بارکد مرسوله');
            showToast('بارکد از سفارش پاک شد.', 'ok');
            openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
          }
        );
      });

      // گالری عکس‌ها
      const photosArea = body.querySelector('#od-photos-area');
      const loadPhotos = async () => {
        if (!photosArea) return;
        const photos = await getOrderPhotos(o.id);
        if (!photos.length) {
          photosArea.innerHTML = '<p class="muted small">هنوز عکسی برای این سفارش ثبت نشده است (فشرده‌سازی خودکار ۱۲۸۰px روی دستگاه).</p>';
          return;
        }
        photosArea.innerHTML = `<div class="photo-grid">
          ${photos
            .map(
              (p) => `
            <div class="photo-thumb">
              <img src="${esc(p.dataUrl)}" alt="عکس سفارش" data-view-photo="${esc(p.id)}" />
              <div class="photo-thumb-bar">
                <span class="small muted">${faNumber(daysUntilPhotoExpiry(p.createdAt))} روز</span>
                ${canImg ? `<button type="button" class="btn btn-sm btn-danger" data-del-photo="${esc(p.id)}" aria-label="حذف عکس">✕</button>` : ''}
              </div>
            </div>`
            )
            .join('')}
        </div>`;

        photosArea.querySelectorAll('[data-view-photo]').forEach((img) => {
          img.addEventListener('click', () => {
            const found = photos.find((x) => x.id === img.dataset.viewPhoto);
            if (!found) return;
            const lb = document.createElement('dialog');
            lb.className = 'app-dialog lightbox-dialog';
            lb.innerHTML = `
              <div class="dialog-header">
                <h2>نمای کامل عکس سفارش #${faNumber(o.oc || o.code)}</h2>
                <button type="button" class="icon-btn" data-lb-close aria-label="بستن">✕</button>
              </div>
              <div class="dialog-body">
                <img src="${esc(found.dataUrl)}" alt="نمای کامل عکس سفارش" class="lightbox-img" />
              </div>
            `;
            lb.querySelector('[data-lb-close]')?.addEventListener('click', () => lb.close());
            lb.addEventListener('click', (ev) => {
              if (ev.target === lb) lb.close();
            });
            lb.addEventListener('close', () => lb.remove());
            document.body.appendChild(lb);
            lb.showModal();
          });
        });

        photosArea.querySelectorAll('[data-del-photo]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await deleteOrderPhoto(btn.dataset.delPhoto);
            showToast('عکس از گالری سفارش حذف شد.', 'ok');
            loadPhotos();
          });
        });
      };
      loadPhotos();

      body.querySelector('#od-photo-input')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          await addOrderPhoto(o.id, file);
          showToast('عکس با کیفیت بهینه فشرده و ذخیره شد.', 'ok');
          loadPhotos();
        } catch (err) {
          showToast(err.message || 'خطا در ثبت عکس', 'bad');
        }
        e.target.value = '';
      });

      // پرش به سفارش دیگر همین مشتری
      body.querySelectorAll('[data-od-jump]').forEach((btn) => {
        btn.addEventListener('click', () => openOrderDetailModalUnified(ctx, btn.dataset.odJump, { onEdit, onMessage }));
      });

      body.querySelector('#od-send-barcode')?.addEventListener('click', () => {
        onMessage?.({ order: o, templateId: 'tpl_barcode' });
      });

      body.querySelector('#od-customer-profile')?.addEventListener('click', () => {
        close();
        ctx.actions.openCustomerProfile?.(o.phone);
      });

      body.querySelector('#od-acc-edit')?.addEventListener('click', () => {
        close();
        ctx.actions.openOrderFinancial?.(o.id);
      });

      body.querySelector('#od-msg-center')?.addEventListener('click', () => {
        onMessage?.({ order: o });
      });

      body.querySelector('#od-edit')?.addEventListener('click', () => {
        close();
        onEdit?.(o.id);
      });

      // بایگانی / بازگردانی با تأیید (هیچ حذف دائمی وجود ندارد)
      body.querySelector('#od-archive')?.addEventListener('click', () => {
        const actor = ctx.store.getState().settings.operatorName || 'کاربر';
        if (o.archived) {
          ordersMetaRepo.setOm(o.id, { del: false, dby: '' });
          ctx.store.update((s) => {
            const t = s.orders.find((x) => x.id === o.id);
            if (t) {
              t.archived = false;
              t.archivedBy = '';
            }
          }, `بازگردانی سفارش #${o.oc || o.code} از بایگانی`);
          showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
          openOrderDetailModalUnified(ctx, o.id, { onEdit, onMessage });
        } else {
          openConfirmSubDialog(
            'بایگانی سفارش (بدون حذف دائمی)',
            `سفارش #${faNumber(o.oc || o.code)} از فهرست فعال و آمار خارج می‌شود ولی هر زمان از بخش بایگانی قابل بازگردانی است.`,
            () => {
              ordersMetaRepo.setOm(o.id, { del: true, dby: actor });
              ordersMetaRepo.recordEdit(o.id, actor, 'انتقال سفارش به بایگانی');
              ctx.store.update((s) => {
                const t = s.orders.find((x) => x.id === o.id);
                if (t) {
                  t.archived = true;
                  t.archivedBy = actor;
                }
              }, `بایگانی سفارش #${o.oc || o.code}`);
              close();
              showToast('سفارش به بایگانی منتقل شد.', 'ok');
            }
          );
        }
      });
    },
  });
}

export {
  openOrderDetailModalUnified,
};
