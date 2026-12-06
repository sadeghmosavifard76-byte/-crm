/**
 * ماژول «کد رهگیری و رسیدهای پستی» (مرحله ۵)
 *
 * شامل:
 * - جستجوی هوشمند فارسی در مرسوله‌ها + چاپ برچسب پستی فارسی
 * - خواندن PDF رسید انبوه اداره پست (داخلی بدون اینترنت)، CSV یا متن خام
 * - تطبیق دقیق با موتور scoreOne / matchAll / applyMatch (امتیازهای ۱۰۰/۹۰/۸۰/۷۰/۶۰/۵۰/۴۰، هر بارکد یک سفارش، بررسی مجدد ارسال‌نشده‌های قدیمی)
 * - دو حالت بررسی: «همه کنار هم» و «یکی‌یکی»
 */

import { esc, safeUrl, uid, can } from '../core/security.js';
import { faNumber, normalizePersian, displayJalali, toJalaliISO } from '../core/jalali.js';
import { ordersMetaRepo, matchAll, applyMatch } from '../core/ordersEngine.js';
import { parsePostalReceiptText } from '../services/importExport.js';
import { extractReceiptFromFile, openPostalPrintModal } from '../services/pdfReceiptService.js';
import { openCameraBarcodeScannerModal } from '../services/barcodeScanner.js';
import { openShippingLabelQrModal } from '../services/qrEncoder.js';
import { openDialog, showToast, renderBarList } from '../ui/feedback.js';
import { syncLinkOrderBack } from './ordersLinkModal.js';

let searchQuery = '';
let matchFilter = 'all'; // 'all' | 'linked' | 'unlinked'

function renderParcelsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const canSmart = can(role, 'p.smart') || can(role, 'parcels.import');
  const canImport = can(role, 'p.pickpdf') || can(role, 'p.paste') || can(role, 'parcels.import');

  const q = normalizePersian(searchQuery);
  const parcels = state.parcels.filter((p) => {
    if (matchFilter === 'linked' && !p.orderId) return false;
    if (matchFilter === 'unlinked' && p.orderId) return false;
    if (!q) return true;
    return normalizePersian(`${p.name} ${p.city} ${p.barcode}`).includes(q);
  });

  const linkedCount = state.parcels.filter((p) => Boolean(p.orderId)).length;
  const cityCounts = new Map();
  for (const p of state.parcels) {
    const city = p.city || 'نامشخص';
    cityCounts.set(city, (cityCounts.get(city) || 0) + 1);
  }
  const cityBars = Array.from(cityCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, value]) => ({ label, value, display: `${faNumber(value)} مرسوله` }));

  root.innerHTML = `
    <section class="kpi-grid">
      <div class="kpi-card info">
        <span class="kpi-label">کل مرسوله‌های ثبت‌شده</span>
        <strong class="kpi-value">${faNumber(state.parcels.length)}</strong>
      </div>
      <div class="kpi-card ok">
        <span class="kpi-label">متصل به سفارش</span>
        <strong class="kpi-value">${faNumber(linkedCount)}</strong>
      </div>
      <div class="kpi-card warn">
        <span class="kpi-label">بدون سفارش در اپ</span>
        <strong class="kpi-value">${faNumber(state.parcels.length - linkedCount)}</strong>
      </div>
    </section>

    <section class="panel">
      <div class="panel-header">
        <h3>📮 جستجو، ورود رسید و تطبیق هوشمند پستی</h3>
        <div class="toolbar">
          <button type="button" class="btn btn-sm" id="prc-scan-btn">📷 اسکن بارکد</button>
          ${canSmart ? '<button type="button" class="btn btn-sm btn-gold" id="prc-rematch-btn">🧠 تطبیق مجدد ارسال‌نشده‌ها</button>' : ''}
          <button type="button" class="btn btn-sm" id="prc-print-btn">🖨️ چاپ برچسب پستی</button>
          ${canImport ? '<button type="button" class="btn btn-primary btn-sm" id="prc-import-btn">📄 ورود رسید پست (PDF / متن / CSV)</button>' : ''}
        </div>
      </div>

      <div class="toolbar">
        <input
          type="search"
          class="input search-grow"
          id="prc-search"
          placeholder="جستجوی هوشمند نام، فامیلی، شهر یا بخشی از کد رهگیری..."
          value="${esc(searchQuery)}"
        />
        <div class="chip-bar">
          <button type="button" class="chip ${matchFilter === 'all' ? 'active' : ''}" data-pm="all">همه</button>
          <button type="button" class="chip ${matchFilter === 'linked' ? 'active' : ''}" data-pm="linked">متصل به سفارش</button>
          <button type="button" class="chip ${matchFilter === 'unlinked' ? 'active' : ''}" data-pm="unlinked">بدون سفارش</button>
        </div>
      </div>

      ${
        parcels.length
          ? `<div class="card-grid">
              ${parcels
                .map(
                  (p) => `
                <article class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(p.name)}</strong>
                      <div class="small muted">${esc(p.city)} · ${displayJalali(p.date)}</div>
                    </div>
                    <span class="pill ${p.orderId ? 'pill-ok' : 'pill-warn'}">${p.orderId ? 'متصل به سفارش' : 'آزاد'}</span>
                  </div>
                  <div class="mono ltr small fw-bold">${esc(p.barcode)}</div>
                  <div class="order-actions">
                    <a class="btn btn-sm btn-primary" href="${safeUrl(`https://tracking.post.ir/?id=${encodeURIComponent(p.barcode)}`)}" target="_blank" rel="noopener noreferrer">پیگیری در پست ↗</a>
                    <button type="button" class="btn btn-sm" data-prc-qr="${esc(p.id)}">🏷️ QR</button>
                    ${p.orderId ? `<button type="button" class="btn btn-sm" data-prc-ord="${esc(p.orderId)}">مشاهده سفارش</button>` : ''}
                  </div>
                </article>`
                )
                .join('')}
            </div>`
          : '<div class="empty-state"><strong>مرسوله‌ای پیدا نشد.</strong></div>'
      }
    </section>

    <section class="panel">
      <h3>شهرهای مقصد پرتکرار</h3>
      ${renderBarList(cityBars)}
    </section>
  `;

  // تطبیق مجدد سفارش‌های ارسال‌نشده قدیمی با کل مرسوله‌های ثبت‌شده
  root.querySelector('#prc-rematch-btn')?.addEventListener('click', () => {
    const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
    let applied = 0;
    ctx.store.update((s) => {
      const matches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
      applied = applyMatch(s.orders, matches);
      for (const m of matches) {
        const prc = s.parcels.find((p) => p.barcode === m.barcode);
        if (prc) prc.orderId = m.orderId;
        const ord = s.orders.find((o) => o.id === m.orderId);
        if (ord) syncLinkOrderBack(s, ord);
      }
    }, 'اجرای تطبیق هوشمند مجدد مرسولات با سفارش‌های ارسال‌نشده');
    showToast(
      applied > 0
        ? `${faNumber(applied)} سفارش با الگوریتم هوشمند تطبیق یافت.`
        : 'تطبیق جدیدی برای تأمین‌کننده‌های مشمول یافت نشد.',
      applied > 0 ? 'ok' : 'warn'
    );
  });

  root.querySelector('#prc-import-btn')?.addEventListener('click', () => openReceiptImportModal(ctx));
  root.querySelector('#prc-print-btn')?.addEventListener('click', () => {
    const printable = state.orders.filter((o) => !o.archived && o.status !== 'cancelled');
    openPostalPrintModal(printable);
  });
  root.querySelector('#prc-search')?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderParcelsView(root, ctx);
    const next = root.querySelector('#prc-search');
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });
  root.querySelectorAll('[data-pm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      matchFilter = btn.dataset.pm;
      renderParcelsView(root, ctx);
    });
  });
  root.querySelector('#prc-scan-btn')?.addEventListener('click', () => {
    openCameraBarcodeScannerModal({
      title: '📷 اسکن بارکد مرسوله',
      onDetected(code) {
        const hitParcel = state.parcels.find((p) => String(p.barcode || '').includes(code));
        if (hitParcel?.orderId) {
          showToast(`سفارش متصل به بارکد ${code} باز شد.`, 'ok');
          ctx.actions.openOrderDetail(hitParcel.orderId);
          return;
        }
        searchQuery = code;
        renderParcelsView(root, ctx);
        showToast(hitParcel ? 'مرسوله در فهرست فیلتر شد.' : `جستجو برای بارکد ${code} انجام شد.`, hitParcel ? 'ok' : 'warn');
      },
    });
  });

  root.querySelectorAll('[data-prc-qr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prc = state.parcels.find((p) => p.id === btn.dataset.prcQr);
      if (!prc) return;
      const linked = prc.orderId ? state.orders.find((o) => o.id === prc.orderId) : null;
      if (linked) {
        openShippingLabelQrModal(ordersMetaRepo.enrichOrder(linked));
      } else {
        openShippingLabelQrModal({
          code: '—',
          customerName: prc.name || 'گیرنده',
          city: prc.city || '',
          date: prc.date || '',
          barcode: prc.barcode,
          parcel: { receiver: prc.name, city: prc.city, date: prc.date, barcode: prc.barcode },
        });
      }
    });
  });

  root.querySelectorAll('[data-prc-ord]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openOrderDetail(btn.dataset.prcOrd));
  });
}

function openReceiptImportModal(ctx) {
  const orders = ctx.store.getState().orders.filter((o) => !o.archived);
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  let stagedRows = [];
  let reviewMode = 'all'; // 'all' | 'one'
  let oneIdx = 0;

  const enrichStagedWithSmartMatch = (rows) => {
    const asParcels = rows.map((r) => ({
      id: r.id,
      receiver: r.name,
      name: r.name,
      city: r.city,
      date: r.date || toJalaliISO(),
      barcode: r.barcode,
    }));
    const smartMatches = matchAll(orders, asParcels, { eligibleSuppliers });
    const byBarcode = new Map(smartMatches.map((m) => [m.barcode, m]));
    return rows.map((r) => {
      const m = byBarcode.get(r.barcode);
      if (m) {
        return {
          ...r,
          matchedOrderId: m.orderId,
          confidence: m.score,
          matchStatus: m.status,
          matchReason: m.reason,
          delay: m.delay,
          approved: m.status === 'shipped',
        };
      }
      return { ...r, matchStatus: r.matchedOrderId ? 'suspicious' : '', matchReason: r.matchedOrderId ? 'تطبیق عمومی نام' : '' };
    });
  };

  openDialog({
    title: '📄 ورود و تطبیق هوشمند رسید پستی (PDF / CSV / متن)',
    html: `
      <div class="stack">
        <p class="small muted">
          فایل PDF رسید انبوه اداره پست (خوانش داخلی بدون اینترنت) یا متن رسید را وارد کنید. تطبیق دقیق (امتیاز ۱۰۰/۹۰/۸۰/۷۰/۶۰/۵۰/۴۰، یک بارکد برای یک سفارش) روی تأمین‌کننده‌های مشمول (${esc(eligibleSuppliers.join('، '))}) انجام می‌شود.
        </p>
        <div class="toolbar">
          <label class="btn btn-gold btn-sm">
            📂 انتخاب فایل رسید (PDF / CSV / TXT)
            <input type="file" id="rcp-file" accept=".pdf,.csv,.txt" hidden />
          </label>
          <button type="button" class="btn btn-primary btn-sm" id="rcp-parse-btn">🔍 تحلیل و تطبیق متن زیر</button>
        </div>
        <div class="field">
          <label for="rcp-input">متن رسید پستی (اختیاری — هر ردیف در یک خط)</label>
          <textarea class="textarea" id="rcp-input" rows="4" placeholder="987654321098765432101111 مریم کاظمی اصفهان"></textarea>
        </div>
        <div id="rcp-preview"></div>
      </div>
    `,
    onMount(body, close) {
      const previewEl = body.querySelector('#rcp-preview');

      const commitApproved = () => {
        const approved = stagedRows.filter((r) => r.approved);
        if (!approved.length) {
          showToast('هیچ ردیفی برای ثبت انتخاب نشده است.', 'warn');
          return;
        }
        ctx.store.update((s) => {
          const usedBarcodes = new Set(s.orders.map((o) => o.parcel?.barcode || o.barcode).filter(Boolean));
          for (const row of approved) {
            if (!s.parcels.some((p) => p.barcode === row.barcode)) {
              s.parcels.unshift({
                id: uid('prc'),
                date: row.date || toJalaliISO(),
                name: row.name,
                city: row.city,
                barcode: row.barcode,
                orderId: row.matchedOrderId || '',
                source: 'receipt-import',
              });
            }
            if (row.matchedOrderId && !usedBarcodes.has(row.barcode)) {
              const ord = s.orders.find((o) => o.id === row.matchedOrderId);
              if (ord) {
                usedBarcodes.add(row.barcode);
                const nextShip = row.matchStatus === 'suspicious' ? 'suspicious' : 'shipped';
                ord.barcode = row.barcode;
                ord.shipStatus = nextShip;
                ord.status = nextShip === 'shipped' ? 'shipped' : ord.status;
                ord.match_reason = row.matchReason || 'تطبیق رسید پستی';
                ord.delay = row.delay ?? null;
                ord.parcel = {
                  receiver: row.name,
                  city: row.city,
                  date: row.date || toJalaliISO(),
                  barcode: row.barcode,
                };
                ord.updatedAt = Date.now();
                if (nextShip === 'shipped') ordersMetaRepo.setOm(ord.id, { ws: 'sent' });
                syncLinkOrderBack(s, ord);
              }
            }
          }
          // بازبررسی سفارش‌های قدیمی ارسال‌نشده با رسیدهای تازه ثبت‌شده
          const extraMatches = matchAll(s.orders, s.parcels, { eligibleSuppliers });
          applyMatch(s.orders, extraMatches);
        }, `ثبت ${approved.length} بارکد از رسید پستی با تطبیق هوشمند`);
        close();
        showToast(`${faNumber(approved.length)} بارکد پستی با موفقیت ثبت و تطبیق شد.`, 'ok');
      };

      const renderPreview = () => {
        if (!stagedRows.length) {
          previewEl.innerHTML = '<p class="small muted">هنوز کد رهگیری ۲۴ رقمی معتبری استخراج نشده است.</p>';
          return;
        }
        const approvedCount = stagedRows.filter((r) => r.approved).length;
        const matchedCount = stagedRows.filter((r) => Boolean(r.matchedOrderId)).length;

        const headerBar = `
          <div class="toolbar justify-between mb-2">
            <div class="chip-bar">
              <button type="button" class="chip ${reviewMode === 'all' ? 'active' : ''}" id="rcp-mode-all">همه کنار هم (${faNumber(stagedRows.length)})</button>
              <button type="button" class="chip ${reviewMode === 'one' ? 'active' : ''}" id="rcp-mode-one">بررسی یکی‌یکی</button>
            </div>
            <div class="toolbar">
              <button type="button" class="btn btn-sm" id="rcp-pick-sure">⭐ انتخاب مطمئن‌ها (${faNumber(matchedCount)})</button>
              <button type="button" class="btn btn-primary btn-sm" id="rcp-commit-btn">✅ تأیید و ثبت (${faNumber(approvedCount)})</button>
            </div>
          </div>
        `;

        if (reviewMode === 'one') {
          oneIdx = Math.max(0, Math.min(oneIdx, stagedRows.length - 1));
          const r = stagedRows[oneIdx];
          const pct = Math.round(((oneIdx + 1) / stagedRows.length) * 100);
          previewEl.innerHTML = `
            ${headerBar}
            <div class="order-card">
              <div class="toolbar justify-between">
                <strong>مرسوله ${faNumber(oneIdx + 1)} از ${faNumber(stagedRows.length)}</strong>
                <span class="pill ${r.matchStatus === 'shipped' ? 'pill-ok' : r.matchStatus === 'suspicious' ? 'pill-gold' : 'pill-muted'}">
                  ${r.matchReason ? esc(r.matchReason) : 'بدون تطبیق خودکار'}
                </span>
              </div>
              <progress class="bar-progress ok" max="100" value="${pct}"></progress>
              <div class="mt-2">
                <strong>${esc(r.name)} · ${esc(r.city)}</strong>
                <div class="mono ltr small">${esc(r.barcode)}</div>
              </div>
              <div class="field mt-2">
                <label>اتصال به سفارش</label>
                <select class="select" id="rcp-one-ord">
                  <option value="">بدون اتصال به سفارش</option>
                  ${orders
                    .map(
                      (o) => `<option value="${esc(o.id)}" ${r.matchedOrderId === o.id ? 'selected' : ''}>
                        #${faNumber(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)} (${esc(o.city)})
                      </option>`
                    )
                    .join('')}
                </select>
              </div>
              <div class="toolbar justify-between mt-2">
                <div class="toolbar">
                  <button type="button" class="btn btn-sm btn-primary" id="rcp-one-mine">✓ مشتری من است</button>
                  <button type="button" class="btn btn-sm btn-danger" id="rcp-one-notmine">✕ مال من نیست</button>
                </div>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm" id="rcp-one-prev" ${oneIdx <= 0 ? 'disabled' : ''}>قبلی</button>
                  <button type="button" class="btn btn-sm" id="rcp-one-next" ${oneIdx + 1 >= stagedRows.length ? 'disabled' : ''}>بعدی</button>
                </div>
              </div>
            </div>
          `;
        } else {
          previewEl.innerHTML = `
            ${headerBar}
            <div class="scroll-y-md bar-list">
              ${stagedRows
                .map(
                  (r, idx) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(r.name)} · ${esc(r.city)}</strong>
                      <div class="mono ltr small">${esc(r.barcode)}</div>
                      ${r.matchReason ? `<div class="small muted">${esc(r.matchReason)}</div>` : ''}
                    </div>
                    <label class="small"><input type="checkbox" data-rcp-chk="${idx}" ${r.approved ? 'checked' : ''} /> تأیید</label>
                  </div>
                  <div class="field">
                    <label>اتصال به سفارش</label>
                    <select class="select" data-rcp-ord="${idx}">
                      <option value="">بدون اتصال به سفارش</option>
                      ${orders
                        .map(
                          (o) => `<option value="${esc(o.id)}" ${r.matchedOrderId === o.id ? 'selected' : ''}>
                            #${faNumber(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)} (${esc(o.city)})
                          </option>`
                        )
                        .join('')}
                    </select>
                  </div>
                </div>`
                )
                .join('')}
            </div>
          `;
        }

        previewEl.querySelector('#rcp-mode-all')?.addEventListener('click', () => {
          reviewMode = 'all';
          renderPreview();
        });
        previewEl.querySelector('#rcp-mode-one')?.addEventListener('click', () => {
          reviewMode = 'one';
          renderPreview();
        });
        previewEl.querySelector('#rcp-pick-sure')?.addEventListener('click', () => {
          stagedRows.forEach((r) => {
            r.approved = r.matchStatus === 'shipped' || Boolean(r.matchedOrderId);
          });
          renderPreview();
        });
        previewEl.querySelector('#rcp-commit-btn')?.addEventListener('click', commitApproved);
        previewEl.querySelector('#rcp-one-ord')?.addEventListener('change', (e) => {
          stagedRows[oneIdx].matchedOrderId = e.target.value;
        });
        previewEl.querySelector('#rcp-one-mine')?.addEventListener('click', () => {
          stagedRows[oneIdx].approved = true;
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-notmine')?.addEventListener('click', () => {
          stagedRows[oneIdx].approved = false;
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-prev')?.addEventListener('click', () => {
          if (oneIdx > 0) oneIdx -= 1;
          renderPreview();
        });
        previewEl.querySelector('#rcp-one-next')?.addEventListener('click', () => {
          if (oneIdx + 1 < stagedRows.length) oneIdx += 1;
          renderPreview();
        });
        previewEl.querySelectorAll('[data-rcp-chk]').forEach((chk) => {
          chk.addEventListener('change', () => {
            stagedRows[Number(chk.dataset.rcpChk)].approved = chk.checked;
            renderPreview();
          });
        });
        previewEl.querySelectorAll('[data-rcp-ord]').forEach((sel) => {
          sel.addEventListener('change', () => {
            stagedRows[Number(sel.dataset.rcpOrd)].matchedOrderId = sel.value;
          });
        });
      };

      body.querySelector('#rcp-file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const { rawText } = await extractReceiptFromFile(file);
          const inputEl = body.querySelector('#rcp-input');
          if (inputEl) inputEl.value = rawText.slice(0, 8000);
          stagedRows = enrichStagedWithSmartMatch(parsePostalReceiptText(rawText, orders));
          oneIdx = 0;
          showToast(
            stagedRows.length ? `${faNumber(stagedRows.length)} کد رهگیری ۲۴ رقمی استخراج و تطبیق شد.` : 'کد رهگیری ۲۴ رقمی یافت نشد.',
            stagedRows.length ? 'ok' : 'warn'
          );
          renderPreview();
        } catch (err) {
          showToast(err.message || 'خطا در خواندن فایل رسید', 'bad');
        }
        e.target.value = '';
      });

      body.querySelector('#rcp-parse-btn')?.addEventListener('click', () => {
        const text = body.querySelector('#rcp-input').value;
        stagedRows = enrichStagedWithSmartMatch(parsePostalReceiptText(text, orders));
        oneIdx = 0;
        renderPreview();
      });
    },
  });
}

export {
  renderParcelsView,
  openReceiptImportModal,
};
