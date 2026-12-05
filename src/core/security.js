/**
 * ماژول امنیت مرکزی (Security Core)
 *
 * شامل:
 * - خنثی‌سازی XSS (HTML Escaping)
 * - اعتبارسنجی پروتکل لینک‌ها (جلوگیری از javascript: و data: مخرب)
 * - محافظت در برابر CSV Formula Injection هنگام خروجی اکسل
 * - تجزیه امن JSON (جلوگیری از Prototype Pollution)
 * - هش استاندارد SHA-256 از طریق Web Crypto API
 * - کنترل دسترسی مبتنی بر نقش (RBAC)
 */

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
  '/': '&#x2F;',
});

/**
 * ایمن‌سازی متن پیش از درج در قالب HTML
 * @param {unknown} value
 * @returns {string}
 */
function esc(value) {
  return String(value ?? '').replace(/[&<>"'`/]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * اعتبارسنجی آدرس اینترنتی برای جلوگیری از تزریق اسکریپت در href/src
 * @param {string} url
 * @returns {string}
 */
function safeUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '#';
  if (/^(https?:|tel:|sms:|mailto:)/i.test(raw)) {
    // نویسه‌هایی که می‌توانند از داخل href="..." بیرون بزنند کدگذاری می‌شوند
    return raw.replace(/["'<>`\u0000-\u001f]/g, (ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`);
  }
  return '#';
}

/**
 * محافظت سلول‌های CSV/Excel در برابر Formula Injection (=, +, -, @)
 * @param {unknown} value
 * @returns {string}
 */
function sanitizeCsvCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * تجزیه امن JSON با حذف کلیدهای خطرناک Prototype Pollution
 * @template T
 * @param {string} raw
 * @param {T} fallback
 * @returns {T}
 */
function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw, (key, val) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return val;
    });
  } catch {
    return fallback;
  }
}

/**
 * پاک‌سازی و کوتاه‌سازی ورودی متنی کاربر
 * @param {unknown} value
 * @param {number} maxLen
 * @returns {string}
 */
function cleanText(value, maxLen = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * محاسبه هش SHA-256 استاندارد برای بررسی تغییرات داده
 * @param {string} text
 * @returns {Promise<string>}
 */
async function sha256Hex(text) {
  if (globalThis.crypto?.subtle) {
    const data = new TextEncoder().encode(String(text));
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback FNV-1a only for non-secure HTTP localhost previews without WebCrypto
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * تولید شناسه یکتای ایمن
 * @param {string} prefix
 * @returns {string}
 */
function uid(prefix = 'id') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * جدول کامل مجوزهای ریز (PERMG) مطابق سامانه مرجع امپراطور چرم
 */
const PERMG = Object.freeze([
  {
    group: 'سفارش‌ها — مشاهده و فیلتر',
    section: 'o',
    items: [
      { key: 'o.filter', label: 'فیلترهای پیشرفته و جستجو' },
      { key: 'o.payf', label: 'فیلتر روش پرداخت و بیعانه' },
      { key: 'o.urgent', label: 'مشاهده هشدارهای فوری' },
      { key: 'o.unship', label: 'مشاهده صف ارسال‌نشده‌ها' },
    ],
  },
  {
    group: 'سفارش‌ها — خروجی و ارتباط',
    section: 'o',
    items: [
      { key: 'o.export', label: 'خروجی اکسل (CSV)' },
      { key: 'o.copy', label: 'کپی جدول برای اکسل' },
      { key: 'o.print', label: 'چاپ و PDF سفارش‌ها' },
      { key: 'o.sms', label: 'ارسال پیامک / واتساپ / پیام‌رسان' },
    ],
  },
  {
    group: 'سفارش‌ها — ثبت و ویرایش',
    section: 'o',
    items: [
      { key: 'o.import', label: 'ورود سفارش از اکسل / فایل' },
      { key: 'o.manual', label: 'ثبت دستی سفارش' },
      { key: 'o.edit', label: 'ویرایش سفارش و وضعیت کاری' },
      { key: 'o.flag', label: 'ستاره‌دار / نشان‌گذاری سفارش' },
      { key: 'o.note', label: 'ثبت یادداشت و پیگیری دستی' },
      { key: 'o.pay', label: 'ویرایش پرداخت، بیعانه و تعویض' },
      { key: 'o.img', label: 'مدیریت عکس‌های سفارش' },
      { key: 'o.lists', label: 'ویرایش فهرست فروشنده/تأمین‌کننده/رنگ' },
      { key: 'o.review', label: 'تأیید و رد سفارش‌های لینکی' },
    ],
  },
  {
    group: 'سفارش‌ها — بایگانی و حذف نرم',
    section: 'o',
    items: [
      { key: 'o.importdel', label: 'حذف ردیف در پیش‌نمایش ورود اکسل' },
      { key: 'o.listdel', label: 'بایگانی و بازگردانی سفارش' },
    ],
  },
  {
    group: 'کد رهگیری و رسید پستی',
    section: 'p',
    items: [
      { key: 'p.smart', label: 'تطبیق هوشمند بارکدها' },
      { key: 'p.clear', label: 'پاک کردن/جایگزینی بارکد سفارش' },
      { key: 'p.pdfed', label: 'تحلیل PDF رسید پستی' },
      { key: 'p.barcode', label: 'ثبت دستی بارکد ۲۴ رقمی' },
      { key: 'p.pickpdf', label: 'انتخاب فایل PDF رسید' },
      { key: 'p.pickx', label: 'انتخاب فایل اکسل/متن رسید' },
      { key: 'p.confirm', label: 'تأیید نهایی رسیدهای استخراج‌شده' },
      { key: 'p.bulk', label: 'اطلاع‌رسانی نوبتی بارکدها' },
      { key: 'p.addapp', label: 'افزودن مرسوله به اپ' },
      { key: 'p.paste', label: 'چسباندن متن خام رسید' },
    ],
  },
  {
    group: 'بسته‌بندی',
    section: 'w',
    items: [
      { key: 'w.pack', label: 'تیک بسته‌بندی و تغییر وضعیت آماده‌سازی' },
    ],
  },
  {
    group: 'حسابداری و داده خصوصی',
    section: 'priv',
    items: [
      { key: 'priv.view', label: 'دسترسی به داده‌های خصوصی (CRM و حسابداری)' },
      { key: 'acc.exp', label: 'مشاهده هزینه‌ها' },
      { key: 'acc.csv', label: 'خروجی اکسل حسابداری' },
      { key: 'acc.add', label: 'ثبت هزینه متفرقه' },
      { key: 'acc.miss', label: 'تکمیل قیمت خریدهای ناقص' },
      { key: 'acc.set', label: 'تنظیمات حسابداری' },
      { key: 'acc.edit', label: 'ذخیره اعداد مالی سفارش' },
      { key: 'acc.del', label: 'حذف نرم هزینه حسابداری' },
      { key: 'acc.close', label: 'بستن ماه حسابداری' },
      { key: 'acc.unlock', label: 'باز کردن ماه بسته‌شده (فقط سرپرست)' },
      { key: 'acc.audit', label: 'مشاهده لاگ ممیزی حسابداری' },
    ],
  },
  {
    group: 'CRM و تحلیل تماس‌ها',
    section: 'priv',
    items: [
      { key: 'crm.view', label: 'مشاهده میز کار CRM و تماس‌ها' },
      { key: 'crm.stats', label: 'مشاهده تحلیل ساعتی، روزانه و اثر تماس بر فروش' },
      { key: 'crm.create', label: 'ثبت گزارش تماس و تماس مجدد' },
      { key: 'crm.import', label: 'ورود فایل اکسل CRM و گزارش PBX' },
      { key: 'crm.export_csv', label: 'خروجی اکسل CRM' },
      { key: 'crm.download_template', label: 'دانلود فایل نمونه CRM' },
      { key: 'crm.operator_edit', label: 'تغییر نام اپراتور تماس‌ها (فقط مدیر)' },
    ],
  },
]);

const ALL_SECTION_PERMS = Object.freeze({
  o: PERMG.filter((g) => g.section === 'o').flatMap((g) => g.items.map((i) => i.key)),
  p: PERMG.filter((g) => g.section === 'p').flatMap((g) => g.items.map((i) => i.key)),
  w: PERMG.filter((g) => g.section === 'w').flatMap((g) => g.items.map((i) => i.key)),
  priv: PERMG.filter((g) => g.section === 'priv').flatMap((g) => g.items.map((i) => i.key)),
});

/**
 * جدول نقش‌ها و مجوزهای استاندارد (RBAC)
 * نکته امنیتی: در اتصال به سرور داکر، دسترسی به داده‌های خصوصی/حسابداری
 * در سمت سرور (server/server.mjs) نیز بر اساس توکن JWT بررسی و اعمال می‌شود.
 */
const ROLE_PRESETS = Object.freeze({
  admin: {
    label: '⭐ سرپرست / مدیر کل',
    sections: ['o', 'p', 'w', 'priv', 'v2', 'w1'],
    permissions: ['*'],
  },
  accountant: {
    label: '🧾 حسابدار',
    sections: ['o', 'priv', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view',
      'o.filter', 'o.payf', 'o.export', 'o.copy', 'o.print',
      'customers.view',
      'analytics.view',
      'priv.view',
      'crm.view', 'crm.stats',
      'accounting.view', 'accounting.edit',
      'acc.exp', 'acc.csv', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit', 'acc.del',
      'acc.ledger', 'acc.close', 'acc.settle', 'acc.supplier', 'acc.cheque', 'acc.backup',
      // عمداً بدون acc.unlock و acc.audit طبق سیاست دسترسی
      'tools.export',
    ],
  },
  operator: {
    label: 'اپراتور فروش و CRM',
    sections: ['o', 'p', 'w', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view', 'orders.create', 'orders.edit', 'orders.message',
      'o.filter', 'o.payf', 'o.urgent', 'o.unship', 'o.export', 'o.copy', 'o.print', 'o.sms',
      'o.import', 'o.manual', 'o.edit', 'o.flag', 'o.note', 'o.pay', 'o.img', 'o.review', 'o.importdel',
      'parcels.view', 'parcels.import',
      'p.smart', 'p.pdfed', 'p.barcode', 'p.pickpdf', 'p.pickx', 'p.confirm', 'p.bulk', 'p.addapp', 'p.paste',
      'packing.view', 'packing.update', 'w.pack',
      'customers.view', 'customers.edit',
      'crm.view', 'crm.stats', 'crm.create', 'crm.import', 'crm.export_csv', 'crm.download_template',
      'analytics.view',
      'chat.use',
    ],
  },
  packer: {
    label: 'مسئول بسته‌بندی و ارسال',
    sections: ['o', 'p', 'w', 'v2', 'w1'],
    permissions: [
      'today.view',
      'orders.view', 'o.filter', 'o.unship', 'o.print',
      'packing.view', 'packing.update', 'w.pack',
      'parcels.view', 'parcels.import',
      'p.smart', 'p.pdfed', 'p.barcode', 'p.pickpdf', 'p.pickx', 'p.confirm', 'p.addapp', 'p.paste',
      'chat.use',
    ],
  },
  viewer: {
    label: 'مشاهده‌گر (فقط خواندن)',
    sections: ['o', 'p', 'v2'],
    permissions: [
      'today.view', 'orders.view', 'o.filter', 'o.unship', 'parcels.view', 'analytics.view',
    ],
  },
});

/**
 * تابع مرکزی کنترل دسترسی (can)
 * - admin همه‌چیز دارد
 * - کاربر بدون v2 (legacy) همه‌ی کارهای بخش‌های موجود در sections[] خود را دارد (به‌جز acc.unlock/acc.audit)
 * - کاربر با v2 فقط مجوزهای صریح موجود در permissions یا sections خود را دارد
 * - اگر w1 نباشد، مجوزهای نوشتنی مسدود می‌شوند
 */
const WRITE_PERMS = new Set([
  'orders.create', 'orders.edit', 'packing.update', 'parcels.import', 'customers.edit', 'crm.create',
  'crm.import', 'crm.operator_edit',
  'o.import', 'o.manual', 'o.edit', 'o.flag', 'o.note', 'o.pay', 'o.img', 'o.lists', 'o.review',
  'o.importdel', 'o.listdel', 'p.smart', 'p.clear', 'p.barcode', 'p.confirm', 'p.addapp', 'w.pack',
  'accounting.edit', 'acc.add', 'acc.miss', 'acc.set', 'acc.edit', 'acc.del', 'acc.close', 'acc.unlock',
]);

function can(roleState, permission) {
  if (!roleState || !permission) return false;
  if (roleState.isAdmin || roleState.role === 'admin' || roleState.permissions?.includes('*')) {
    return true;
  }
  const sections = Array.isArray(roleState.sections) ? roleState.sections : [];
  const perms = Array.isArray(roleState.permissions) ? roleState.permissions : [];
  const hasV2 = sections.includes('v2');

  // کاربر بدون v2: همه کارهای بخش‌هایش را دارد (به شرط داشتن w1 برای عملیات نوشتن)
  if (!hasV2 && sections.length > 0) {
    if (permission === 'acc.unlock' || permission === 'acc.audit') return false;
    if (WRITE_PERMS.has(permission) && !sections.includes('w1')) return false;
    if (sections.includes(permission)) return true;
    const prefix = permission.split('.')[0];
    if (prefix === 'orders' && sections.includes('o')) return true;
    if (prefix === 'parcels' && sections.includes('p')) return true;
    if (prefix === 'packing' && sections.includes('w')) return true;
    if ((prefix === 'accounting' || prefix === 'acc') && sections.includes('priv')) return true;
    for (const sec of ['o', 'p', 'w', 'priv']) {
      if (sections.includes(sec) && ALL_SECTION_PERMS[sec]?.includes(permission)) return true;
    }
    if (permission === 'today.view') return true;
  }

  // کاربر با v2 یا فهرست مجوز صریح
  if (sections.length > 0 && WRITE_PERMS.has(permission) && !sections.includes('w1') && !perms.includes(permission)) {
    return false;
  }
  return perms.includes(permission) || sections.includes(permission);
}

function hasPermission(roleState, permission) {
  return can(roleState, permission);
}

/**
 * نگهداری توکن احراز هویت صرفاً در حافظه RAM مرورگر (هرگز در localStorage ذخیره نمی‌شود)
 */
class MemorySessionStore {
  #token = null;
  #refreshToken = null;
  #user = null;
  #expiresAt = 0;

  set({ accessToken, refreshToken = null, user = null, expiresIn = 3600 }) {
    this.#token = accessToken || null;
    this.#refreshToken = refreshToken || null;
    this.#user = user || null;
    this.#expiresAt = Date.now() + expiresIn * 1000;
  }

  getToken() {
    if (!this.#token) return null;
    if (Date.now() > this.#expiresAt - 15000) return null;
    return this.#token;
  }

  getRefreshToken() {
    return this.#refreshToken;
  }

  getUser() {
    return this.#user;
  }

  isAuthenticated() {
    return Boolean(this.getToken());
  }

  clear() {
    this.#token = null;
    this.#refreshToken = null;
    this.#user = null;
    this.#expiresAt = 0;
  }
}

const sessionStore = new MemorySessionStore();

export {
  esc,
  safeUrl,
  sanitizeCsvCell,
  safeJsonParse,
  cleanText,
  sha256Hex,
  uid,
  can,
  hasPermission,
  PERMG,
  ROLE_PRESETS,
  sessionStore,
};
