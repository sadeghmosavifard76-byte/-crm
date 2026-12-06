/**
 * ماژول «ابزارها، پشتیبان‌گیری، مهاجرت داده مرجع، قالب‌های پیام، بایگانی، تیم (PERMG) و اتصال سرور»
 *
 * شامل:
 * - تعویض تمیز بین حالت محلی و سرور داکر اختصاصی امپراطور چرم (Backend Adapter)
 * - ورود ایمن کاربر با نگهداری JWT صرفاً در حافظه RAM
 * - پشتیبان‌گیری JSON، اسنپ‌شات‌های IndexedDB با بازگردانی یک‌کلیکی و بکاپ روزانه روی سرور داکر
 * - ابزار مهاجرت داده از فایل پشتیبان اپ مرجع (پیش‌نمایش + حذف تکراری + حفظ oc/cc + برگشت Rollback)
 * - مدیریت اعضای تیم با ماتریس مجوزهای ریز PERMG و منع ویرایش نقش خود کاربر
 * - ویرایشگر قالب‌های پیام (CRUD)، مدیریت بایگانی و فهرست تأمین‌کنندگان مجاز تطبیق پستی
 */

import { esc, cleanText, uid, ROLE_PRESETS, PERMG, can, sessionStore } from '../core/security.js';
import { faNumber, formatToman, displayJalali } from '../core/jalali.js';
import { ordersMetaRepo, previewLegacyBackupMigration, commitLegacyBackupMigration } from '../core/ordersEngine.js';
import { exportFullBackupJson, parseBackupJson } from '../services/importExport.js';
import { getActiveAdapter } from '../services/backendAdapter.js';
import { openDialog, showToast } from '../ui/feedback.js';

let pendingMigrationPreview = null;
let pendingMigrationFileName = '';

function isSameOperatorUser(u, state) {
  const activeOp = cleanText(state.settings.operatorName || '', 60).toLowerCase();
  const sessEmail = cleanText(sessionStore.getUser()?.email || '', 120).toLowerCase();
  const uName = cleanText(u?.name || '', 60).toLowerCase();
  const uEmail = cleanText(u?.email || '', 120).toLowerCase();
  return Boolean((activeOp && uName && activeOp === uName) || (sessEmail && uEmail && sessEmail === uEmail));
}

function openUserPermsModal(ctx, user) {
  const state = ctx.store.getState();
  if (isSameOperatorUser(user, state)) {
    showToast('برای حفظ امنیت، هیچ کاربری اجازه تغییر نقش یا مجوزهای حساب خودش را ندارد.', 'bad');
    return;
  }

  const preset = ROLE_PRESETS[user.roleKey] || ROLE_PRESETS.operator;
  const currentSections = new Set(Array.isArray(user.sections) ? user.sections : preset.sections || ['o', 'v2', 'w1']);
  const currentPerms = new Set(Array.isArray(user.permissions) ? user.permissions : preset.permissions || []);

  const sectionDefs = [
    ['o', 'بخش سفارش‌ها (o)'],
    ['p', 'کد رهگیری و تطبیق پستی (p)'],
    ['w', 'بسته‌بندی و ارسال (w)'],
    ['priv', 'داده‌های خصوصی، CRM و حسابداری (priv)'],
    ['v2', 'حالت مجوزهای ریز (v2)'],
    ['w1', 'اجازه ویرایش و ثبت تغییر (w1)'],
  ];

  openDialog({
    title: `🔐 تنظیم مجوزهای ریز همکار: ${user.name}`,
    html: `
      <form id="usr-perm-form" class="view-container gap-sm">
        <div class="form-grid-2">
          <div class="field">
            <label for="up-role">نقش پایه</label>
            <select class="select" id="up-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}" ${user.roleKey === k ? 'selected' : ''}>${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="up-email">ایمیل (اختیاری برای اتصال سرور)</label>
            <input class="input ltr" id="up-email" value="${esc(user.email || '')}" placeholder="staff@domain.ir" />
          </div>
        </div>

        <div class="panel">
          <strong class="small">بخش‌های کلیدی (sections)</strong>
          <div class="form-grid-2 mt-2">
            ${sectionDefs
              .map(
                ([code, label]) => `
              <label class="small"><input type="checkbox" data-sec-chk="${esc(code)}" ${currentSections.has(code) ? 'checked' : ''} /> ${esc(label)}</label>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="panel scroll-y-md">
          <strong class="small">جدول مجوزهای ریز (PERMG)</strong>
          <div class="stack mt-2">
            ${PERMG.map(
              (grp) => `
              <div>
                <div class="small fw-bold mb-1">${esc(grp.group)}</div>
                <div class="form-grid-2">
                  ${grp.items
                    .map(
                      (item) => `
                    <label class="small">
                      <input type="checkbox" data-perm-chk="${esc(item.key)}" ${currentPerms.has('*') || currentPerms.has(item.key) ? 'checked' : ''} />
                      ${esc(item.label)} <span class="muted mono">(${esc(item.key)})</span>
                    </label>`
                    )
                    .join('')}
                </div>
              </div>`
            ).join('<hr class="divider" />')}
          </div>
        </div>

        <div class="toolbar justify-end">
          <button type="button" class="btn" id="up-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره مجوزهای همکار</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#up-cancel')?.addEventListener('click', close);
      body.querySelector('#up-role')?.addEventListener('change', (e) => {
        const nextPreset = ROLE_PRESETS[e.target.value];
        if (!nextPreset) return;
        const secSet = new Set(nextPreset.sections || []);
        const permSet = new Set(nextPreset.permissions || []);
        body.querySelectorAll('[data-sec-chk]').forEach((cb) => {
          cb.checked = secSet.has(cb.dataset.secChk);
        });
        body.querySelectorAll('[data-perm-chk]').forEach((cb) => {
          cb.checked = permSet.has('*') || permSet.has(cb.dataset.permChk);
        });
      });

      body.querySelector('#usr-perm-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const roleKey = body.querySelector('#up-role').value;
        const email = cleanText(body.querySelector('#up-email').value, 120).toLowerCase();
        const sections = Array.from(body.querySelectorAll('[data-sec-chk]:checked')).map((cb) => cb.dataset.secChk);
        const permissions = Array.from(body.querySelectorAll('[data-perm-chk]:checked')).map((cb) => cb.dataset.permChk);
        const canViewPrivate = sections.includes('priv') || roleKey === 'admin' || roleKey === 'accountant';

        try {
          await getActiveAdapter().updateMemberRole(user.id, {
            roleKey,
            email,
            sections,
            permissions,
            canViewPrivate,
          });
          close();
          showToast('مجوزهای همکار ذخیره شد.', 'ok');
        } catch (err) {
          showToast(`خطا در ذخیره مجوزها: ${err.message}`, 'bad');
        }
      });
    },
  });
}

async function renderToolsView(root, ctx) {
  const state = ctx.store.getState();
  const role = ctx.store.getRoleState();
  const isAdmin = role.role === 'admin' || can(role, 'admin.roles');
  const snapshots = await ctx.store.listSnapshots();
  const isAuthed = sessionStore.isAuthenticated();
  const sessUser = sessionStore.getUser();
  const userEmail = sessUser?.email || '';
  const archivedOrders = state.orders.filter((o) => o.archived);
  const archivedCustomers = state.customers.filter((c) => c.archived);
  const alerts = state.settings.alerts || { enabled: true, sound: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const eligibleSuppliers = ordersMetaRepo.getMatchEligibleSuppliers();
  const preMigrationSnap = snapshots.find((s) => s.key === 'snap_pre-legacy-migration');

  root.innerHTML = `
    <div class="two-col">
      <!-- Backend Connection & Docker Sync Panel -->
      <section class="panel">
        <div class="panel-header">
          <h3>🐳 اتصال به سرور داکر اختصاصی (وب + اندروید)</h3>
          <span class="pill ${state.settings.backendMode === 'local' ? 'pill-ok' : 'pill-info'}">
            ${esc(state.settings.backendMode === 'local' ? 'حالت محلی' : 'سرور داکر')}
          </span>
        </div>
        <p class="small muted">
          وب‌سایت و اپلیکیشن اندروید امپراطور چرم کاملاً یکسان هستند و با قفل نسخه خوش‌بینانه (rev) و ادغام بدون بازگرداندن بایگانی، روی سرور داکر همگام می‌مانند.
        </p>

        <form id="backend-form" class="view-container gap-sm">
          <div class="field">
            <label for="bk-mode">حالت ذخیره‌سازی و همگام‌سازی</label>
            <select class="select" id="bk-mode">
              <option value="local" ${state.settings.backendMode === 'local' ? 'selected' : ''}>محلی و آفلاین روی همین دستگاه (+ IndexedDB)</option>
              <option value="rest" ${state.settings.backendMode === 'rest' ? 'selected' : ''}>سرور داکر اختصاصی امپراطور چرم (REST API)</option>
            </select>
          </div>

          <div class="field" id="grp-rest-url" ${state.settings.backendMode !== 'rest' ? 'hidden' : ''}>
            <label for="bk-rest-url">آدرس API سرور داکر (روی همان سایت: /api/v1)</label>
            <div class="toolbar">
              <input class="input ltr flex-1" id="bk-rest-url" placeholder="/api/v1 یا https://yourdomain.ir/api/v1" value="${esc(state.settings.domesticBaseUrl || '/api/v1')}" />
              <button type="button" class="btn btn-sm" id="bk-fill-self">همین سرور</button>
            </div>
          </div>

          <div class="toolbar">
            <button type="submit" class="btn btn-primary btn-sm">ذخیره تنظیمات اتصال</button>
            <button type="button" class="btn btn-sm" id="bk-test-btn">تست اتصال</button>
            <button type="button" class="btn btn-sm" id="bk-pull-btn">⬇️ دریافت از سرور</button>
            <button type="button" class="btn btn-sm" id="bk-push-btn">⬆️ ارسال به سرور</button>
          </div>
        </form>

        ${
          state.settings.backendMode !== 'local'
            ? `<hr class="divider" />
               <form id="auth-form" class="view-container gap-sm">
                 <strong class="small">ورود امن به سرور (JWT فقط در رم مرورگر)</strong>
                 ${
                   isAuthed
                     ? `<div class="toolbar">
                          <span class="pill pill-ok">وارد شده: ${esc(userEmail)} (${esc(sessUser?.role || 'staff')})</span>
                          ${sessUser?.role === 'admin' ? '<button type="button" class="btn btn-sm" id="bk-server-backup">🗄️ بکاپ سرور</button>' : ''}
                          <button type="button" class="btn btn-sm btn-danger" id="auth-logout-btn">خروج امن</button>
                        </div>`
                     : `<div class="form-grid-2">
                          <input class="input ltr" id="auth-email" type="email" required placeholder="email@domain.ir" />
                          <input class="input ltr" id="auth-pass" type="password" required placeholder="رمز عبور" />
                        </div>
                        <button type="submit" class="btn btn-gold btn-sm">ورود و دریافت توکن نشست</button>`
                 }
               </form>`
            : ''
        }
      </section>

      <!-- Security, RBAC & Operator Identity -->
      <section class="panel">
        <h3>🛡️ نقش کاربری (RBAC / can) و هویت اپراتور</h3>
        <div class="field">
          <label for="op-name-in">نام اپراتور فعال (برای ثبت در گزارش تماس و ممیزی)</label>
          <input class="input" id="op-name-in" value="${esc(state.settings.operatorName || '')}" />
        </div>
        <div class="field">
          <label for="role-select">پیش‌نمایش و انتخاب نقش دسترسی محلی</label>
          <select class="select" id="role-select" ${isAuthed ? 'disabled' : ''}>
            ${Object.entries(ROLE_PRESETS)
              .map(([k, p]) => `<option value="${esc(k)}" ${state.settings.activeRoleKey === k ? 'selected' : ''}>${esc(p.label)}</option>`)
              .join('')}
          </select>
          ${isAuthed ? '<span class="small muted">در حالت متصل به سرور، نقش کاربری از JWT سرور اعمال می‌شود و قابل تغییر توسط خود کاربر نیست.</span>' : ''}
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="save-identity-btn">ذخیره هویت و نقش</button>

        <hr class="divider" />

        <h3>💾 پشتیبان‌گیری و بازیابی امن</h3>
        <div class="toolbar">
          <button type="button" class="btn btn-sm btn-primary" id="bk-snap-now">📸 ثبت اسنپ‌شات فوری</button>
          <button type="button" class="btn btn-sm" id="bk-dl-json">⬇️ دانلود بکاپ کامل JSON</button>
          <button type="button" class="btn btn-sm" id="bk-up-json">⬆️ بازیابی از فایل JSON</button>
          <button type="button" class="btn btn-sm btn-gold" id="bk-dl-standalone-html">📦 دانلود فایل HTML یکجا</button>
        </div>
        <p class="small muted">اسنپ‌شات‌های IndexedDB این دستگاه (${faNumber(snapshots.length)} نسخه):</p>
        ${
          snapshots.length
            ? `<div class="stack mt-1">
                ${snapshots
                  .slice(0, 5)
                  .map(
                    (sp) => `
                  <div class="toolbar">
                    <span class="small flex-1">${esc(sp.label || sp.key)} · ${esc(new Date(sp.createdAt).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' }))}</span>
                    <button type="button" class="btn btn-sm" data-snap-restore="${esc(sp.key)}">↩ بازگردانی</button>
                  </div>`
                  )
                  .join('')}
              </div>`
            : '<p class="small muted">هنوز اسنپ‌شاتی ثبت نشده است.</p>'
        }
      </section>
    </div>

    <!-- Stage 10: Legacy Reference Backup Migration Tool -->
    <section class="panel">
      <div class="panel-header">
        <h3>🚚 ابزار انتقال داده از فایل پشتیبان اپ مرجع (مرحله ۱۰)</h3>
        <div class="toolbar">
          <input type="file" id="legacy-mig-file" accept=".json,application/json" hidden />
          <button type="button" class="btn btn-sm btn-gold" id="legacy-mig-pick">📂 انتخاب فایل بکاپ JSON مرجع</button>
          ${
            preMigrationSnap
              ? `<button type="button" class="btn btn-sm btn-danger" id="legacy-mig-rollback">↩ برگشت به پیش از انتقال (Rollback)</button>`
              : ''
          }
        </div>
      </div>
      <p class="small muted">
        سفارش‌ها، مرسوله‌ها، یادداشت‌ها، ستاره‌ها و وضعیت‌های کاری فایل پشتیبان اپ مرجع را بدون ایجاد تکراری و با حفظ کامل کدهای یکتای سفارش (<code>oc</code>) و مشتری (<code>cc</code>) منتقل می‌کند. پیش از انتقال، اسنپ‌شات برگشت خودکار گرفته می‌شود.
      </p>
      ${
        pendingMigrationPreview
          ? `<div class="order-card mt-2">
              <div class="order-card-top">
                <strong>پیش‌نمایش فایل: ${esc(pendingMigrationFileName)}</strong>
                <span class="pill pill-info">آماده انتقال</span>
              </div>
              <div class="kpi-grid mt-2">
                <div class="kpi-card"><span class="kpi-label">کل رکورد فایل</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.totalInFile)}</strong></div>
                <div class="kpi-card ok"><span class="kpi-label">سفارش جدید برای انتقال</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.newCount)}</strong></div>
                <div class="kpi-card warn"><span class="kpi-label">تکراری (رد شده)</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.duplicateCount)}</strong></div>
                <div class="kpi-card info"><span class="kpi-label">کد oc حفظ‌شده</span><strong class="kpi-value">${faNumber(pendingMigrationPreview.preservedCodesCount)}</strong></div>
              </div>
              <div class="toolbar mt-2">
                <button type="button" class="btn btn-primary btn-sm" id="legacy-mig-commit" ${pendingMigrationPreview.newCount === 0 ? 'disabled' : ''}>✔ تأیید و اجرای انتقال امن</button>
                <button type="button" class="btn btn-sm" id="legacy-mig-cancel">انصراف</button>
              </div>
            </div>`
          : ''
      }
    </section>

    <!-- Message Templates CRUD + Alerts/QuickDial Settings -->
    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>📝 قالب‌های پیام آماده (${faNumber(state.templates.length)})</h3>
          <button type="button" class="btn btn-primary btn-sm" id="tpl-add-btn">＋ قالب جدید</button>
        </div>
        <div class="stack">
          ${state.templates
            .map(
              (t) => `
            <div class="order-card">
              <div class="order-card-top">
                <strong>${esc(t.title)}</strong>
                <div class="toolbar">
                  <button type="button" class="btn btn-sm" data-tpl-edit="${esc(t.id)}">ویرایش</button>
                  <button type="button" class="btn btn-sm btn-danger" data-tpl-del="${esc(t.id)}">حذف</button>
                </div>
              </div>
              <p class="small muted">${esc(t.body)}</p>
            </div>`
            )
            .join('')}
        </div>
      </section>

      <section class="panel">
        <h3>🔔 تنظیمات هشدارهای فوری و دکمه دسترسی سریع</h3>
        <div class="stack">
          <label class="small"><input type="checkbox" id="al-enabled" ${alerts.enabled ? 'checked' : ''} /> نمایش نوار هشدار فوری (سفارش‌های ارسال‌نشده، تماس از دست رفته و تولدها)</label>
          <label class="small"><input type="checkbox" id="al-sound" ${alerts.sound ? 'checked' : ''} /> پخش صدای ملایم اعلان هنگام ثبت سفارش یا پیام جدید</label>
          <label class="small"><input type="checkbox" id="al-unshipped" ${alerts.showUnshipped ? 'checked' : ''} /> هشدار سفارش‌های منتظر ارسال</label>
          <label class="small"><input type="checkbox" id="al-missed" ${alerts.showMissed ? 'checked' : ''} /> هشدار تماس‌های از دست رفته (PBX)</label>
          <label class="small"><input type="checkbox" id="al-bday" ${alerts.showBirthdays ? 'checked' : ''} /> هشدار تولدهای نزدیک مشتریان</label>
          <hr class="divider" />
          <label class="small"><input type="checkbox" id="dial-enabled" ${dial.enabled !== false ? 'checked' : ''} /> نمایش دکمه شناور دسترسی سریع (＋)</label>
          <div class="field">
            <label for="dial-side">محل قرارگیری دکمه شناور</label>
            <select class="select" id="dial-side">
              <option value="left" ${dial.side !== 'right' ? 'selected' : ''}>پایین سمت چپ</option>
              <option value="right" ${dial.side === 'right' ? 'selected' : ''}>پایین سمت راست</option>
            </select>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="save-ux-btn">ذخیره تنظیمات هشدار و دکمه سریع</button>
        </div>
      </section>
    </div>

    <!-- Team Members & Granular Permissions (PERMG) + Archive Viewer -->
    <div class="two-col">
      <section class="panel">
        <div class="panel-header">
          <h3>👥 مدیریت اعضای تیم و مجوزهای ریز (PERMG)</h3>
          ${isAdmin ? '<button type="button" class="btn btn-primary btn-sm" id="usr-add-btn">＋ افزودن همکار</button>' : '<span class="pill">فقط مدیر</span>'}
        </div>
        <div class="stack">
          ${(state.users || [])
            .map((u) => {
              const isSelf = isSameOperatorUser(u, state);
              const permCount = Array.isArray(u.permissions)
                ? u.permissions.length
                : (ROLE_PRESETS[u.roleKey]?.permissions || []).length;
              const isActive = u.active !== false;
              return `
            <div class="order-card">
              <div class="order-card-top">
                <div>
                  <strong>${esc(u.name)} ${isSelf ? '<span class="pill pill-info">شما (قفل ویرایش نقش)</span>' : ''} ${!isActive ? '<span class="pill pill-bad">غیرفعال</span>' : ''}</strong>
                  <div class="small muted">نقش: ${esc(ROLE_PRESETS[u.roleKey]?.label || u.roleKey)} · ${faNumber(permCount)} مجوز · ${u.canViewPrivate ? 'محرمانه باز' : 'محدود عملیاتی'}</div>
                </div>
                ${
                  isAdmin
                    ? `<div class="toolbar">
                        <button type="button" class="btn btn-sm" data-usr-perms="${esc(u.id)}" ${isSelf ? 'disabled title="تغییر نقش خود مجاز نیست"' : ''}>🔐 مجوزها</button>
                        <button type="button" class="btn btn-sm" data-usr-priv="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>${u.canViewPrivate ? '🔒 بستن محرمانه' : '🔓 محرمانه'}</button>
                        <button type="button" class="btn btn-sm" data-usr-active="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>${isActive ? '⏸ غیرفعال' : '▶ فعال‌سازی'}</button>
                        <button type="button" class="btn btn-sm btn-danger" data-usr-del="${esc(u.id)}" ${isSelf ? 'disabled' : ''}>حذف</button>
                      </div>`
                    : ''
                }
              </div>
            </div>`;
            })
            .join('')}
        </div>
      </section>

      <section class="panel">
        <h3>🗄️ مدیریت بایگانی (بازگردانی بدون حذف دائمی)</h3>
        <div class="stack">
          <div class="small fw-bold">سفارش‌های بایگانی‌شده (${faNumber(archivedOrders.length)})</div>
          ${
            archivedOrders.length
              ? archivedOrders
                  .map(
                    (o) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>#${faNumber(ordersMetaRepo.getOrderCode(o) || o.code)} · ${esc(o.customerName)}</strong>
                      <div class="small muted">${esc(o.product)} · ${displayJalali(o.date)} · ${formatToman(o.amount)}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-rest-ord="${esc(o.id)}">↩ بازگردانی</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">سفارشی در بایگانی نیست.</p>'
          }

          <hr class="divider" />
          <div class="small fw-bold">مشتریان بایگانی‌شده (${faNumber(archivedCustomers.length)})</div>
          ${
            archivedCustomers.length
              ? archivedCustomers
                  .map(
                    (c) => `
                <div class="order-card">
                  <div class="order-card-top">
                    <div>
                      <strong>${esc(c.name)}</strong>
                      <div class="small muted mono">${esc(c.phone)} · ${esc(c.city || '—')}</div>
                    </div>
                    <button type="button" class="btn btn-sm btn-primary" data-rest-cus="${esc(c.id)}">↩ بازگردانی</button>
                  </div>
                </div>`
                  )
                  .join('')
              : '<p class="muted small">مشتری در بایگانی نیست.</p>'
          }
        </div>
      </section>
    </div>

    <div class="two-col">
      <!-- Editable Lists -->
      <section class="panel">
        <h3>📋 مدیریت فهرست‌های پایه و تطبیق پستی</h3>
        <div class="field">
          <label for="list-sellers">فروشندگان (با ویرگول جدا کنید)</label>
          <input class="input" id="list-sellers" value="${esc(state.lists.sellers.join('، '))}" />
        </div>
        <div class="field">
          <label for="list-suppliers">تأمین‌کنندگان (با ویرگول جدا کنید)</label>
          <input class="input" id="list-suppliers" value="${esc(state.lists.suppliers.join('، '))}" />
        </div>
        <div class="field">
          <label for="list-match-sups">تأمین‌کنندگان مجاز برای تطبیق خودکار رسید پستی (مرحله ۵)</label>
          <input class="input" id="list-match-sups" value="${esc(eligibleSuppliers.join('، '))}" />
        </div>
        <div class="field">
          <label for="list-colors">رنگ‌های چرم (با ویرگول جدا کنید)</label>
          <input class="input" id="list-colors" value="${esc(state.lists.colors.join('، '))}" />
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="save-lists-btn">ذخیره فهرست‌ها</button>
      </section>

      <!-- Security Audit Log -->
      <section class="panel">
        <h3>📜 گزارش ممیزی فعالیت‌ها (Audit Log)</h3>
        <div class="table-wrap scroll-y-md">
          <table class="data-table">
            <thead><tr><th>زمان</th><th>کاربر</th><th>عملیات</th></tr></thead>
            <tbody>
              ${state.auditLog
                .slice(0, 30)
                .map((entry) => {
                  const dt = new Date(entry.at).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
                  return `<tr>
                    <td class="small muted">${esc(dt)}</td>
                    <td class="small"><strong>${esc(entry.actor)}</strong></td>
                    <td class="small">${esc(entry.action)}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  // Mode toggle visibility
  const modeSel = root.querySelector('#bk-mode');
  modeSel?.addEventListener('change', () => {
    const val = modeSel.value;
    root.querySelector('#grp-rest-url').hidden = val !== 'rest';
  });

  root.querySelector('#bk-fill-self')?.addEventListener('click', () => {
    const inp = root.querySelector('#bk-rest-url');
    if (inp) inp.value = '/api/v1';
  });

  // Save backend config
  root.querySelector('#backend-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    ctx.store.update((s) => {
      s.settings.backendMode = modeSel.value === 'rest' ? 'rest' : 'local';
      s.settings.domesticBaseUrl = cleanText(root.querySelector('#bk-rest-url').value, 200) || '/api/v1';
    }, `تغییر حالت اتصال سرور به ${modeSel.value}`);
    showToast('تنظیمات اتصال سرور ذخیره شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
  });

  // Backend test / pull / push / server backup
  root.querySelector('#bk-test-btn')?.addEventListener('click', async () => {
    const res = await getActiveAdapter().healthCheck();
    showToast(res.message, res.ok ? 'ok' : 'warn');
    ctx.actions.refreshConnectionBadge();
  });
  root.querySelector('#bk-pull-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().pull();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در دریافت: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-push-btn')?.addEventListener('click', async () => {
    try {
      const res = await getActiveAdapter().push();
      showToast(res.message, 'ok');
    } catch (err) {
      showToast(`خطا در ارسال: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#bk-server-backup')?.addEventListener('click', async () => {
    try {
      const adapter = getActiveAdapter();
      if (!adapter.createServerBackup) {
        showToast('بکاپ سرور فقط در حالت متصل به سرور داکر در دسترس است.', 'warn');
        return;
      }
      const res = await adapter.createServerBackup();
      showToast(res.message || 'بکاپ روزانه روی سرور داکر ثبت شد.', 'ok');
    } catch (err) {
      showToast(`خطای بکاپ سرور: ${err.message}`, 'bad');
    }
  });

  // Auth login / logout
  root.querySelector('#auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = root.querySelector('#auth-email')?.value.trim();
    const pass = root.querySelector('#auth-pass')?.value;
    if (!email || !pass) return;
    try {
      await getActiveAdapter().login(email, pass);
      showToast('ورود امن انجام شد (توکن فقط در رم مرورگر ذخیره است).', 'ok');
      ctx.actions.refreshConnectionBadge();
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(`ورود ناموفق: ${err.message}`, 'bad');
    }
  });
  root.querySelector('#auth-logout-btn')?.addEventListener('click', () => {
    sessionStore.clear();
    showToast('نشست کاربری از حافظه پاک شد.', 'ok');
    ctx.actions.refreshConnectionBadge();
    renderToolsView(root, ctx);
  });

  // Identity & Role
  root.querySelector('#save-identity-btn')?.addEventListener('click', () => {
    const opName = cleanText(root.querySelector('#op-name-in').value, 60) || 'کاربر';
    const roleKey = root.querySelector('#role-select').value;
    ctx.store.update((s) => {
      s.settings.operatorName = opName;
      if (!isAuthed) {
        s.settings.activeRoleKey = roleKey;
      }
    }, `به‌روزرسانی هویت (${opName})`);
    showToast('هویت اپراتور ذخیره شد.', 'ok');
  });

  // Stage 10 Legacy Reference Backup Migration
  const migInput = root.querySelector('#legacy-mig-file');
  root.querySelector('#legacy-mig-pick')?.addEventListener('click', () => migInput?.click());
  migInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    migInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      pendingMigrationPreview = previewLegacyBackupMigration(text, ctx.store.getState());
      pendingMigrationFileName = file.name;
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در خواندن فایل بکاپ مرجع.', 'bad');
    }
  });

  root.querySelector('#legacy-mig-cancel')?.addEventListener('click', () => {
    pendingMigrationPreview = null;
    pendingMigrationFileName = '';
    renderToolsView(root, ctx);
  });

  root.querySelector('#legacy-mig-commit')?.addEventListener('click', async () => {
    if (!pendingMigrationPreview) return;
    try {
      const res = await commitLegacyBackupMigration(pendingMigrationPreview, ctx);
      pendingMigrationPreview = null;
      pendingMigrationFileName = '';
      showToast(
        `انتقال امن انجام شد: ${faNumber(res.importedOrders)} سفارش وارد و ${faNumber(res.skippedDuplicates)} مورد تکراری رد شد.`,
        'ok'
      );
      renderToolsView(root, ctx);
    } catch (err) {
      showToast(err.message || 'خطا در اجرای انتقال داده.', 'bad');
    }
  });

  root.querySelector('#legacy-mig-rollback')?.addEventListener('click', async () => {
    const ok = await ctx.store.restoreSnapshot('snap_pre-legacy-migration');
    showToast(ok ? 'داده‌ها دقیقاً به وضعیت پیش از انتقال بازگشت داده شدند.' : 'اسنپ‌شات برگشت یافت نشد.', ok ? 'ok' : 'warn');
  });

  // Snapshot Restore Buttons
  root.querySelectorAll('[data-snap-restore]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await ctx.store.restoreSnapshot(btn.dataset.snapRestore);
      showToast(ok ? 'اسنپ‌شات با موفقیت بازیابی شد.' : 'بازیابی اسنپ‌شات ناموفق بود.', ok ? 'ok' : 'bad');
    });
  });

  // Alerts & Quick Dial settings
  root.querySelector('#save-ux-btn')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.settings.alerts = {
        enabled: root.querySelector('#al-enabled').checked,
        sound: root.querySelector('#al-sound').checked,
        showUnshipped: root.querySelector('#al-unshipped').checked,
        showMissed: root.querySelector('#al-missed').checked,
        showBirthdays: root.querySelector('#al-bday').checked,
      };
      s.settings.dial = {
        enabled: root.querySelector('#dial-enabled').checked,
        side: root.querySelector('#dial-side').value === 'right' ? 'right' : 'left',
      };
    }, 'به‌روزرسانی تنظیمات هشدار و دکمه دسترسی سریع');
    ctx.actions.applyShellPreferences?.();
    showToast('تنظیمات هشدارها و دکمه دسترسی سریع ذخیره شد.', 'ok');
  });

  // Templates CRUD
  const openTemplateEditor = (existing = null) => {
    openDialog({
      title: existing ? 'ویرایش قالب پیام' : 'افزودن قالب پیام جدید',
      html: `
        <form id="tpl-form" class="view-container gap-sm">
          <div class="field"><label for="tf-title">عنوان قالب *</label><input class="input" id="tf-title" required value="${esc(existing?.title || '')}" /></div>
          <div class="field">
            <label for="tf-body">متن پیام (متغیرها: {name} {code} {product} {barcode} {amount} {city}) *</label>
            <textarea class="textarea" id="tf-body" rows="5" required>${esc(existing?.body || '')}</textarea>
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="tf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">ذخیره قالب</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#tf-cancel')?.addEventListener('click', close);
        body.querySelector('#tpl-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#tf-title').value, 80);
          const tplBody = cleanText(body.querySelector('#tf-body').value, 800);
          if (!title || !tplBody) return;
          ctx.store.update((s) => {
            if (existing) {
              const t = s.templates.find((x) => x.id === existing.id);
              if (t) {
                t.title = title;
                t.body = tplBody;
              }
            } else {
              s.templates.push({ id: uid('tpl'), title, body: tplBody });
            }
          }, existing ? `ویرایش قالب پیام: ${title}` : `افزودن قالب پیام: ${title}`);
          close();
          showToast('قالب پیام ذخیره شد.', 'ok');
        });
      },
    });
  };

  root.querySelector('#tpl-add-btn')?.addEventListener('click', () => openTemplateEditor(null));
  root.querySelectorAll('[data-tpl-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = state.templates.find((t) => t.id === btn.dataset.tplEdit);
      if (tpl) openTemplateEditor(tpl);
    });
  });
  root.querySelectorAll('[data-tpl-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.tplDel;
      ctx.store.update((s) => {
        s.templates = s.templates.filter((t) => t.id !== id);
      }, 'حذف یک قالب پیام');
      showToast('قالب پیام حذف شد.', 'ok');
    });
  });

  // Team Users Manager (Admin-only, Self-edit forbidden)
  root.querySelector('#usr-add-btn')?.addEventListener('click', () => {
    if (!isAdmin) return;
    openDialog({
      title: 'افزودن عضو جدید به تیم',
      html: `
        <form id="usr-form" class="view-container gap-sm">
          <div class="field"><label for="uf-name">نام همکار *</label><input class="input" id="uf-name" required /></div>
          <div class="field">
            <label for="uf-role">نقش دسترسی</label>
            <select class="select" id="uf-role">
              ${Object.entries(ROLE_PRESETS)
                .map(([k, p]) => `<option value="${esc(k)}">${esc(p.label)}</option>`)
                .join('')}
            </select>
          </div>
          <label class="small"><input type="checkbox" id="uf-priv" /> مجاز به مشاهده حسابداری و آمار محرمانه</label>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="uf-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">افزودن همکار</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#uf-cancel')?.addEventListener('click', close);
        body.querySelector('#usr-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = cleanText(body.querySelector('#uf-name').value, 60);
          if (!name) return;
          const roleKey = body.querySelector('#uf-role').value;
          const canViewPrivate = body.querySelector('#uf-priv').checked;
          try {
            await getActiveAdapter().createMember({ name, roleKey, canViewPrivate });
            close();
            showToast('عضو جدید به تیم اضافه شد.', 'ok');
          } catch (err) {
            showToast(`خطا در افزودن همکار: ${err.message}`, 'bad');
          }
        });
      },
    });
  });

  root.querySelectorAll('[data-usr-perms]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!isAdmin) return;
      const u = (state.users || []).find((x) => x.id === btn.dataset.usrPerms);
      if (u) openUserPermsModal(ctx, u);
    });
  });

  root.querySelectorAll('[data-usr-priv]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrPriv;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('ویرایش دسترسی خود کاربر مجاز نیست.', 'bad');
        return;
      }
      try {
        await getActiveAdapter().updateMemberRole(id, { canViewPrivate: !target.canViewPrivate });
        showToast('سطح دسترسی محرمانه به‌روزرسانی شد.', 'ok');
      } catch (err) {
        showToast(`خطا در تغییر دسترسی: ${err.message}`, 'bad');
      }
    });
  });

  root.querySelectorAll('[data-usr-active]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrActive;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('غیرفعال کردن حساب کاربری خودتان مجاز نیست.', 'bad');
        return;
      }
      const nextActive = target.active === false;
      try {
        await getActiveAdapter().toggleMemberActive(id, nextActive);
        showToast(nextActive ? 'همکار فعال شد.' : 'همکار غیرفعال شد.', 'ok');
      } catch (err) {
        showToast(`خطا در تغییر وضعیت همکار: ${err.message}`, 'bad');
      }
    });
  });

  root.querySelectorAll('[data-usr-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!isAdmin) return;
      const id = btn.dataset.usrDel;
      const target = (state.users || []).find((x) => x.id === id);
      if (!target || isSameOperatorUser(target, state)) {
        showToast('حذف حساب کاربری خودتان مجاز نیست.', 'bad');
        return;
      }
      try {
        await getActiveAdapter().deleteMember(id);
        showToast('کاربر از فهرست تیم حذف شد.', 'ok');
      } catch (err) {
        showToast(`خطا در حذف همکار: ${err.message}`, 'bad');
      }
    });
  });

  // Restore Archived Orders & Customers
  root.querySelectorAll('[data-rest-ord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restOrd;
      ordersMetaRepo.setArchived(id, false, state.settings.operatorName);
      ctx.store.update((s) => {
        const o = s.orders.find((x) => x.id === id);
        if (o) o.archived = false;
      }, 'بازگردانی سفارش از بایگانی');
      showToast('سفارش از بایگانی بازگردانی شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-rest-cus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.restCus;
      ctx.store.update((s) => {
        const c = s.customers.find((x) => x.id === id);
        if (c) c.archived = false;
      }, 'بازگردانی مشتری از بایگانی');
      showToast('مشتری از بایگانی بازگردانی شد.', 'ok');
    });
  });

  // Backups
  root.querySelector('#bk-snap-now')?.addEventListener('click', async () => {
    const ok = await ctx.store.saveSnapshot();
    showToast(ok ? 'اسنپ‌شات روزانه در IndexedDB ذخیره شد.' : 'IndexedDB در دسترس نیست.', ok ? 'ok' : 'warn');
    renderToolsView(root, ctx);
  });
  root.querySelector('#bk-dl-json')?.addEventListener('click', () => {
    exportFullBackupJson(ctx.store.getState());
    showToast('فایل پشتیبان JSON دانلود شد.', 'ok');
  });
  root.querySelector('#bk-dl-standalone-html')?.addEventListener('click', async () => {
    try {
      const res = await fetch('./emperor-leather-web.html', { cache: 'no-store' });
      if (!res.ok) throw new Error('فایل روی سرور در دسترس نیست');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'emperor-leather-web.html';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('فایل یکجای emperor-leather-web.html دانلود شد.', 'ok');
    } catch {
      showToast('برای دانلود مستقیم از لینک /emperor-leather-web.html استفاده کنید.', 'warn');
    }
  });
  root.querySelector('#bk-up-json')?.addEventListener('click', () => {
    const fileInput = document.getElementById('global-file-json');
    if (!fileInput) return;
    fileInput.addEventListener(
      'change',
      async (ev) => {
        const file = ev.target.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = parseBackupJson(text);
          await ctx.store.saveSnapshot('pre-restore');
          ctx.store.replaceAll(parsed, `بازیابی بکاپ از فایل ${file.name}`);
          showToast('پشتیبان با موفقیت بازیابی شد.', 'ok');
        } catch (err) {
          showToast(err.message, 'bad');
        }
      },
      { once: true }
    );
    fileInput.click();
  });

  // Lists
  root.querySelector('#save-lists-btn')?.addEventListener('click', () => {
    const splitList = (val) =>
      String(val || '')
        .split(/[،,]+/)
        .map((x) => cleanText(x, 40))
        .filter(Boolean);
    const matchSups = splitList(root.querySelector('#list-match-sups').value);
    if (matchSups.length) {
      ordersMetaRepo.setMatchEligibleSuppliers(matchSups);
    }
    ctx.store.update((s) => {
      const sellers = splitList(root.querySelector('#list-sellers').value);
      const suppliers = splitList(root.querySelector('#list-suppliers').value);
      const colors = splitList(root.querySelector('#list-colors').value);
      if (sellers.length) s.lists.sellers = sellers;
      if (suppliers.length) s.lists.suppliers = suppliers;
      if (colors.length) s.lists.colors = colors;
    }, 'به‌روزرسانی فهرست‌های پایه و تأمین‌کنندگان مجاز تطبیق پستی');
    showToast('فهرست‌ها ذخیره شدند.', 'ok');
  });
}

export {
  renderToolsView,
};
