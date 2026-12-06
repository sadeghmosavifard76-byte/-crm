/**
 * ماژول ارسال نوبتی پیام انبوه + چندعکس ضمیمه + صف پایدار قابل ادامه (Bulk Sequential Messaging)
 *
 * امکانات:
 * - انتخاب مخاطبان بر اساس دسته‌بندی (همه، خریدار قدیمی مدتی نیامده، ارسال‌نشده‌ها، اعضای طلایی/پرو/VIP، متولدین ۱۴ روز آینده)
 * - حذف خودکار شماره‌های تکراری بر اساس شماره نرمال‌شده (canonical phone)
 * - امکان پیوست ۱ یا چند عکس (هر عکس ≤ ۲ مگابایت، فشرده در IndexedDB) و کپی سریع هر عکس
 * - پیش‌نمایش زنده پیام با جایگذاری {name}، {code}، {product} و {barcode}
 * - ذخیره وضعیت صف در localStorage تا کاربر بتواند بعد از بستن صفحه، دقیقاً از ادامه صف ادامه دهد
 * - ثبت پیام‌های ارسالی در messageLog و لاگ ممیزی
 */

import { store } from '../core/store.js';
import { esc, uid, cleanText } from '../core/security.js';
import { faNumber, daysUntilJalaliBirthday, toJalaliISO } from '../core/jalali.js';
import { buildAllCustomerProfiles, toCanonicalPhone, formatDisplayPhone } from '../core/crmEngine.js';
import { MESSENGERS, renderTemplate, buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import { listPromoPhotos, savePromoPhoto, deletePromoPhoto, copyDataUrlImageToClipboard } from '../services/photoStore.js';
import { openDialog, showToast } from '../ui/feedback.js';

const BULK_QUEUE_KEY = 'emperor_bulk_queue_v1';
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function loadSavedBulkQueue() {
  try {
    const raw = localStorage.getItem(BULK_QUEUE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.queue) || parsed.queue.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveBulkQueueState(payload) {
  try {
    if (!payload || !payload.queue?.length) {
      localStorage.removeItem(BULK_QUEUE_KEY);
      return;
    }
    localStorage.setItem(BULK_QUEUE_KEY, JSON.stringify({
      ...payload,
      savedAt: Date.now(),
    }));
  } catch {
    // ignore storage quota errors
  }
}

function buildRecipientPool(segment) {
  const state = store.getState();
  const activeOrders = state.orders.filter((o) => !o.archived);
  const activeCustomers = state.customers.filter((c) => !c.archived);

  const spendByPhone = new Map();
  const latestOrderByPhone = new Map();
  for (const o of activeOrders) {
    const canon = toCanonicalPhone(o.phone);
    if (!canon) continue;
    if (o.status !== 'cancelled') {
      spendByPhone.set(canon, (spendByPhone.get(canon) || 0) + (Number(o.amount) || 0));
    }
    const prev = latestOrderByPhone.get(canon);
    if (!prev || (o.createdAt || 0) > (prev.createdAt || 0)) {
      latestOrderByPhone.set(canon, o);
    }
  }

  // حذف قطعی تکراری‌ها بر اساس شماره نرمال‌شده (canonical)
  const mapByCanon = new Map();
  const addEntry = (item) => {
    const canon = toCanonicalPhone(item.phone);
    if (!canon || mapByCanon.has(canon)) return;
    const latest = latestOrderByPhone.get(canon);
    mapByCanon.set(canon, {
      canon,
      phone: formatDisplayPhone(canon),
      name: item.name || item.customerName || 'مشتری گرامی',
      city: item.city || latest?.city || '',
      code: item.code || latest?.code || '',
      product: item.product || latest?.product || '',
      barcode: item.barcode || latest?.barcode || '',
      amount: item.amount || latest?.amount || 0,
      spend: spendByPhone.get(canon) || 0,
      birthday: item.birthday || '',
      orderCount: item.orderCount || 0,
      daysSinceLastOrder: item.daysSinceLastOrder ?? null,
    });
  };

  if (segment === 'dormant') {
    const profiles = buildAllCustomerProfiles(state);
    profiles.filter((p) => p.isDormantBuyer).forEach((p) => addEntry({
      phone: p.phone,
      name: p.name,
      city: p.city,
      code: p.code,
      orderCount: p.orderCount,
      daysSinceLastOrder: p.daysSinceLastOrder,
    }));
  } else if (segment === 'unshipped') {
    activeOrders
      .filter((o) => o.status === 'pending' || o.status === 'packing')
      .forEach(addEntry);
  } else if (segment === 'vip') {
    const profiles = buildAllCustomerProfiles(state);
    profiles
      .filter((p) => p.isBuyer && (p.tier === 'Gold' || p.tier === 'Pro' || p.netSales >= 6000000))
      .forEach((p) => addEntry({ phone: p.phone, name: p.name, city: p.city, code: p.code }));
  } else if (segment === 'birthdays') {
    activeCustomers.forEach((c) => {
      const days = daysUntilJalaliBirthday(c.birthday);
      if (days !== null && days <= 14) addEntry(c);
    });
  } else {
    activeCustomers.forEach(addEntry);
    activeOrders.forEach(addEntry);
  }

  return Array.from(mapByCanon.values());
}

async function openBulkMessagingModal(initialSegment = 'all') {
  let segment = initialSegment;
  let channel = 'whatsapp';
  let templateBody = store.getState().templates[0]?.body || 'سلام {name} عزیز 🌹\nکد شما: {code}\nپیام ویژه از امپراطور چرم:';
  let selectedPhones = new Set();
  let selectedPhotoIds = new Set();
  let promoPhotos = await listPromoPhotos();

  // وضعیت صف ارسال نوبتی (قابل بازیابی از localStorage)
  let savedResume = loadSavedBulkQueue();
  let queue = [];
  let queueIdx = 0;
  let sentSet = new Set();

  const persistQueue = () => {
    if (!queue.length) {
      saveBulkQueueState(null);
      return;
    }
    saveBulkQueueState({
      segment,
      channel,
      templateBody,
      selectedPhotoIds: Array.from(selectedPhotoIds),
      queue,
      queueIdx,
      sentPhones: Array.from(sentSet),
    });
  };

  const syncPool = () => {
    const pool = buildRecipientPool(segment);
    selectedPhones = new Set(pool.map((r) => r.phone));
    return pool;
  };

  let pool = syncPool();

  const logSentMessage = (recipient, text) => {
    const actor = store.getState().settings.operatorName || 'اپراتور';
    store.update((s) => {
      s.messageLog = Array.isArray(s.messageLog) ? s.messageLog : [];
      s.messageLog.unshift({
        id: uid('msg'),
        phone: recipient.phone,
        name: recipient.name,
        channel,
        kind: 'پیام انبوه',
        text: cleanText(text, 400),
        photoCount: selectedPhotoIds.size,
        date: toJalaliISO(),
        at: Date.now(),
        by: actor,
      });
      if (s.messageLog.length > 1000) s.messageLog.length = 1000;
    }, `ارسال پیام انبوه به ${recipient.name}`);
  };

  const renderModal = (bodyEl) => {
    const state = store.getState();
    const activePhotos = promoPhotos.filter((p) => selectedPhotoIds.has(p.id));

    if (queue.length > 0) {
      const current = queue[queueIdx] || queue[0];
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
            <div class="small muted mt-1">وضعیت صف به‌صورت خودکار ذخیره می‌شود؛ هر زمان می‌توانید صفحه را ببندید و بعداً از همین نقطه ادامه دهید.</div>
          </div>

          <div class="card">
            <div class="toolbar justify-between">
              <div>
                <strong>${esc(current.name)}</strong>
                <div class="muted small mono">${esc(current.phone)} · ${esc(current.city || '—')}${current.code ? ` · کد #${faNumber(current.code)}` : ''}</div>
              </div>
              <span class="pill ${sentSet.has(current.phone) ? 'pill-ok' : 'pill-warn'}">
                ${sentSet.has(current.phone) ? 'ارسال شد ✓' : 'در نوبت'}
              </span>
            </div>
            <label class="field mt-2">
              <span>متن شخصی‌سازی‌شده برای این مشتری</span>
              <textarea id="bulk-step-text" rows="4">${esc(msgText)}</textarea>
            </label>
            ${
              activePhotos.length
                ? `<div class="stack mt-2">
                    <div class="small fw-bold">🖼️ عکس‌های ضمیمه‌شده (${faNumber(activePhotos.length)} عکس · کلیک برای کپی):</div>
                    <div class="photo-grid">
                      ${activePhotos
                        .map(
                          (ph) => `<div class="photo-thumb">
                            <img src="${esc(ph.dataUrl)}" alt="${esc(ph.title)}" />
                            <div class="photo-thumb-bar">
                              <span class="small">${esc(ph.title)}</span>
                              <button type="button" class="btn btn-sm" data-bulk-copy-photo="${esc(ph.id)}">📋 کپی</button>
                            </div>
                          </div>`
                        )
                        .join('')}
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
                ${queueIdx + 1 < queue.length ? '✓ ارسال شد و بعدی' : '✓ پایان ارسال'}
              </button>
              <button type="button" class="btn btn-sm btn-danger" id="bulk-cancel-queue">لغو صف</button>
            </div>
          </div>
        </div>
      `;

      bodyEl.querySelector('#bulk-copy-text')?.addEventListener('click', async () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        const ok = await copyToClipboard(txt);
        showToast(ok ? 'متن در کلیپ‌بورد کپی شد.' : 'کپی ناموفق بود.', ok ? 'ok' : 'bad');
      });

      bodyEl.querySelectorAll('[data-bulk-copy-photo]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ph = activePhotos.find((x) => x.id === btn.dataset.bulkCopyPhoto);
          if (!ph) return;
          const ok = await copyDataUrlImageToClipboard(ph.dataUrl);
          showToast(
            ok ? `عکس «${ph.title}» در کلیپ‌بورد کپی شد؛ در پیام‌رسان Paste کنید.` : 'مرورگر کپی مستقیم عکس را پشتیبانی نکرد.',
            ok ? 'ok' : 'warn'
          );
        });
      });

      bodyEl.querySelector('#bulk-open-link')?.addEventListener('click', () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        if (!sentSet.has(current.phone)) {
          sentSet.add(current.phone);
          logSentMessage(current, txt);
          persistQueue();
        }
      });

      bodyEl.querySelector('#bulk-prev')?.addEventListener('click', () => {
        if (queueIdx > 0) {
          queueIdx -= 1;
          persistQueue();
          renderModal(bodyEl);
        }
      });

      bodyEl.querySelector('#bulk-next')?.addEventListener('click', () => {
        const txt = bodyEl.querySelector('#bulk-step-text')?.value || msgText;
        if (!sentSet.has(current.phone)) {
          sentSet.add(current.phone);
          logSentMessage(current, txt);
        }
        if (queueIdx + 1 < queue.length) {
          queueIdx += 1;
          persistQueue();
          renderModal(bodyEl);
        } else {
          const doneCount = sentSet.size;
          queue = [];
          savedResume = null;
          persistQueue();
          showToast(`ارسال نوبتی برای ${faNumber(doneCount)} مخاطب تکمیل شد 🎉`, 'ok');
          renderModal(bodyEl);
        }
      });

      bodyEl.querySelector('#bulk-cancel-queue')?.addEventListener('click', () => {
        queue = [];
        savedResume = null;
        persistQueue();
        renderModal(bodyEl);
      });
      return;
    }

    const previewTarget = pool.find((r) => selectedPhones.has(r.phone)) || pool[0] || {
      name: 'مشتری نمونه',
      code: '1001',
      product: 'کفش چرم طبیعی',
      barcode: '987654321012345678901234',
      city: 'تهران',
    };
    const previewText = renderTemplate(templateBody, previewTarget);

    bodyEl.innerHTML = `
      <div class="stack">
        ${
          savedResume
            ? `<div class="card warn-bar toolbar justify-between">
                <div class="small">
                  <strong>⏸️ یک صف ارسال ناتمام ذخیره شده است:</strong>
                  نفر ${faNumber((savedResume.queueIdx || 0) + 1)} از ${faNumber(savedResume.queue.length)} (${faNumber((savedResume.sentPhones || []).length)} ارسال‌شده)
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-primary btn-sm" id="bulk-resume-btn">▶️ ادامه صف قبلی</button>
                  <button type="button" class="btn btn-sm btn-danger" id="bulk-discard-resume">حذف صف قبلی</button>
                </div>
              </div>`
            : ''
        }

        <div class="form-grid">
          <label class="field">
            <span>دسته مخاطبان (حذف خودکار شماره‌های تکراری)</span>
            <select id="bulk-seg">
              <option value="all" ${segment === 'all' ? 'selected' : ''}>همه مشتریان و خریداران فعال</option>
              <option value="dormant" ${segment === 'dormant' ? 'selected' : ''}>🕰️ خریدار قدیمی که مدتی نیامده (≥۲ خرید)</option>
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
          <div class="small fw-bold mb-1">👁️ پیش‌نمایش زنده برای «${esc(previewTarget.name)}» (کد: ${esc(String(previewTarget.code || '—'))}):</div>
          <div class="small muted" id="bulk-live-preview">${esc(previewText).replace(/\n/g, '<br />')}</div>
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>🖼️ عکس‌های ضمیمه (${faNumber(selectedPhotoIds.size)} انتخاب‌شده از ${faNumber(promoPhotos.length)} · هر عکس ≤ ۲MB)</strong>
            <label class="btn btn-sm">
              ＋ افزودن یک یا چند عکس
              <input type="file" id="bulk-photo-upload" accept="image/*" multiple hidden />
            </label>
          </div>
          ${
            promoPhotos.length
              ? `<div class="photo-grid">
                  ${promoPhotos
                    .map(
                      (p) => `
                    <div class="photo-thumb ${selectedPhotoIds.has(p.id) ? 'selected' : ''}">
                      <img src="${esc(p.dataUrl)}" alt="${esc(p.title)}" data-pick-promo="${esc(p.id)}" />
                      <div class="photo-thumb-bar">
                        <span class="small">${selectedPhotoIds.has(p.id) ? '✓ ' : ''}${esc(p.title)}</span>
                        <button type="button" class="btn btn-sm btn-danger" data-del-promo="${esc(p.id)}" aria-label="حذف عکس">✕</button>
                      </div>
                    </div>`
                    )
                    .join('')}
                </div>`
              : '<p class="muted small">می‌توانید یک یا چند عکس محصول یا بنر تخفیف (حداکثر ۲ مگابایت برای هر عکس) اضافه کنید تا هنگام ارسال کپی شوند.</p>'
          }
        </div>

        <div class="card">
          <div class="toolbar justify-between mb-2">
            <strong>مخاطبان یکتا انتخاب‌شده: ${faNumber(selectedPhones.size)} از ${faNumber(pool.length)}</strong>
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
                    <span class="muted small">
                      ${r.daysSinceLastOrder !== null && segment === 'dormant' ? `${faNumber(r.orderCount)} خرید · ${faNumber(r.daysSinceLastOrder)} روز` : esc(r.city || '—')}
                    </span>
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

    bodyEl.querySelector('#bulk-resume-btn')?.addEventListener('click', () => {
      if (!savedResume) return;
      segment = savedResume.segment || 'all';
      channel = savedResume.channel || 'whatsapp';
      templateBody = savedResume.templateBody || templateBody;
      selectedPhotoIds = new Set(savedResume.selectedPhotoIds || []);
      queue = savedResume.queue || [];
      queueIdx = Math.min(savedResume.queueIdx || 0, Math.max(0, queue.length - 1));
      sentSet = new Set(savedResume.sentPhones || []);
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#bulk-discard-resume')?.addEventListener('click', () => {
      savedResume = null;
      saveBulkQueueState(null);
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#bulk-seg')?.addEventListener('change', (e) => {
      segment = e.target.value;
      pool = syncPool();
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#bulk-channel')?.addEventListener('change', (e) => {
      channel = e.target.value;
    });

    const updateLivePreview = () => {
      const el = bodyEl.querySelector('#bulk-live-preview');
      if (el) el.innerHTML = esc(renderTemplate(templateBody, previewTarget)).replace(/\n/g, '<br />');
    };

    bodyEl.querySelector('#bulk-tpl')?.addEventListener('change', (e) => {
      const tpl = state.templates.find((t) => t.id === e.target.value);
      if (tpl) {
        templateBody = tpl.body;
        const ta = bodyEl.querySelector('#bulk-body');
        if (ta) ta.value = tpl.body;
        updateLivePreview();
      }
    });

    bodyEl.querySelector('#bulk-body')?.addEventListener('input', (e) => {
      templateBody = e.target.value;
      updateLivePreview();
    });

    bodyEl.querySelector('#bulk-photo-upload')?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      let added = 0;
      for (const file of files) {
        if (file.size > MAX_UPLOAD_BYTES) {
          showToast(`فایل «${file.name}» بزرگ‌تر از ۲ مگابایت است و رد شد.`, 'warn');
          continue;
        }
        try {
          const rec = await savePromoPhoto(file);
          selectedPhotoIds.add(rec.id);
          added += 1;
        } catch (err) {
          showToast(err.message || 'خطا در ذخیره عکس', 'bad');
        }
      }
      if (added > 0) {
        promoPhotos = await listPromoPhotos();
        showToast(`${faNumber(added)} عکس آماده با موفقیت فشرده و پیوست شد.`, 'ok');
        renderModal(bodyEl);
      }
      e.target.value = '';
    });

    bodyEl.querySelectorAll('[data-pick-promo]').forEach((img) => {
      img.addEventListener('click', () => {
        const id = img.dataset.pickPromo;
        if (selectedPhotoIds.has(id)) selectedPhotoIds.delete(id);
        else selectedPhotoIds.add(id);
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelectorAll('[data-del-promo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await deletePromoPhoto(btn.dataset.delPromo);
        selectedPhotoIds.delete(btn.dataset.delPromo);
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
      // حذف مجدد تکراری‌ها بر اساس canonical phone
      const seen = new Set();
      queue = [];
      for (const r of pool) {
        if (!selectedPhones.has(r.phone)) continue;
        const c = toCanonicalPhone(r.phone);
        if (!c || seen.has(c)) continue;
        seen.add(c);
        queue.push(r);
      }
      if (!queue.length) return;
      queueIdx = 0;
      sentSet = new Set();
      persistQueue();
      renderModal(bodyEl);
    });
  };

  openDialog({
    title: '💬 ارسال نوبتی پیام انبوه و پیوست چندعکس',
    html: '',
    onMount: (bodyEl) => renderModal(bodyEl),
  });
}

export {
  buildRecipientPool,
  openBulkMessagingModal,
};
