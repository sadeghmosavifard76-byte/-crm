/**
 * ماژول «سفارش‌های از لینک مشتری» (مرحله ۷)
 *
 * امکانات:
 * - تنظیم نشانی فرم عمومی مشتری و ساخت لینک اختصاصی هر فروشنده (?s=نام_فروشنده) با کپی و اشتراک
 * - تب‌های وضعیت: جدید، تأییدشده، ردشده، همه
 * - نمایش امن عکس محصول/رسید (فقط data:image/jpeg|png|webp معتبر)
 * - تأیید (data-loa): باز کردن فرم ثبت دستی پیش‌پر؛ پس از ذخیره: src='link'، برچسب «لینک»،
 *   استفاده از کد acc_code رزروشده در صورت آزاد بودن، و ثبت status='approved', order_id, reviewed_by, reviewed_at
 * - رد (data-lor) با تایید درون‌برنامه‌ای؛ حذف نرم (data-lod) فقط برای مدیر
 * - همگام‌سازی برگشتی هوشمند (acc_code, ship_status, barcode, ship_date, synced_at) فقط در صورت تغییر
 */

import { esc, cleanText, can } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import { ordersMetaRepo, getShipStatus } from '../core/ordersEngine.js';
import { copyToClipboard } from '../services/messaging.js';
import { openDialog, showToast } from '../ui/feedback.js';

let activeTab = 'new'; // 'new' | 'approved' | 'rejected' | 'all'

function isSafeLinkImage(url) {
  if (!url || typeof url !== 'string') return false;
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(url.trim()) && url.length <= 2_200_000;
}

function buildSellerLinkUrl(baseFormUrl, sellerName) {
  const cleanBase = cleanText(baseFormUrl, 300);
  if (!cleanBase) return '';
  try {
    const u = new URL(cleanBase);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (sellerName) u.searchParams.set('s', sellerName);
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * همگام‌سازی برگشتی اطلاعات سفارش رسمی به رکورد سفارش لینکی (فقط وقتی فیلدی تغییر کرده باشد)
 */
function syncLinkOrderBack(state, order) {
  if (!order || !Array.isArray(state?.linkOrders)) return false;
  const target = state.linkOrders.find(
    (l) => !l.deletedAt && (l.order_id === order.id || (order.link_id && l.id === order.link_id))
  );
  if (!target) return false;

  const accCode = ordersMetaRepo.getOrderCode(order) || order.oc || order.code || 0;
  const shipStatus = getShipStatus(order);
  const barcode = order.parcel?.barcode || order.barcode || '';
  const shipDate = order.parcel?.date || order.shipDate || '';

  const changed =
    target.acc_code !== accCode ||
    target.ship_status !== shipStatus ||
    (target.barcode || '') !== barcode ||
    (target.ship_date || '') !== shipDate;

  if (!changed) return false;

  target.acc_code = accCode;
  target.ship_status = shipStatus;
  target.barcode = barcode;
  target.ship_date = shipDate;
  target.synced_at = Date.now();
  return true;
}

function openInAppConfirmDialog(title, message, onConfirm) {
  const dlg = document.createElement('dialog');
  dlg.className = 'app-dialog';
  dlg.innerHTML = `
    <div class="dialog-header">
      <h2>${esc(title)}</h2>
      <button type="button" class="icon-btn" data-cf-no aria-label="بستن">✕</button>
    </div>
    <div class="dialog-body stack">
      <p class="small">${esc(message)}</p>
      <div class="toolbar justify-end">
        <button type="button" class="btn btn-sm" data-cf-no>انصراف</button>
        <button type="button" class="btn btn-sm btn-danger" data-cf-yes>تأیید و ادامه</button>
      </div>
    </div>
  `;
  const finish = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.querySelectorAll('[data-cf-no]').forEach((b) => b.addEventListener('click', finish));
  dlg.querySelector('[data-cf-yes]')?.addEventListener('click', () => {
    finish();
    onConfirm();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
}

function openLinkOrdersModal(ctx, { onApprovePrefill } = {}) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canReview = can(role, 'o.review');
  const isAdmin = Boolean(role.isAdmin);
  const allLinks = (state.linkOrders || []).filter((l) => !l.deletedAt);

  // همگام‌سازی برگشتی خودکار برای سفارش‌های تأییدشده
  let syncedAny = false;
  ctx.store.update((s) => {
    for (const o of s.orders) {
      if (o.link_id || s.linkOrders.some((l) => l.order_id === o.id)) {
        if (syncLinkOrderBack(s, o)) syncedAny = true;
      }
    }
  });
  if (syncedAny) {
    showToast('وضعیت ارسال سفارش‌های لینکی همگام‌سازی شد.', 'ok');
  }

  const normalizeStatus = (st) => (st === 'imported' ? 'approved' : st || 'new');
  const countBy = (st) => allLinks.filter((l) => normalizeStatus(l.status) === st).length;
  const visible =
    activeTab === 'all'
      ? allLinks
      : allLinks.filter((l) => normalizeStatus(l.status) === activeTab);

  const formUrl = ordersMetaRepo.getLinkFormUrl();
  const sellers = state.lists?.sellers || [];

  openDialog({
    title: `📩 سفارش‌های از لینک مشتری (${faNumber(allLinks.length)})`,
    html: `
      <div class="stack">
        <div class="panel pad-sm">
          <strong class="small">🔗 ساخت لینک اختصاصی فروشنده برای ارسال به مشتری</strong>
          <div class="form-grid-2 mt-2">
            <div class="field">
              <label for="lo-form-url">نشانی فرم عمومی سفارش</label>
              <input class="input ltr" id="lo-form-url" placeholder="https://yourdomain.ir/order-form" value="${esc(formUrl)}" />
            </div>
            <div class="field">
              <label for="lo-seller-sel">فروشنده (پارامتر ?s=)</label>
              <select class="select" id="lo-seller-sel">
                <option value="">بدون نام فروشنده</option>
                ${sellers.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="toolbar mt-2">
            <button type="button" class="btn btn-sm btn-primary" id="lo-save-url">💾 ذخیره نشانی</button>
            <button type="button" class="btn btn-sm btn-gold" id="lo-copy-link">📋 کپی لینک فروشنده</button>
            <button type="button" class="btn btn-sm" id="lo-share-link">📤 اشتراک لینک</button>
          </div>
        </div>

        <div class="chip-bar">
          <button type="button" class="chip ${activeTab === 'new' ? 'active' : ''}" data-lo-tab="new">جدید (${faNumber(countBy('new'))})</button>
          <button type="button" class="chip ${activeTab === 'approved' ? 'active' : ''}" data-lo-tab="approved">تأییدشده (${faNumber(countBy('approved'))})</button>
          <button type="button" class="chip ${activeTab === 'rejected' ? 'active' : ''}" data-lo-tab="rejected">ردشده (${faNumber(countBy('rejected'))})</button>
          <button type="button" class="chip ${activeTab === 'all' ? 'active' : ''}" data-lo-tab="all">همه (${faNumber(allLinks.length)})</button>
        </div>

        ${
          visible.length
            ? `<div class="bar-list scroll-y-md">
                ${visible
                  .map((l) => {
                    const st = normalizeStatus(l.status);
                    const tone = st === 'approved' ? 'ok' : st === 'rejected' ? 'bad' : 'gold';
                    const lbl = st === 'approved' ? 'تأییدشده' : st === 'rejected' ? 'ردشده' : 'جدید';
                    const safeProdImg = isSafeLinkImage(l.product_img || l.productImg) ? (l.product_img || l.productImg) : '';
                    const safeRecImg = isSafeLinkImage(l.receipt_img || l.receiptImg) ? (l.receipt_img || l.receiptImg) : '';
                    return `
                      <div class="order-card">
                        <div class="order-card-top">
                          <div>
                            <strong>${esc(l.name)}</strong>
                            <span class="pill pill-${tone}">${lbl}</span>
                            ${l.acc_code ? `<span class="pill pill-info">کد رزرو #${faNumber(l.acc_code)}</span>` : ''}
                            <div class="small muted">${esc(l.product || '—')} · ${esc(l.city || '—')} · ${formatToman(l.amount || 0)}</div>
                            <div class="small muted ltr">${esc(l.phone || '—')} · فروشنده: ${esc(l.seller || 'نامشخص')}</div>
                            ${l.address ? `<div class="small muted">${esc(l.address)}</div>` : ''}
                            ${
                              st === 'approved' && (l.barcode || l.ship_status)
                                ? `<div class="small muted">وضعیت همگام برگشتی: ${esc(l.ship_status || '—')} ${l.barcode ? `· بارکد: ${esc(l.barcode)}` : ''} ${l.ship_date ? `· ${displayJalali(l.ship_date)}` : ''}</div>`
                                : ''
                            }
                            ${l.reviewed_by ? `<div class="small muted">بررسی توسط: ${esc(l.reviewed_by)}</div>` : ''}
                          </div>
                        </div>

                        ${
                          safeProdImg || safeRecImg
                            ? `<div class="photo-grid mt-2">
                                ${safeProdImg ? `<div class="photo-thumb"><img src="${esc(safeProdImg)}" alt="عکس محصول" /><span class="small">عکس محصول</span></div>` : ''}
                                ${safeRecImg ? `<div class="photo-thumb"><img src="${esc(safeRecImg)}" alt="عکس رسید" /><span class="small">عکس رسید</span></div>` : ''}
                               </div>`
                            : ''
                        }

                        <div class="order-actions mt-2">
                          ${
                            st === 'new' && canReview
                              ? `<button type="button" class="btn btn-sm btn-primary" data-loa="${esc(l.id)}">✔ تأیید و ثبت در سفارش‌ها</button>
                                 <button type="button" class="btn btn-sm btn-danger" data-lor="${esc(l.id)}">✕ رد کردن</button>`
                              : ''
                          }
                          ${
                            l.order_id
                              ? `<button type="button" class="btn btn-sm" data-lo-open="${esc(l.order_id)}">باز کردن سفارش</button>`
                              : ''
                          }
                          ${
                            isAdmin
                              ? `<button type="button" class="btn btn-sm" data-lod="${esc(l.id)}">🗄️ بایگانی (حذف نرم)</button>`
                              : ''
                          }
                        </div>
                      </div>`;
                  })
                  .join('')}
              </div>`
            : '<div class="empty-state"><strong>سفارشی در این تب وجود ندارد.</strong></div>'
        }
      </div>
    `,
    onMount(body, close) {
      body.querySelectorAll('[data-lo-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTab = btn.dataset.loTab;
          openLinkOrdersModal(ctx, { onApprovePrefill });
        });
      });

      const getBuiltLink = () => {
        const base = body.querySelector('#lo-form-url')?.value.trim() || '';
        const seller = body.querySelector('#lo-seller-sel')?.value || '';
        return buildSellerLinkUrl(base, seller);
      };

      body.querySelector('#lo-save-url')?.addEventListener('click', () => {
        const val = body.querySelector('#lo-form-url')?.value.trim() || '';
        ordersMetaRepo.setLinkFormUrl(val);
        showToast('نشانی فرم عمومی سفارش ذخیره شد.', 'ok');
      });

      body.querySelector('#lo-copy-link')?.addEventListener('click', async () => {
        const built = getBuiltLink();
        if (!built) {
          showToast('ابتدا نشانی معتبر فرم (با https://) را وارد کنید.', 'warn');
          return;
        }
        ordersMetaRepo.setLinkFormUrl(body.querySelector('#lo-form-url')?.value.trim() || '');
        const ok = await copyToClipboard(built);
        showToast(ok ? 'لینک اختصاصی فروشنده کپی شد.' : 'کپی انجام نشد.', ok ? 'ok' : 'warn');
      });

      body.querySelector('#lo-share-link')?.addEventListener('click', async () => {
        const built = getBuiltLink();
        if (!built) {
          showToast('ابتدا نشانی معتبر فرم را وارد کنید.', 'warn');
          return;
        }
        if (navigator.share) {
          try {
            await navigator.share({ title: 'فرم ثبت سفارش امپراطور چرم', url: built });
            return;
          } catch {
            // fallback to copy
          }
        }
        await copyToClipboard(built);
        showToast('لینک کپی شد و آماده ارسال است.', 'ok');
      });

      // تأیید سفارش لینکی (data-loa): باز کردن فرم ثبت دستی پیش‌پر
      body.querySelectorAll('[data-loa]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.loa;
          const item = ctx.store.getState().linkOrders.find((x) => x.id === id);
          if (!item) return;
          close();
          if (typeof onApprovePrefill === 'function') {
            onApprovePrefill(item);
          } else {
            ctx.actions.openOrderForm?.(null, { linkOrder: item });
          }
        });
      });

      // رد سفارش لینکی (data-lor) با تایید درون‌برنامه‌ای
      body.querySelectorAll('[data-lor]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.lor;
          openInAppConfirmDialog(
            'رد سفارش لینکی',
            'آیا از رد کردن این سفارش لینکی مطمئن هستید؟ (رکورد در تب ردشده‌ها باقی می‌ماند)',
            () => {
              ctx.store.update((s) => {
                const item = s.linkOrders.find((x) => x.id === id);
                if (!item) return;
                item.status = 'rejected';
                item.reviewed_by = s.settings.operatorName || 'کاربر';
                item.reviewed_at = Date.now();
              }, 'رد کردن سفارش از لینک مشتری');
              showToast('سفارش لینکی رد شد.', 'warn');
              openLinkOrdersModal(ctx, { onApprovePrefill });
            }
          );
        });
      });

      // حذف نرم سفارش لینکی (data-lod) — فقط مدیر
      body.querySelectorAll('[data-lod]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!isAdmin) return;
          const id = btn.dataset.lod;
          openInAppConfirmDialog(
            'بایگانی (حذف نرم) سفارش لینکی',
            'این رکورد از لیست سفارش‌های لینکی مخفی می‌شود و حذف دائمی رخ نمی‌دهد. ادامه می‌دهید؟',
            () => {
              ctx.store.update((s) => {
                const item = s.linkOrders.find((x) => x.id === id);
                if (item) {
                  item.deletedAt = Date.now();
                  item.deletedBy = s.settings.operatorName || 'مدیر';
                }
              }, 'حذف نرم سفارش لینکی توسط مدیر');
              showToast('سفارش لینکی بایگانی شد.', 'ok');
              openLinkOrdersModal(ctx, { onApprovePrefill });
            }
          );
        });
      });

      body.querySelectorAll('[data-lo-open]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          ctx.actions.openOrderDetail?.(btn.dataset.loOpen);
        });
      });
    },
  });
}

export {
  isSafeLinkImage,
  buildSellerLinkUrl,
  syncLinkOrderBack,
  openLinkOrdersModal,
};
