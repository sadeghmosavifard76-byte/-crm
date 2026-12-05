/**
 * ماژول ارسال نوبتی پیام انبوه + بانک عکس‌های آماده (Bulk Sequential Messaging)
 *
 * امکانات:
 * - انتخاب مخاطبان بر اساس دسته‌بندی (همه، ارسال‌نشده‌ها، اعضای طلایی/پرو/VIP، متولدین هفته، انتخاب دستی)
 * - بانک عکس‌های آماده (ذخیره فشرده در IndexedDB) و کپی سریع عکس برای پیست در پیام‌رسان‌ها
 * - ارسال نوبتی گام‌به‌گام (۱ از N) در پیامک، واتساپ، تلگرام، بله و ایتا با جایگذاری خودکار نام و کد سفارش
 */

import { store } from '../core/store.js';
import { esc } from '../core/security.js';
import { faNumber, daysUntilJalaliBirthday, normalizePhone } from '../core/jalali.js';
import { MESSENGERS, renderTemplate, buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { listPromoPhotos, savePromoPhoto, deletePromoPhoto, copyDataUrlImageToClipboard } from '../services/photoStore.js';
import { openDialog, showToast } from '../ui/feedback.js';

function buildRecipientPool(segment) {
  const state = store.getState();
  const activeOrders = state.orders.filter((o) => !o.archived);
  const activeCustomers = state.customers.filter((c) => !c.archived);

  // محاسبه مجموع خرید هر شماره برای سطح باشگاه
  const spendByPhone = new Map();
  const latestOrderByPhone = new Map();
  for (const o of activeOrders) {
    const p = normalizePhone(o.phone);
    if (!p) continue;
    if (o.status !== 'cancelled') {
      spendByPhone.set(p, (spendByPhone.get(p) || 0) + (Number(o.amount) || 0));
    }
    const prev = latestOrderByPhone.get(p);
    if (!prev || (o.createdAt || 0) > (prev.createdAt || 0)) {
      latestOrderByPhone.set(p, o);
    }
  }

  const mapByPhone = new Map();
  const addEntry = (item) => {
    const p = normalizePhone(item.phone);
    if (!p || mapByPhone.has(p)) return;
    const latest = latestOrderByPhone.get(p);
    mapByPhone.set(p, {
      phone: p,
      name: item.name || item.customerName || 'مشتری گرامی',
      city: item.city || latest?.city || '',
      code: item.code || latest?.code || '',
      product: item.product || latest?.product || '',
      barcode: item.barcode || latest?.barcode || '',
      amount: item.amount || latest?.amount || 0,
      spend: spendByPhone.get(p) || 0,
      birthday: item.birthday || '',
    });
  };

  if (segment === 'unshipped') {
    activeOrders
      .filter((o) => o.status === 'pending' || o.status === 'packing')
      .forEach(addEntry);
  } else if (segment === 'vip') {
    activeCustomers.forEach((c) => {
      const p = normalizePhone(c.phone);
      const spend = spendByPhone.get(p) || 0;
      const pts = Math.floor(spend / 1000000) * 10 + (Number(c.bonusPoints) || 0);
      if (pts >= 80 || spend >= 6000000) addEntry(c);
    });
  } else if (segment === 'birthdays') {
    activeCustomers.forEach((c) => {
      const days = daysUntilJalaliBirthday(c.birthday);
      if (days !== null && days <= 14) addEntry(c);
    });
  } else {
    activeCustomers.forEach(addEntry);
    activeOrders.forEach(addEntry);
  }

  return Array.from(mapByPhone.values());
}

async function openBulkMessagingModal(initialSegment = 'all') {
  let segment = initialSegment;
  let channel = 'whatsapp';
  let templateBody = store.getState().templates[0]?.body || 'سلام {name} عزیز 🌹\nپیام ویژه از امپراطور چرم:';
  let selectedPhones = new Set();
  let selectedPhotoId = '';
  let promoPhotos = await listPromoPhotos();

  // وضعیت صف ارسال نوبتی
  let queue = [];
  let queueIdx = 0;
  let sentSet = new Set();

  const syncPool = () => {
    const pool = buildRecipientPool(segment);
    selectedPhones = new Set(pool.map((r) => r.phone));
    return pool;
  };

  let pool = syncPool();

  const renderModal = (bodyEl) => {
    const state = store.getState();
    const activePhoto = promoPhotos.find((p) => p.id === selectedPhotoId) || null;

    if (queue.length > 0) {
      const current = queue[queueIdx];
      const msgText = renderTemplate(templateBody, current);
      const url = buildMessengerUrl(channel, current.phone, msgText);
      const pct = Math.round((sentSet.size / queue.length) * 100);

      bodyEl.innerHTML = `
        <div class="stack">
          <div class="card">
            <div class="toolbar justify-between">
              <strong>ارسال نوبتی: نفر ${faNumber(queueIdx + 1)} از ${faNumber(queue.length)}</strong>
              <span class="pill pill-ok">ارسال‌شده: ${faNumber(sentSet.size)}</span>
            </div>
            <progress class="bar-progress ok mt-2" max="100" value="${pct}"></progress>
          </div>

          <div class="card">
            <div class="toolbar justify-between">
              <div>
                <strong>${esc(current.name)}</strong>
                <div class="muted small mono">${esc(current.phone)} · ${esc(current.city || '—')}</div>
              </div>
              <span class="pill ${sentSet.has(current.phone) ? 'pill-ok' : 'pill-warn'}">
                ${sentSet.has(current.phone) ? 'تیک خورده' : 'در نوبت'}
              </span>
            </div>
            <label class="field mt-2">
              <span>متن شخصی‌سازی‌شده برای این مشتری</span>
              <textarea id="bulk-step-text" rows="4">${esc(msgText)}</textarea>
            </label>
            ${
              activePhoto
                ? `<div class="toolbar mt-2">
                    <img src="${esc(activePhoto.dataUrl)}" alt="${esc(activePhoto.title)}" class="promo-mini-img" />
                    <div class="flex-1">
                      <div class="small fw-bold">عکس ضمیمه: ${esc(activePhoto.title)}</div>
                      <button type="button" class="btn btn-sm mt-1" id="bulk-copy-photo">📋 کپی عکس در کلیپ‌بورد (برای Paste)</button>
                    </div>
                  </div>`
                : ''
            }
          </div>

          <div class="toolbar justify-between">
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bulk-prev" ${queueIdx <= 0 ? 'disabled' : ''}>قبلی</button>
              <button type="button" class="btn btn-sm" id="bulk-copy-text">📋 کپی متن</button>
              <a class="btn btn-primary btn-sm" id="bulk-open-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
                🚀 باز کردن در ${esc(MESSENGERS.find((m) => m.id === channel)?.label || channel)}
              </a>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-gold btn-sm" id="bulk-next">
                ${queueIdx + 1 < queue.length ? '✓ ثبت و نفر بعدی' : '✓ پایان ارسال'}
              </button>
              <button type="button" class="btn btn-sm" id="bulk-back-config">بازگشت به تنظیمات</button>
            </div>
          </div>
        </div>
      `;

      bodyEl.querySelector('#bulk-copy-text')?.addEventListener('click', async () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        const ok = await copyToClipboard(txt);
        showToast(ok ? 'متن در کلیپ‌بورد کپی شد.' : 'کپی ناموفق بود.', ok ? 'ok' : 'bad');
      });

      bodyEl.querySelector('#bulk-copy-photo')?.addEventListener('click', async () => {
        if (!activePhoto) return;
        const ok = await copyDataUrlImageToClipboard(activePhoto.dataUrl);
        showToast(
          ok ? 'عکس در کلیپ‌بورد کپی شد؛ در پیام‌رسان Paste کنید.' : 'مرورگر کپی مستقیم عکس را پشتیبانی نکرد.',
          ok ? 'ok' : 'warn'
        );
      });

      bodyEl.querySelector('#bulk-open-link')?.addEventListener('click', () => {
        sentSet.add(current.phone);
      });

      bodyEl.querySelector('#bulk-prev')?.addEventListener('click', () => {
        if (queueIdx > 0) {
          queueIdx -= 1;
          renderModal(bodyEl);
        }
      });

      bodyEl.querySelector('#bulk-next')?.addEventListener('click', () => {
        sentSet.add(current.phone);
        if (queueIdx + 1 < queue.length) {
          queueIdx += 1;
          renderModal(bodyEl);
        } else {
          showToast(`ارسال نوبتی برای ${faNumber(sentSet.size)} مخاطب تکمیل شد.`, 'ok');
          queue = [];
          renderModal(bodyEl);
        }
      });

      bodyEl.querySelector('#bulk-back-config')?.addEventListener('click', () => {
        queue = [];
        renderModal(bodyEl);
      });
      return;
    }

    bodyEl.innerHTML = `
      <div class="stack">
        <div class="form-grid">
          <label class="field">
            <span>دسته مخاطبان</span>
            <select id="bulk-seg">
              <option value="all" ${segment === 'all' ? 'selected' : ''}>همه مشتریان و خریداران فعال</option>
              <option value="unshipped" ${segment === 'unshipped' ? 'selected' : ''}>سفارش‌های ارسال‌نشده</option>
              <option value="vip" ${segment === 'vip' ? 'selected' : ''}>اعضای طلایی / پرو / VIP باشگاه</option>
              <option value="birthdays" ${segment === 'birthdays' ? 'selected' : ''}>متولدین ۱۴ روز آینده</option>
            </select>
          </label>
          <label class="field">
            <span>پیام‌رسان مقصد</span>
            <select id="bulk-channel">
              ${MESSENGERS.map((m) => `<option value="${m.id}" ${channel === m.id ? 'selected' : ''}>${m.icon} ${m.label}</option>`).join('')}
            </select>
          </label>
          <label class="field full">
            <span>قالب آماده</span>
            <select id="bulk-tpl">
              <option value="">— انتخاب از قالب‌های ذخیره‌شده —</option>
              ${state.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}
            </select>
          </label>
          <label class="field full">
            <span>متن پیام (متغیرها: {name} {code} {product} {barcode} {amount} {city})</span>
            <textarea id="bulk-body" rows="4">${esc(templateBody)}</textarea>
          </label>
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>🖼️ بانک عکس‌های آماده (${faNumber(promoPhotos.length)})</strong>
            <label class="btn btn-sm">
              ＋ افزودن عکس آماده
              <input type="file" id="bulk-photo-upload" accept="image/*" hidden />
            </label>
          </div>
          ${
            promoPhotos.length
              ? `<div class="photo-grid">
                  ${promoPhotos
                    .map(
                      (p) => `
                    <div class="photo-thumb ${selectedPhotoId === p.id ? 'selected' : ''}">
                      <img src="${esc(p.dataUrl)}" alt="${esc(p.title)}" data-pick-promo="${esc(p.id)}" />
                      <div class="photo-thumb-bar">
                        <span class="small">${esc(p.title)}</span>
                        <button type="button" class="btn btn-sm btn-danger" data-del-promo="${esc(p.id)}" aria-label="حذف عکس">✕</button>
                      </div>
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="muted small">هنوز عکسی ذخیره نشده است. می‌توانید بنر تخفیف یا عکس محصول اضافه کنید تا هنگام ارسال کپی شود.</p>'
          }
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>مخاطبان انتخاب‌شده: ${faNumber(selectedPhones.size)} از ${faNumber(pool.length)}</strong>
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="bulk-sel-all">انتخاب همه</button>
              <button type="button" class="btn btn-sm" id="bulk-sel-none">لغو همه</button>
            </div>
          </div>
          <div class="scroll-y-md stack">
            ${
              pool.length
                ? pool
                    .map(
                      (r) => `
                  <label class="toolbar justify-between item-check-row">
                    <span>
                      <input type="checkbox" data-bulk-phone="${esc(r.phone)}" ${selectedPhones.has(r.phone) ? 'checked' : ''} />
                      <strong>${esc(r.name)}</strong>
                      <span class="muted small mono">${esc(r.phone)}</span>
                    </span>
                    <span class="muted small">${esc(r.city || '—')}</span>
                  </label>`
                    )
                    .join('')
                : '<p class="muted small">مخاطبی در این دسته‌بندی یافت نشد.</p>'
            }
          </div>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn btn-primary" id="bulk-start-btn" ${selectedPhones.size === 0 ? 'disabled' : ''}>
            🚀 شروع ارسال نوبتی (${faNumber(selectedPhones.size)} نفر)
          </button>
        </div>
      </div>
    `;

    bodyEl.querySelector('#bulk-seg')?.addEventListener('change', (e) => {
      segment = e.target.value;
      pool = syncPool();
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#bulk-channel')?.addEventListener('change', (e) => {
      channel = e.target.value;
    });

    bodyEl.querySelector('#bulk-tpl')?.addEventListener('change', (e) => {
      const tpl = state.templates.find((t) => t.id === e.target.value);
      if (tpl) {
        templateBody = tpl.body;
        const ta = bodyEl.querySelector('#bulk-body');
        if (ta) ta.value = tpl.body;
      }
    });

    bodyEl.querySelector('#bulk-body')?.addEventListener('input', (e) => {
      templateBody = e.target.value;
    });

    bodyEl.querySelector('#bulk-photo-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const rec = await savePromoPhoto(file);
        promoPhotos = await listPromoPhotos();
        selectedPhotoId = rec.id;
        showToast('عکس آماده با موفقیت فشرده و ذخیره شد.', 'ok');
        renderModal(bodyEl);
      } catch (err) {
        showToast(err.message || 'خطا در ذخیره عکس', 'bad');
      }
    });

    bodyEl.querySelectorAll('[data-pick-promo]').forEach((img) => {
      img.addEventListener('click', () => {
        const id = img.dataset.pickPromo;
        selectedPhotoId = selectedPhotoId === id ? '' : id;
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelectorAll('[data-del-promo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await deletePromoPhoto(btn.dataset.delPromo);
        if (selectedPhotoId === btn.dataset.delPromo) selectedPhotoId = '';
        promoPhotos = await listPromoPhotos();
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelector('#bulk-sel-all')?.addEventListener('click', () => {
      selectedPhones = new Set(pool.map((r) => r.phone));
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#bulk-sel-none')?.addEventListener('click', () => {
      selectedPhones.clear();
      renderModal(bodyEl);
    });

    bodyEl.querySelectorAll('[data-bulk-phone]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) selectedPhones.add(chk.dataset.bulkPhone);
        else selectedPhones.delete(chk.dataset.bulkPhone);
        const startBtn = bodyEl.querySelector('#bulk-start-btn');
        if (startBtn) {
          startBtn.disabled = selectedPhones.size === 0;
          startBtn.textContent = `🚀 شروع ارسال نوبتی (${faNumber(selectedPhones.size)} نفر)`;
        }
      });
    });

    bodyEl.querySelector('#bulk-start-btn')?.addEventListener('click', () => {
      queue = pool.filter((r) => selectedPhones.has(r.phone));
      if (!queue.length) return;
      queueIdx = 0;
      sentSet = new Set();
      renderModal(bodyEl);
    });
  };

  openDialog({
    title: '💬 ارسال نوبتی پیام انبوه و بانک عکس آماده',
    html: '',
    onMount: (bodyEl) => renderModal(bodyEl),
  });
}

export {
  openBulkMessagingModal,
};
