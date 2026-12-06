/**
 * موتور یکپارچه CRM، پروفایل مشتری، باشگاه مشتریان، سلیقه‌ها و صف تماس روزانه
 *
 * پیاده‌سازی دقیق مشخصات ۱۵بخشی امپراطور چرم:
 * - کلید یکتا: موبایل نرمال‌شده 989xxxxxxxxx (نمایش: 09xxxxxxxxx)
 * - ادغام چندمنبعی بدون جدول ایزوله: سفارش‌ها، دفترچه پایه، CX، تولد CR، یادآوری RM،
 *   تماس‌ها CALLS، کارت سلیقه و پرسشنامه CD، متای سفارش OM و کدهای ماندگار CODES
 * - محاسبه زنده (بدون ذخیره دستی): سگمنت‌ها، امتیاز باشگاه، ریزش، یادداشت هوشمند و صف تماس روزانه
 * - ذخیره جداگانه در localStorage (کلیدهای crm، rem، cx، om، calls، cd، codes، tpl) + همگام با store
 */

import { cleanText, sanitizeCsvCell, safeJsonParse, uid } from './security.js';
import { toLatinDigits, faNumber, formatToman, parseAmount, normalizePersian, toJalaliISO, daysUntilJalaliBirthday, jalaliToGregorian } from './jalali.js';
import { downloadBlob } from '../services/importExport.js';

const CRM_KEYS = Object.freeze({
  crm: 'emperor_crm_v4',
  rem: 'emperor_rem_v4',
  cx: 'emperor_cx_v4',
  om: 'emperor_om_v4',
  calls: 'emperor_calls_v4',
  cd: 'emperor_cd_v4',
  codes: 'emperor_codes_v4',
  tpl: 'emperor_tpl_v4',
  uiDetails: 'emperor_profile_details_v4',
});

const SOURCE_FLAGS = Object.freeze([
  { bit: 1, label: 'دفترچه کل' },
  { bit: 2, label: 'دفترچه تولد' },
  { bit: 4, label: 'تولد تا ۴ آذر' },
  { bit: 8, label: 'فرم تماس' },
  { bit: 16, label: 'فرم معرفی‌نامه' },
]);

const CALL_TOPICS = Object.freeze([
  'سوال درباره محصول',
  'پیگیری سفارش و ارسال',
  'ثبت سفارش جدید',
  'مرجوعی',
  'تعویض',
  'شکایت و انتقاد',
  'قیمت و موجودی',
  'سایر',
  'پیگیری پس از خرید',
  'تماس تولد و آشنایی',
  'پیگیری سرنخ',
  'پیگیری ریزش',
]);

const CALL_RESULTS = Object.freeze([
  'پاسخ داده شد',
  'نیاز به پیگیری',
  'سفارش ثبت شد',
  'ارجاع داده شد',
  'بی‌پاسخ',
]);

const OM_PAYMENT_LABELS = Object.freeze({
  cash: 'نقد / کارت / پوز',
  snappay: 'اسنپ‌پی',
  digipay: 'دیجی‌پی',
  torobpay: 'ترب‌پی',
  other: 'سایر',
  unset: 'ثبت‌نشده',
});

const TASTE_FIELDS = Object.freeze([
  { key: 'favProduct', label: 'محصول مورد علاقه', placeholder: 'مثلاً نیم‌بوت، دربی، کیف دوشی' },
  { key: 'style', label: 'سبک پوشش', placeholder: 'رسمی، کژوال، کلاسیک' },
  { key: 'color', label: 'رنگ محبوب', placeholder: 'مشکی، عسلی، قهوه‌ای شکلاتی' },
  { key: 'criteria', label: 'معیار خرید', placeholder: 'راحتی، چرم طبیعی، زیره ضدلغزش' },
  { key: 'reason', label: 'دلیل خرید', placeholder: 'استفاده روزمره، هدیه، محل کار' },
  { key: 'budget', label: 'بودجه تقریبی', placeholder: 'مثلاً ۴ تا ۶ میلیون' },
  { key: 'excludes', label: 'حذفی‌ها (چه چیزی نمی‌خواهد)', placeholder: 'مثلاً پاشنه بلند، نوک‌تیز، ورنی' },
  { key: 'source', label: 'نحوه آشنایی', placeholder: 'اینستاگرام، معرفی دوستان، گوگل' },
]);

const COLOR_DICT = [
  'مشکی', 'سیاه', 'قهوه‌ای شکلاتی', 'قهوه ای', 'قهوه‌ای', 'عسلی', 'شتری',
  'زرشکی', 'سرمه‌ای', 'سرمه ای', 'سفید', 'کرم', 'طوسی', 'خاکستری', 'سبز', 'زیتونی', 'قرمز', 'نخودی',
];

const NO_ANSWER_REGEX = /(جواب\s*نداد|برنداشت|خاموش|قطع\s*کرد|مشکل\s*اتصال)/;

/* ---------- نرمال‌سازی شماره موبایل و تاریخ شمسی ---------- */

/**
 * تبدیل هر فرمت شماره موبایل ایران به کلید یکتای 989xxxxxxxxx
 */
function toCanonicalPhone(raw) {
  let d = toLatinDigits(String(raw || '')).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0098')) d = d.slice(2);
  else if (d.startsWith('09') && d.length === 11) d = `98${d.slice(1)}`;
  else if (d.startsWith('9') && d.length === 10) d = `98${d}`;
  return /^989\d{9}$/.test(d) ? d : '';
}

/**
 * نمایش استاندارد 09xxxxxxxxx برای خوانایی
 */
function formatDisplayPhone(canonOrRaw) {
  const c = toCanonicalPhone(canonOrRaw);
  if (c) return `0${c.slice(2)}`;
  const d = toLatinDigits(String(canonOrRaw || '')).replace(/\D/g, '');
  return d || '—';
}

/**
 * نرمال‌سازی ورودی تولد (۲ یا ۳ بخش با ارقام فارسی/لاتین)
 * خروجی: { mmdd: '09/14', full: '1374/09/14' | '', birthYear: 1374 | null }
 */
function parseBirthdayInput(raw) {
  const clean = toLatinDigits(String(raw || '')).trim().replace(/[-.\s]+/g, '/');
  if (!clean) return { mmdd: '', full: '', birthYear: null };
  const parts = clean.split('/').filter(Boolean).map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return { mmdd: '', full: '', birthYear: null };

  let y = null;
  let m = 0;
  let d = 0;
  if (parts.length === 3) {
    if (parts[0] >= 1250 && parts[0] <= 1450) {
      [y, m, d] = parts;
    } else if (parts[2] >= 1250 && parts[2] <= 1450) {
      [d, m, y] = parts;
    } else {
      return { mmdd: '', full: '', birthYear: null };
    }
  } else if (parts.length === 2) {
    [m, d] = parts;
  } else {
    return { mmdd: '', full: '', birthYear: null };
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) return { mmdd: '', full: '', birthYear: null };
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return {
    mmdd: `${mm}/${dd}`,
    full: y ? `${y}/${mm}/${dd}` : '',
    birthYear: y,
  };
}

/**
 * تبدیل تاریخ شمسی (YYYY/MM/DD) به عدد تقریبی روز برای محاسبه فاصله روزها
 */
function jalaliToOrdinalDays(iso) {
  const clean = toLatinDigits(String(iso || '')).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const monthDays = mo <= 6 ? (mo - 1) * 31 : 6 * 31 + (mo - 7) * 30;
  return y * 365 + Math.floor(y / 4) + monthDays + d;
}

function daysBetweenJalali(fromIso, toIso = toJalaliISO()) {
  const a = jalaliToOrdinalDays(fromIso);
  const b = jalaliToOrdinalDays(toIso);
  if (a === null || b === null) return null;
  return b - a;
}

function addDaysToJalali(iso, addDays) {
  const clean = toLatinDigits(String(iso || toJalaliISO())).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return toJalaliISO();
  let y = Number(m[1]);
  let mo = Number(m[2]);
  let d = Number(m[3]) + Number(addDays || 0);
  const maxD = (month) => (month <= 6 ? 31 : month <= 11 ? 30 : 29);
  while (d > maxD(mo)) {
    d -= maxD(mo);
    mo += 1;
    if (mo > 12) {
      mo = 1;
      y += 1;
    }
  }
  while (d < 1) {
    mo -= 1;
    if (mo < 1) {
      mo = 12;
      y -= 1;
    }
    d += maxD(mo);
  }
  return `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}

/**
 * تبدیل مبلغ ذخیره (پشتیبانی خودکار از تومان و ریال)
 * اگر سفارش فیلد amountRial داشته باشد تقسیم بر ۱۰ می‌شود.
 */
function orderAmountToman(order) {
  if (Number(order?.amountRial) > 0) return Math.round(Number(order.amountRial) / 10);
  return Number(order?.amount) || 0;
}

/**
 * تشخیص خودکار روش پرداخت از متن آزاد
 */
function detectPaymentMethod(text, fallback = 'unset') {
  const norm = normalizePersian(text || '');
  if (!norm) return fallback;
  if (norm.includes('اسنپ') || norm.includes('snapp')) return 'snappay';
  if (norm.includes('دیجی') || norm.includes('digi')) return 'digipay';
  if (norm.includes('ترب') || norm.includes('torob')) return 'torobpay';
  if (norm.includes('نقد') || norm.includes('کارت') || norm.includes('پوز') || norm.includes('درگاه') || norm === 'card' || norm === 'cash' || norm === 'gateway') {
    return 'cash';
  }
  return fallback === 'unset' ? 'other' : fallback;
}

/**
 * ردیاب خودکار رنگ و سایز (۳۴ تا ۴۶) از روی نام محصول
 */
function detectColorAndSize(productName, explicitColor = '', explicitSize = '') {
  const norm = normalizePersian(productName || '');
  let color = cleanText(explicitColor, 30);
  if (!color) {
    for (const c of COLOR_DICT) {
      if (norm.includes(normalizePersian(c))) {
        color = c === 'قهوه ای' ? 'قهوه‌ای' : c === 'سرمه ای' ? 'سرمه‌ای' : c;
        break;
      }
    }
  }
  let size = cleanText(explicitSize, 20);
  if (!size) {
    const latin = toLatinDigits(String(productName || ''));
    const sm = latin.match(/(?:سایز|size|\b)(3[4-9]|4[0-6])\b/i);
    if (sm) size = sm[1];
  }
  return { color, size };
}

/**
 * نرمال‌سازی نام تأمین‌کننده‌های هم‌معنی
 */
function normalizeSupplierName(name) {
  const n = normalizePersian(name || '');
  if (!n) return 'نامشخص';
  if (n.includes('مرکز') || n.includes('اصلی')) return 'کارگاه مرکزی';
  if (n.includes('تبریز')) return 'تأمین تبریز';
  if (n.includes('مشهد')) return 'تأمین مشهد';
  if (n.includes('تهران')) return 'تأمین تهران';
  return cleanText(name, 50);
}

/* ---------- مخزن داده‌های تخصصی CRM با کلیدهای جداگانه ---------- */

function readLs(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // quota fallback
  }
}

function createSeedCrmData() {
  const today = toJalaliISO();
  const in4Days = addDaysToJalali(today, 4);
  const yesterday = addDaysToJalali(today, -1);
  const ago10 = addDaysToJalali(today, -10);
  const ago75 = addDaysToJalali(today, -75);

  return {
    crm: {
      '989123456789': { mmdd: today.slice(5), full: `1371/${today.slice(5)}` },
      '989351122334': { mmdd: in4Days.slice(5), full: `1374/${in4Days.slice(5)}` },
      '989198765432': { mmdd: '10/18', full: '1369/10/18' },
    },
    rem: [
      {
        id: 'rem_1',
        phone: '989351122334',
        date: today,
        text: 'هماهنگی تسویه بیعانه کیف فلوتر عسلی پیش از تحویل به پست',
        done: false,
      },
      {
        id: 'rem_2',
        phone: '989198765432',
        date: yesterday,
        text: 'تماس پیگیری رضایت سایز ۴۳ نیم‌بوت هورس و پیشنهاد واکس بی‌رنگ',
        done: false,
      },
    ],
    cx: {
      '989123456789': {
        name: 'امیرحسین رضایی',
        city: 'تهران',
        instagram: 'amir.rezaei_style',
        note: 'مشتری وفادار و خوش‌حساب، ارسال حتماً با جعبه کادویی انجام شود.',
        expenses: [
          { id: 'cxe_1', title: 'ارسال هدیه کرم چرم بی‌رنگ', date: ago10, amount: 280000 },
        ],
        del: false,
      },
      '989351122334': {
        name: 'مریم کاظمی',
        city: 'اصفهان',
        instagram: 'maryam.kz',
        note: 'عاشق چرم فلوتر عسلی و کارهای مینیمال',
        expenses: [],
        del: false,
      },
      '989127778899': {
        name: 'پریسا نوری',
        city: 'تهران',
        instagram: 'parisa.noori',
        note: 'فرم پرسشنامه سایت را پر کرده؛ دنبال کیف دوشی چرم طبیعی برای هدیه است.',
        expenses: [],
        del: false,
      },
    },
    om: {
      ord_1001: {
        payment: 'cash',
        type: 'none',
        returnAmount: 0,
        oldProduct: '',
        newProduct: '',
        newPrice: 0,
        orderCost: 130000,
        cancelled: false,
        depositOnly: false,
      },
      ord_1002: {
        payment: 'snappay',
        type: 'none',
        returnAmount: 0,
        oldProduct: '',
        newProduct: '',
        newPrice: 0,
        orderCost: 140000,
        cancelled: false,
        depositOnly: true,
      },
    },
    cd: {
      '989123456789': {
        sourceMask: 1 | 2 | 8,
        taste: {
          favProduct: 'کفش دربی، آکسفورد',
          style: 'رسمی و اداری',
          color: 'قهوه‌ای شکلاتی، مشکی',
          criteria: 'زیره TPU ضدلغزش، دوام بالا',
          reason: 'استفاده روزانه محیط کار',
          budget: '۵ تا ۷ میلیون',
          excludes: 'ورنی / نوک‌تیز و پاشنه بلند',
          source: 'اینستاگرام',
        },
        notes: [
          { date: ago10, text: 'از کیفیت چرم گاوی قبلی بسیار راضی بود و رنگ قهوه‌ای شکلاتی را پسندید.' },
        ],
        feedback: 'بسته‌بندی جعبه چرمی عالی بود.',
        nextCall: addDaysToJalali(today, 14),
        questionnaire: { interest: 'کفش رسمی چرم گاوی', color: 'قهوه‌ای شکلاتی', budget: '۵ تا ۷ میلیون' },
        referredBy: '',
        referralsCount: 2,
        altPhones: [],
      },
      '989351122334': {
        sourceMask: 1 | 2 | 16,
        taste: {
          favProduct: 'کیف دوشی، لوفر',
          style: 'اسمارت‌کژوال',
          color: 'عسلی، شتری',
          criteria: 'چرم فلوتر بدون خط‌وخش، وزن سبک',
          reason: 'ست کردن با مانتو پاییزی',
          budget: '۳ تا ۵ میلیون',
          excludes: 'چرم خشک و سگک بزرگ',
          source: 'معرفی دوستان',
        },
        notes: [
          { date: ago75, text: 'بسیار دقیق روی رنگ عسلی گرم؛ عکس در نور طبیعی خواست.' },
        ],
        feedback: '',
        nextCall: today,
        questionnaire: null,
        referredBy: 'امیرحسین رضایی',
        referralsCount: 0,
        altPhones: [],
      },
      '989127778899': {
        sourceMask: 8 | 16,
        taste: {
          favProduct: 'کیف دوشی چرم طبیعی',
          style: 'کلاسیک',
          color: 'زرشکی، مشکی',
          criteria: 'آستر پارچه‌ای مقاوم',
          reason: 'هدیه سالگرد',
          budget: '۴ تا ۵ میلیون',
          excludes: 'کیف خیلی بزرگ',
          source: 'فرم پرسشنامه سایت',
        },
        notes: [
          { date: yesterday, text: 'جواب نداد — تماس مجدد عصر گرفته شود.' },
        ],
        feedback: 'پیشنهاد کرد رنگ زرشکی بیشتر تولید شود.',
        nextCall: today,
        questionnaire: { interest: 'کیف دوشی کلاسیک', color: 'زرشکی', budget: '۴ تا ۵ میلیون' },
        referredBy: 'مریم کاظمی',
        referralsCount: 0,
        altPhones: [],
      },
    },
    codes: {
      customers: {
        '989123456789': 1001,
        '989351122334': 1002,
        '989198765432': 1003,
        '989127778899': 1004,
      },
      orders: {},
      nextCustomerCode: 1005,
      nextOrderCode: 1001,
    },
    pbxCalls: [
      {
        id: 'pbx_seed_1',
        phone: '989127778899',
        date: yesterday,
        time: '16:40',
        direction: 'inbound',
        durationSec: 0,
        missed: true,
        extName: 'داخلی ۱۰۲ (فروش)',
      },
      {
        id: 'pbx_seed_2',
        phone: '989123456789',
        date: ago10,
        time: '12:15',
        direction: 'outbound',
        durationSec: 185,
        missed: false,
        extName: 'داخلی ۱۰۱ (فرشته)',
      },
    ],
  };
}

class CrmRepository {
  #data;
  #listeners = new Set();

  constructor() {
    this.#data = this.#load();
  }

  #load() {
    const seed = createSeedCrmData();
    const hasExisting = Boolean(globalThis.localStorage?.getItem(CRM_KEYS.codes));
    if (!hasExisting) {
      this.#persistAll(seed);
      return seed;
    }
    return {
      crm: readLs(CRM_KEYS.crm, seed.crm),
      rem: readLs(CRM_KEYS.rem, seed.rem),
      cx: readLs(CRM_KEYS.cx, seed.cx),
      om: readLs(CRM_KEYS.om, seed.om),
      cd: readLs(CRM_KEYS.cd, seed.cd),
      codes: readLs(CRM_KEYS.codes, seed.codes),
      pbxCalls: readLs(CRM_KEYS.calls, seed.pbxCalls),
    };
  }

  #persistAll(d) {
    writeLs(CRM_KEYS.crm, d.crm);
    writeLs(CRM_KEYS.rem, d.rem);
    writeLs(CRM_KEYS.cx, d.cx);
    writeLs(CRM_KEYS.om, d.om);
    writeLs(CRM_KEYS.cd, d.cd);
    writeLs(CRM_KEYS.codes, d.codes);
    writeLs(CRM_KEYS.calls, d.pbxCalls);
  }

  getData() {
    return this.#data;
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #emit() {
    for (const fn of this.#listeners) fn(this.#data);
  }

  mutate(fn) {
    fn(this.#data);
    this.#persistAll(this.#data);
    this.#emit();
  }

  exportSnapshot() {
    return JSON.parse(JSON.stringify(this.#data));
  }

  importSnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    this.mutate((d) => {
      if (snap.crm && typeof snap.crm === 'object') d.crm = { ...d.crm, ...snap.crm };
      if (Array.isArray(snap.rem)) {
        const map = new Map(d.rem.map((r) => [r.id, r]));
        snap.rem.forEach((r) => r?.id && map.set(r.id, r));
        d.rem = Array.from(map.values());
      }
      if (snap.cx && typeof snap.cx === 'object') d.cx = { ...d.cx, ...snap.cx };
      if (snap.om && typeof snap.om === 'object') d.om = { ...d.om, ...snap.om };
      if (snap.cd && typeof snap.cd === 'object') d.cd = { ...d.cd, ...snap.cd };
      if (snap.codes && typeof snap.codes === 'object') {
        d.codes = {
          customers: { ...(d.codes?.customers || {}), ...(snap.codes.customers || {}) },
          orders: { ...(d.codes?.orders || {}), ...(snap.codes.orders || {}) },
          nextCustomerCode: Math.max(d.codes?.nextCustomerCode || 1001, snap.codes.nextCustomerCode || 1001),
          nextOrderCode: Math.max(d.codes?.nextOrderCode || 1001, snap.codes.nextOrderCode || 1001),
        };
      }
      if (Array.isArray(snap.pbxCalls)) {
        const map = new Map(d.pbxCalls.map((c) => [c.id, c]));
        snap.pbxCalls.forEach((c) => c?.id && map.set(c.id, c));
        d.pbxCalls = Array.from(map.values());
      }
    });
  }

  ensureCustomerCode(canonPhone) {
    if (!canonPhone) return null;
    if (!this.#data.codes.customers[canonPhone]) {
      const code = Math.max(1001, Number(this.#data.codes.nextCustomerCode) || 1001);
      this.#data.codes.customers[canonPhone] = code;
      this.#data.codes.nextCustomerCode = code + 1;
      writeLs(CRM_KEYS.codes, this.#data.codes);
    }
    return this.#data.codes.customers[canonPhone];
  }

  setCustomerCode(canonPhone, desiredCode) {
    const code = Number(desiredCode);
    if (!canonPhone || !Number.isInteger(code) || code < 1001) return null;
    this.#data.codes.customers[canonPhone] = code;
    if (code >= (Number(this.#data.codes.nextCustomerCode) || 1001)) {
      this.#data.codes.nextCustomerCode = code + 1;
    }
    writeLs(CRM_KEYS.codes, this.#data.codes);
    return code;
  }

  ensureOrderCodes(orders) {
    let changed = false;
    const sorted = [...orders].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    for (const o of sorted) {
      if (!o.id) continue;
      if (!this.#data.codes.orders[o.id]) {
        const next = Math.max(1001, Number(this.#data.codes.nextOrderCode) || 1001);
        this.#data.codes.orders[o.id] = Number(o.code) >= 1001 ? Number(o.code) : next;
        this.#data.codes.nextOrderCode = Math.max(next + 1, this.#data.codes.orders[o.id] + 1);
        changed = true;
      }
    }
    if (changed) writeLs(CRM_KEYS.codes, this.#data.codes);
  }

  getDetailsOpenState() {
    return readLs(CRM_KEYS.uiDetails, { orders: true, taste: true });
  }

  setDetailOpenState(sectionKey, isOpen) {
    const cur = this.getDetailsOpenState();
    cur[sectionKey] = Boolean(isOpen);
    writeLs(CRM_KEYS.uiDetails, cur);
  }
}

const crmRepo = new CrmRepository();

/* ---------- تقسیم مقادیر سلیقه ---------- */

function splitTasteValues(raw, isExcludes = false) {
  const s = String(raw || '').trim();
  if (!s) return [];
  const sep = isExcludes ? /[،,;؛/]+|\s+و\s+/ : /[،,;؛]+/;
  return Array.from(
    new Set(
      s
        .split(sep)
        .map((x) => x.trim())
        .filter(Boolean)
    )
  );
}

/* ---------- ساخت پروفایل یکپارچه برای کل مشتریان و مخاطبان ---------- */

function buildAllCustomerProfiles(appState) {
  const data = crmRepo.getData();
  const orders = (appState.orders || []).filter((o) => !o.archived);
  const baseDir = (appState.customers || []).filter((c) => !c.archived);
  const appCalls = appState.calls || [];
  crmRepo.ensureOrderCodes(orders);

  // جمع‌آوری کل شماره‌های یکتای نرمال‌شده از همه منابع
  const phoneSet = new Set();
  for (const o of orders) {
    const p = toCanonicalPhone(o.phone);
    if (p) phoneSet.add(p);
  }
  for (const c of baseDir) {
    const p = toCanonicalPhone(c.phone);
    if (p) phoneSet.add(p);
  }
  Object.keys(data.cx || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  Object.keys(data.crm || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  Object.keys(data.cd || {}).forEach((p) => {
    const c = toCanonicalPhone(p);
    if (c) phoneSet.add(c);
  });
  for (const r of data.rem || []) {
    const c = toCanonicalPhone(r.phone);
    if (c) phoneSet.add(c);
  }
  for (const cl of appCalls) {
    const c = toCanonicalPhone(cl.phone);
    if (c) phoneSet.add(c);
  }
  for (const cl of data.pbxCalls || []) {
    const c = toCanonicalPhone(cl.phone);
    if (c) phoneSet.add(c);
  }

  const today = toJalaliISO();
  const curJalaliYear = Number(today.slice(0, 4)) || 1405;
  const inactiveDays = Math.max(7, Math.min(730, Number(appState?.settings?.inactiveDays) || 60));
  const profiles = [];

  for (const phone of phoneSet) {
    const cx = data.cx[phone] || {};
    const cr = data.crm[phone] || {};
    const cd = data.cd[phone] || {};
    const dirRec = baseDir.find((c) => toCanonicalPhone(c.phone) === phone) || null;

    // سفارش‌های این شماره (مرتب جدیدترین اول)
    const myOrders = orders
      .filter((o) => toCanonicalPhone(o.phone) === phone)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    // حذف نرم مشتری فقط اگر سفارش نداشته باشد
    if (cx.del && myOrders.length === 0) continue;

    const myCalls = appCalls
      .filter((c) => toCanonicalPhone(c.phone) === phone)
      .sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`));

    const myPbx = [
      ...(data.pbxCalls || []).filter((c) => toCanonicalPhone(c.phone) === phone),
      ...myCalls
        .filter((c) => c.topic === 'تماس خط تلفن (PBX)' || c.direction === 'inbound')
        .map((c) => ({
          id: c.id,
          phone,
          date: c.date,
          time: c.time || '',
          direction: c.direction || 'inbound',
          durationSec: Number(c.durationSec) || 0,
          missed: Boolean(c.missed),
          extName: c.operator || 'خط فروش',
        })),
    ]
      .filter((v, idx, arr) => arr.findIndex((x) => x.id === v.id) === idx)
      .sort((a, b) => `${b.date || ''} ${b.time || ''}`.localeCompare(`${a.date || ''} ${a.time || ''}`))
      .slice(0, 25);

    const myReminders = (data.rem || [])
      .filter((r) => toCanonicalPhone(r.phone) === phone)
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    // اولویت نام: دستی CX > دفترچه پایه > آخرین سفارش
    const latestOrder = myOrders[0] || null;
    const rawName = cleanText(cx.name, 80) || cleanText(dirRec?.name, 80) || cleanText(latestOrder?.customerName, 80);
    const name = rawName || 'بدون نام';
    const hasRealName = Boolean(rawName);
    const city = cleanText(cx.city, 50) || cleanText(dirRec?.city, 50) || cleanText(latestOrder?.city, 50) || '';
    const instagram = cleanText(cx.instagram, 50).replace(/^@+/, '');

    // تولد و سن
    const bParsed = parseBirthdayInput(cr.full || cr.mmdd || dirRec?.birthday || '');
    const daysToBirthday = bParsed.mmdd ? daysUntilJalaliBirthday(bParsed.mmdd) : null;
    const age = bParsed.birthYear ? Math.max(1, curJalaliYear - bParsed.birthYear) : null;

    // محاسبات مالی و سابقه خرید
    let grossSales = 0;
    let totalReturns = 0;
    let returnCount = 0;
    let exchangeCount = 0;
    let cancelCount = 0;
    let orderCostsTotal = 0;
    let successfulCount = 0;
    let pointsEligibleAmount = 0;

    const productCounts = new Map();
    const colorCounts = new Map();
    const sizeCounts = new Map();
    const paymentCounts = new Map();
    const orderSummaries = [];

    for (const o of myOrders) {
      const om = data.om[o.id] || {};
      const amount = orderAmountToman(o);
      const isCancelled = Boolean(om.cancelled) || o.status === 'cancelled';
      const payMethod = om.payment && om.payment !== 'unset'
        ? om.payment
        : detectPaymentMethod(o.paymentMethod || o.notes || '', 'unset');
      const ordCost =
        om.orderCost !== undefined && om.orderCost !== ''
          ? Number(om.orderCost) || 0
          : (Number(o.accounting?.shipCost) || 0) +
            (Number(o.accounting?.packCost) || 0) +
            (Number(o.accounting?.otherCost) || 0);
      const type = om.type || (o.status === 'exchange' ? 'exchange' : 'none');
      let returned = 0;
      let exchangeSummary = '';

      if (isCancelled) {
        cancelCount += 1;
      } else {
        grossSales += amount;
        orderCostsTotal += ordCost;

        if (type === 'return') {
          returnCount += 1;
          returned = Number(om.returnAmount) > 0 ? Number(om.returnAmount) : amount;
          totalReturns += returned;
        } else if (type === 'exchange') {
          exchangeCount += 1;
          const oldP = cleanText(om.oldProduct || o.product, 80);
          const newP = cleanText(om.newProduct || o.product, 80);
          const newPrice = Number(om.newPrice) > 0 ? Number(om.newPrice) : amount;
          returned =
            om.returnAmount !== undefined && om.returnAmount !== '' && Number(om.returnAmount) !== 0
              ? Number(om.returnAmount)
              : amount - newPrice;
          if (returned > 0) totalReturns += returned;
          const diffSign = returned >= 0 ? `−${formatToman(returned)}` : `+${formatToman(Math.abs(returned))}`;
          exchangeSummary = `تعویض: ${oldP} ← ${newP} (${diffSign})`;
        }

        // خرید موفق برای باشگاه مشتریان
        const isShippedOrHist =
          o.status === 'shipped' || o.status === 'delivered' || o.status === 'exchange' || o.status === 'hist';
        if (isShippedOrHist && !om.depositOnly && type !== 'return' && amount > 0) {
          successfulCount += 1;
          pointsEligibleAmount += Math.max(0, amount - Math.max(0, returned));
        }

        const pName = cleanText(o.product, 90);
        if (pName) productCounts.set(pName, (productCounts.get(pName) || 0) + 1);
        const cs = detectColorAndSize(o.product, o.color, o.size);
        if (cs.color) colorCounts.set(cs.color, (colorCounts.get(cs.color) || 0) + 1);
        if (cs.size) sizeCounts.set(cs.size, (sizeCounts.get(cs.size) || 0) + 1);
        if (payMethod !== 'unset') paymentCounts.set(payMethod, (paymentCounts.get(payMethod) || 0) + 1);
      }

      orderSummaries.push({
        ...o,
        stableCode: data.codes.orders[o.id] || o.code || 1001,
        amountToman: amount,
        om: { ...om, payment: payMethod, type, orderCost: ordCost, cancelled: isCancelled },
        returned,
        exchangeSummary,
        unshipped: !isCancelled && (o.status === 'pending' || o.status === 'packing'),
      });
    }

    const manualExpenses = Array.isArray(cx.expenses) ? cx.expenses : [];
    const manualCostsTotal = manualExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const netSales = Math.max(0, grossSales - totalReturns);
    const totalCosts = orderCostsTotal + manualCostsTotal;
    const netValue = netSales - totalCosts;

    // امتیاز و سطح باشگاه: (خرید موفق × ۵) + هر ۱ میلیون تومان = ۱ امتیاز
    const points = successfulCount * 5 + Math.floor(pointsEligibleAmount / 1000000);
    const tier = points >= 101 ? 'Gold' : points >= 51 ? 'Pro' : 'VIP';
    const nextTier =
      successfulCount === 0
        ? null
        : tier === 'VIP'
          ? { name: 'Pro', remaining: 51 - points }
          : tier === 'Pro'
            ? { name: 'Gold', remaining: 101 - points }
            : { name: 'Gold', remaining: 0 };

    // فاصله زمانی بین خریدها
    const nonCancelOrders = orderSummaries.filter((o) => !o.om.cancelled);
    const orderCount = nonCancelOrders.length;
    const lastOrderDate = nonCancelOrders[0]?.date || '';
    const daysSinceLastOrder = lastOrderDate ? daysBetweenJalali(lastOrderDate, today) : null;

    let avgGapDays = null;
    if (nonCancelOrders.length >= 2) {
      const asc = [...nonCancelOrders].reverse();
      const gaps = [];
      for (let i = 1; i < asc.length; i += 1) {
        const g = daysBetweenJalali(asc[i - 1].date, asc[i].date);
        if (g !== null && g >= 0) gaps.push(g);
      }
      if (gaps.length) {
        avgGapDays = Math.max(1, Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length));
      }
    }

    // منابع اطلاعات (بیت‌ماسک)
    let sourceMask = Number(cd.sourceMask) || 0;
    if (dirRec) sourceMask |= 1;
    if (bParsed.mmdd) sourceMask |= 2;
    const sources = SOURCE_FLAGS.filter((f) => (sourceMask & f.bit) !== 0).map((f) => f.label);
    if (orderCount > 0) sources.push('سفارش‌ها');

    // سلیقه‌ها
    const taste = {
      favProduct: cleanText(cd.taste?.favProduct, 120),
      style: cleanText(cd.taste?.style || dirRec?.favoriteStyle, 100),
      color: cleanText(cd.taste?.color || dirRec?.favoriteColor, 100),
      criteria: cleanText(cd.taste?.criteria, 120),
      reason: cleanText(cd.taste?.reason, 120),
      budget: cleanText(cd.taste?.budget, 80),
      excludes: cleanText(cd.taste?.excludes, 150),
      source: cleanText(cd.taste?.source, 80),
    };
    const hasTaste = Object.values(taste).some((v) => Boolean(v));

    // تماس تبریک تولد در ۳۰ روز اخیر
    const birthdayCalledRecently = myCalls.some((c) => {
      if (c.topic !== 'تماس تولد و آشنایی') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 30;
    });

    // آمار تماس‌ها
    const callsStats = {
      total: myCalls.length,
      answered: myCalls.filter((c) => c.result === 'پاسخ داده شد' || c.result === 'سفارش ثبت شد').length,
      missed: myCalls.filter((c) => c.result === 'بی‌پاسخ' || c.missed).length,
      lastCall: myCalls[0] || null,
    };

    const expertNotes = Array.isArray(cd.notes) ? cd.notes : [];
    const allNoteText = [cx.note || '', ...expertNotes.map((n) => n.text || '')].join(' ');
    const hasNoAnswerNote = NO_ANSWER_REGEX.test(allNoteText) || myCalls.some((c) => c.result === 'بی‌پاسخ');

    const code = crmRepo.ensureCustomerCode(phone);
    const hasQuestionnaire = Boolean(cd.questionnaire && Object.values(cd.questionnaire).some(Boolean));
    const hasReferral = Boolean(cd.referredBy || (sourceMask & 16));

    profiles.push({
      phone,
      displayPhone: formatDisplayPhone(phone),
      code,
      name,
      hasRealName,
      city,
      instagram,
      note: cleanText(cx.note || dirRec?.notes || '', 500),
      birthday: bParsed,
      daysToBirthday,
      age,
      birthdayCalledRecently,
      sourceMask,
      sources,
      orders: orderSummaries,
      orderCount,
      lastOrderDate,
      daysSinceLastOrder,
      avgGapDays,
      grossSales,
      totalReturns,
      returnCount,
      exchangeCount,
      cancelCount,
      netSales,
      orderCostsTotal,
      manualExpenses,
      manualCostsTotal,
      totalCosts,
      netValue,
      successfulCount,
      pointsEligibleAmount,
      points,
      tier,
      nextTier,
      topProducts: Array.from(productCounts.entries()).sort((a, b) => b[1] - a[1]),
      topColors: Array.from(colorCounts.entries()).sort((a, b) => b[1] - a[1]),
      topSizes: Array.from(sizeCounts.entries()).sort((a, b) => b[1] - a[1]),
      dominantPayment: Array.from(paymentCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unset',
      taste,
      hasTaste,
      expertNotes,
      feedback: cleanText(cd.feedback, 300),
      nextCall: cleanText(cd.nextCall, 20),
      questionnaire: cd.questionnaire || null,
      hasQuestionnaire,
      referredBy: cleanText(cd.referredBy, 80),
      referralsCount: Number(cd.referralsCount) || 0,
      hasReferral,
      hasNoAnswerNote,
      calls: myCalls,
      callsStats,
      pbxCalls: myPbx,
      reminders: myReminders,
      openReminders: myReminders.filter((r) => !r.done),
      tags: [],
      smartNote: '',
      isBuyer: orderCount > 0,
      isPhoneOnlyLead: false,
      isChurnRisk: false,
    });
  }

  // محاسبه آستانه ۲۰٪ بالای مشتریان چندسفارشه (برچسب «پرخرید»)
  const multiOrderSales = profiles
    .filter((p) => p.orderCount > 1)
    .map((p) => p.netSales)
    .sort((a, b) => b - a);
  const bigSpenderThreshold =
    multiOrderSales.length >= 5
      ? multiOrderSales[Math.max(0, Math.floor(multiOrderSales.length * 0.2) - 1)]
      : Infinity;

  // محاسبه برچسب‌های خودکار و یادداشت هوشمند
  for (const p of profiles) {
    const tags = [];
    if (p.isBuyer) {
      tags.push({ key: p.tier, label: p.tier, tone: p.tier === 'Gold' ? 'gold' : p.tier === 'Pro' ? 'info' : 'muted' });
    }

    const isPhoneOnly = !p.isBuyer && !p.hasRealName && !p.birthday.mmdd && !p.city && !p.hasQuestionnaire && !p.hasReferral;
    p.isPhoneOnlyLead = isPhoneOnly;

    if (isPhoneOnly) {
      tags.push({ key: 'phone_lead', label: 'سرنخ (فقط شماره)', tone: 'muted' });
    } else if (!p.isBuyer) {
      tags.push({ key: 'contact', label: 'مخاطب (غیرخریدار)', tone: 'info' });
    }

    if (p.orderCount > 1 && p.netSales >= bigSpenderThreshold) {
      tags.push({ key: 'big_spender', label: 'پرخرید', tone: 'gold' });
    }
    if (p.orderCount >= 3) {
      tags.push({ key: 'loyal', label: 'وفادار', tone: 'ok' });
    }
    if (p.orderCount === 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder <= 30) {
      tags.push({ key: 'new', label: 'جدید', tone: 'ok' });
    }

    const churnLimit = Math.max(60, Math.round((p.avgGapDays || 40) * 1.5));
    if (p.orderCount > 1 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > churnLimit) {
      p.isChurnRisk = true;
      tags.push({ key: 'churn', label: 'در خطر ریزش', tone: 'bad' });
    }

    // سگمنت «خریدار قدیمی که مدتی نیامده»: حتماً حداقل ۲ خرید موفق/غیرکنسل و بیش از inactiveDays روز از آخرین خرید
    p.inactiveDaysThreshold = inactiveDays;
    if (p.orderCount >= 2 && p.daysSinceLastOrder !== null && p.daysSinceLastOrder > inactiveDays) {
      p.isDormantBuyer = true;
      tags.push({ key: 'dormant', label: 'خریدار قدیمی (مدتی نیامده)', tone: 'warn' });
    } else {
      p.isDormantBuyer = false;
    }

    if (p.returnCount > 0 || p.exchangeCount > 0) {
      tags.push({ key: 'ret_ex', label: 'مرجوعی / تعویض', tone: 'warn' });
    }
    if (!p.isBuyer && (p.hasQuestionnaire || p.hasReferral)) {
      tags.push({ key: 'sales_lead', label: 'سرنخ فروش', tone: 'gold' });
    }
    if (p.hasQuestionnaire) {
      tags.push({ key: 'questionnaire', label: 'پرسشنامه', tone: 'info' });
    }
    if (p.hasReferral) {
      tags.push({ key: 'referred', label: 'معرفی‌شده', tone: 'info' });
    }

    p.tags = tags;
    p.smartNote = buildSmartNote(p, today);
  }

  return profiles;
}

function buildSmartNote(p, today) {
  const sentences = [];
  if (p.orderCount > 0) {
    const avg = Math.round(p.netSales / p.orderCount);
    sentences.push(
      `تاکنون ${faNumber(p.orderCount)} خرید موفق به مجموع خالص ${formatToman(p.netSales)} (میانگین هر سفارش ${formatToman(avg)}) داشته است.`
    );
    if (p.topProducts[0]) {
      sentences.push(`محصول پرتکرار: «${p.topProducts[0][0]}» (${faNumber(p.topProducts[0][1])} بار).`);
    }
    if (p.topColors[0] || p.topSizes[0]) {
      const bits = [];
      if (p.topColors[0]) bits.push(`رنگ ${p.topColors[0][0]}`);
      if (p.topSizes[0]) bits.push(`سایز ${faNumber(p.topSizes[0][0])}`);
      sentences.push(`ذائقه‌ی خرید ثبت‌شده: ${bits.join(' و ')}.`);
    }
    if (p.dominantPayment !== 'unset') {
      sentences.push(`روش پرداخت غالب: ${OM_PAYMENT_LABELS[p.dominantPayment] || p.dominantPayment}.`);
    }
    if (p.avgGapDays !== null && p.daysSinceLastOrder !== null) {
      if (p.daysSinceLastOrder > p.avgGapDays) {
        const overdue = p.daysSinceLastOrder - p.avgGapDays;
        sentences.push(`الان از موعد معمول خریدش ${faNumber(overdue)} روز گذشته (وقت پیگیری است).`);
      } else {
        const nextDate = addDaysToJalali(p.lastOrderDate || today, p.avgGapDays);
        sentences.push(`هر حدود ${faNumber(p.avgGapDays)} روز یک‌بار خرید می‌کند؛ خرید بعدی حدود ${nextDate}.`);
      }
    }
  } else {
    sentences.push('هنوز سفارشی ثبت نکرده و در وضعیت مخاطب/سرنخ است.');
  }

  if (p.returnCount > 0 || p.exchangeCount > 0) {
    sentences.push(`سابقه ${faNumber(p.returnCount)} مرجوعی و ${faNumber(p.exchangeCount)} تعویض دارد.`);
  }
  if (p.totalCosts > p.netSales && p.totalCosts > 0) {
    sentences.push('⚠️ هشدار سودآوری: هزینه‌های ثبت‌شده برای این مشتری از فروش خالص او بیشتر است.');
  }
  if (p.hasQuestionnaire) {
    const q = p.questionnaire;
    sentences.push(
      `خلاصه پرسشنامه: علاقه به ${q.interest || '—'}، رنگ ${q.color || '—'}، بودجه ${q.budget || '—'}.`
    );
  }
  if (p.referralsCount > 0) {
    sentences.push(`تاکنون ${faNumber(p.referralsCount)} نفر را به فروشگاه معرفی کرده است.`);
  }
  if (p.callsStats.total > 0) {
    sentences.push(
      `مجموعاً ${faNumber(p.callsStats.total)} تماس ثبت شده؛ آخرین موضوع: «${p.callsStats.lastCall?.topic || '—'}».`
    );
  }
  return sentences.join(' ');
}

/* ---------- ساخت صف تماس روزانه اپراتور (۸ قانون دقیق بخش ۸) ---------- */

function buildDailyCallQueue(profiles) {
  const today = toJalaliISO();
  const buckets = {
    birthday: [],
    reminder: [],
    unshipped: [],
    churn: [],
    dormant: [],
    post_purchase: [],
    lead: [],
    retry: [],
    pbx_missed: [],
  };

  for (const p of profiles) {
    // 1. تولد ظرف ۷ روز بدون تماس تبریک در ۳۰ روز اخیر
    if (p.daysToBirthday !== null && p.daysToBirthday <= 7 && !p.birthdayCalledRecently) {
      buckets.birthday.push({
        type: 'birthday',
        phone: p.phone,
        name: p.name,
        reason: p.daysToBirthday === 0 ? 'امروز تولد مشتری است!' : `${faNumber(p.daysToBirthday)} روز تا تولد (${p.birthday.mmdd})`,
        suggestedTopic: 'تماس تولد و آشنایی',
        profile: p,
      });
    }

    // 2. یادآوری‌های سررسید یا عقب‌افتاده
    for (const r of p.openReminders) {
      const diff = daysBetweenJalali(r.date, today);
      if (diff !== null && diff >= 0) {
        buckets.reminder.push({
          type: 'reminder',
          reminderId: r.id,
          phone: p.phone,
          name: p.name,
          reason: diff === 0 ? `یادآوری امروز: ${r.text}` : `عقب‌افتاده (${faNumber(diff)} روز): ${r.text}`,
          suggestedTopic: 'پیگیری سفارش و ارسال',
          profile: p,
        });
      }
    }

    // 3. سفارش ارسال‌نشده ≥ ۷ روز بدون یادداشت و بدون تماس در ۷ روز اخیر (فقط ۱ ردیف برای هر شماره)
    const oldUnshipped = p.orders.find((o) => {
      if (!o.unshipped || cleanText(o.notes, 5)) return false;
      const ageDays = daysBetweenJalali(o.date, today);
      return ageDays !== null && ageDays >= 7;
    });
    const calledLast7 = p.calls.some((c) => {
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (oldUnshipped && !calledLast7) {
      buckets.unshipped.push({
        type: 'unshipped',
        phone: p.phone,
        name: p.name,
        reason: `سفارش #${faNumber(oldUnshipped.stableCode)} بیش از ۷ روز ارسال‌نشده و بدون یادداشت`,
        suggestedTopic: 'پیگیری سفارش و ارسال',
        profile: p,
      });
    }

    // 4. در خطر ریزش، بدون تماس در ۳۰ روز اخیر و بدون یادآوری باز
    const calledLast30 = p.calls.some((c) => {
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 30;
    });
    if (p.isChurnRisk && !calledLast30 && p.openReminders.length === 0) {
      buckets.churn.push({
        type: 'churn',
        phone: p.phone,
        name: p.name,
        reason: `${faNumber(p.daysSinceLastOrder)} روز از آخرین خرید گذشته · خالص ${formatToman(p.netSales)}`,
        suggestedTopic: 'پیگیری ریزش',
        netSales: p.netSales,
        profile: p,
      });
    }

    // 4b. خریدار قدیمی که مدتی نیامده (حداقل ۲ خرید و بیش از inactiveDays روز از آخرین خرید)
    if (p.isDormantBuyer && !calledLast30) {
      buckets.dormant.push({
        type: 'dormant',
        phone: p.phone,
        name: p.name,
        reason: `${faNumber(p.orderCount)} بار خرید کرده، ${faNumber(p.daysSinceLastOrder)} روز است نیامده`,
        suggestedTopic: 'پیگیری ریزش',
        netSales: p.netSales,
        profile: p,
      });
    }

    // 5. پس از خرید: ارسال ۳ تا ۱۴ روز پیش و هنوز هیچ تماسی ثبت نشده
    if (p.calls.length === 0) {
      const recentShipped = p.orders.find((o) => {
        if (o.om.cancelled || (o.status !== 'shipped' && o.status !== 'delivered')) return false;
        const d = daysBetweenJalali(o.date, today);
        return d !== null && d >= 3 && d <= 14;
      });
      if (recentShipped) {
        buckets.post_purchase.push({
          type: 'post_purchase',
          phone: p.phone,
          name: p.name,
          reason: `ارسال سفارش #${faNumber(recentShipped.stableCode)} (${recentShipped.product}) بدون تماس نظرسنجی`,
          suggestedTopic: 'پیگیری پس از خرید',
          profile: p,
        });
      }
    }

    // 6. سرنخ: غیرخریدار با پرسشنامه یا معرفی و بدون تماس (همراه بودجه)
    if (!p.isBuyer && (p.hasQuestionnaire || p.hasReferral) && p.calls.length === 0) {
      const budget = p.taste.budget || p.questionnaire?.budget || '';
      buckets.lead.push({
        type: 'lead',
        phone: p.phone,
        name: p.name,
        reason: `سرنخ ${p.hasQuestionnaire ? 'پرسشنامه' : 'معرفی‌شده'}${budget ? ` · بودجه: ${budget}` : ''}`,
        suggestedTopic: 'پیگیری سرنخ',
        profile: p,
      });
    }

    // 7. تماس مجدد: آخرین نتیجه «بی‌پاسخ» و مربوط به امروز نیست
    const lastCall = p.calls[0];
    if (lastCall && lastCall.result === 'بی‌پاسخ' && lastCall.date !== today) {
      buckets.retry.push({
        type: 'retry',
        phone: p.phone,
        name: p.name,
        reason: `تماس قبلی در ${lastCall.date} بی‌پاسخ مانده است`,
        suggestedTopic: lastCall.topic || 'پیگیری سفارش و ارسال',
        profile: p,
      });
    }

    // 8. تماس از دست رفته خط (PBX): ورودی بی‌پاسخ ظرف ۷ روز اخیر که بعدش پاسخ/لاگ دستی نداشته
    const latestMissedPbx = p.pbxCalls.find((c) => {
      if (!c.missed || c.direction !== 'inbound') return false;
      const d = daysBetweenJalali(c.date, today);
      return d !== null && d >= 0 && d <= 7;
    });
    if (latestMissedPbx) {
      const stamp = `${latestMissedPbx.date || ''} ${latestMissedPbx.time || ''}`;
      const answeredLater =
        p.pbxCalls.some((c) => !c.missed && `${c.date || ''} ${c.time || ''}` > stamp) ||
        p.calls.some((c) => c.topic !== 'تماس خط تلفن (PBX)' && `${c.date || ''} ${c.time || ''}` >= stamp);
      if (!answeredLater) {
        buckets.pbx_missed.push({
          type: 'pbx_missed',
          phone: p.phone,
          name: p.name,
          reason: `تماس ورودی بی‌پاسخ خط (${latestMissedPbx.date} ${latestMissedPbx.time || ''})`,
          suggestedTopic: 'سوال درباره محصول',
          profile: p,
        });
      }
    }
  }

  buckets.churn.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  buckets.dormant.sort((a, b) => (b.netSales || 0) - (a.netSales || 0));
  return buckets;
}

/* ---------- جمع‌آوری آمار سلیقه‌ها و پیشنهادهای datalist (۲۵ مورد) ---------- */

function collectTasteAnalytics(profiles) {
  const byField = {};
  for (const f of TASTE_FIELDS) {
    const counts = new Map();
    for (const p of profiles) {
      const vals = splitTasteValues(p.taste[f.key], f.key === 'excludes');
      for (const v of vals) {
        counts.set(v, (counts.get(v) || 0) + 1);
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    byField[f.key] = {
      top25: sorted.slice(0, 25).map(([val]) => val),
      top24Chips: sorted.slice(0, 24).map(([val, count]) => ({ val, count })),
    };
  }
  const withTasteCount = profiles.filter((p) => p.hasTaste).length;
  const buyerWithoutTasteCount = profiles.filter((p) => p.isBuyer && !p.hasTaste).length;
  return { byField, withTasteCount, buyerWithoutTasteCount };
}

/* ---------- اکسپورت و ایمپورت ۱۸ ستونی CRM (بخش ۱۱) ---------- */

const CRM_CSV_HEADERS = [
  'نام', 'تلفن', 'تولد', 'شهر', 'سابقه خرید', 'محصول خریداری شده', 'آخرین خرید',
  'نحوه آشنایی', 'محصول مورد علاقه', 'سبک', 'رنگ', 'معیار خرید', 'دلیل خرید',
  'بودجه', 'حذفی‌ها', 'تماس بعدی', 'پیشنهاد و انتقاد', 'یادداشت کارشناس',
];

function exportCrm18Csv(profiles) {
  const rows = profiles.map((p) =>
    [
      p.name,
      p.displayPhone,
      p.birthday.full || p.birthday.mmdd || '',
      p.city,
      p.orderCount > 0 ? `${p.orderCount} سفارش (${p.netSales} تومان)` : 'بدون خرید',
      p.topProducts.map(([n, c]) => `${n}${c > 1 ? ` ×${c}` : ''}`).join('، '),
      p.lastOrderDate,
      p.taste.source,
      p.taste.favProduct,
      p.taste.style,
      p.taste.color,
      p.taste.criteria,
      p.taste.reason,
      p.taste.budget,
      p.taste.excludes,
      p.nextCall,
      p.feedback,
      p.expertNotes.map((n) => `${n.date ? `[${n.date}] ` : ''}${n.text}`).join(' | ') || p.note,
    ]
      .map(sanitizeCsvCell)
      .join(',')
  );
  const csv = '\uFEFF' + [CRM_CSV_HEADERS.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
  downloadBlob(`emperor-crm-${toJalaliISO().replace(/\//g, '-')}.csv`, csv, 'text/csv;charset=utf-8');
}

function downloadCrmEmptyTemplate() {
  const csv = '\uFEFF' + CRM_CSV_HEADERS.map(sanitizeCsvCell).join(',') + '\r\n';
  downloadBlob('emperor-crm-template-18col.csv', csv, 'text/csv;charset=utf-8');
}

/**
 * تشخیص خودکار ۱۸ سرستون CRM با regex فارسی روی ابتدای عنوان ستون (بخش ۱۱)
 */
function mapRowsToCrmImport(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(String(h || '').trim()));
  const col = (rx) => headers.findIndex((h) => rx.test(h));

  const idx = {
    name: col(/^نام/),
    phone: col(/^(تلفن|موبایل|همراه|شماره)/),
    birthday: col(/^تولد/),
    city: col(/^شهر/),
    source: col(/^(نحوه|اشنا|آشنا)/),
    favProduct: col(/^محصول.*علاق|^علاق/),
    style: col(/^سبک/),
    color: col(/^رنگ/),
    criteria: col(/^(معیار|مهم)/),
    reason: col(/^(دلیل|منظور)/),
    budget: col(/^بودجه/),
    excludes: col(/^حذف/),
    nextCall: col(/^تماس\s*بعد/),
    feedback: col(/^(پیشنهاد|انتقاد|نظر)/),
    note: col(/^(یادداشت|توضیح|گزارش)/),
  };

  const drafts = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const get = (k) => (idx[k] >= 0 ? cleanText(r[idx[k]], 300) : '');
    const phone = toCanonicalPhone(get('phone') || r[1] || r[0]);
    if (!phone) continue;
    drafts.push({
      phone,
      displayPhone: formatDisplayPhone(phone),
      name: get('name') || cleanText(r[0], 80),
      birthday: get('birthday'),
      city: get('city'),
      taste: {
        source: get('source'),
        favProduct: get('favProduct'),
        style: get('style'),
        color: get('color'),
        criteria: get('criteria'),
        reason: get('reason'),
        budget: get('budget'),
        excludes: get('excludes'),
      },
      nextCall: get('nextCall'),
      feedback: get('feedback'),
      note: get('note'),
    });
  }
  return drafts;
}

/**
 * ادغام غیرمخرب ردیف‌های ایمپورت‌شده CRM (بدون پاک کردن داده‌های قبلی و با حذف یادداشت تکراری ۲۲ کاراکتری)
 */
function commitCrmImport(drafts) {
  let mergedCount = 0;
  const today = toJalaliISO();
  crmRepo.mutate((d) => {
    for (const item of drafts) {
      const p = item.phone;
      if (!p) continue;
      crmRepo.ensureCustomerCode(p);

      // CX (بدون پاک کردن مقادیر موجود)
      const curCx = d.cx[p] || { name: '', city: '', instagram: '', note: '', expenses: [], del: false };
      if (!curCx.name && item.name) curCx.name = item.name;
      if (!curCx.city && item.city) curCx.city = item.city;
      curCx.del = false;
      d.cx[p] = curCx;

      // Birthday
      if (item.birthday) {
        const bp = parseBirthdayInput(item.birthday);
        if (bp.mmdd) {
          d.crm[p] = {
            mmdd: bp.mmdd,
            full: bp.full || d.crm[p]?.full || '',
          };
        }
      }

      // CD (سلیقه و یادداشت کارشناس با deduplication بر اساس ۲۲ کاراکتر اول)
      const curCd = d.cd[p] || { sourceMask: 8, taste: {}, notes: [], feedback: '', nextCall: '' };
      curCd.sourceMask = (curCd.sourceMask || 0) | 8;
      curCd.taste = curCd.taste || {};
      for (const f of TASTE_FIELDS) {
        const incoming = item.taste[f.key];
        if (!incoming) continue;
        const existingVals = splitTasteValues(curCd.taste[f.key], f.key === 'excludes');
        const newVals = splitTasteValues(incoming, f.key === 'excludes');
        curCd.taste[f.key] = Array.from(new Set([...existingVals, ...newVals])).join('، ');
      }
      if (item.nextCall && !curCd.nextCall) curCd.nextCall = item.nextCall;
      if (item.feedback && !curCd.feedback) curCd.feedback = item.feedback;

      if (item.note) {
        curCd.notes = Array.isArray(curCd.notes) ? curCd.notes : [];
        const sig = normalizePersian(item.note).slice(0, 22);
        const dup = curCd.notes.some((n) => normalizePersian(n.text || '').slice(0, 22) === sig);
        if (!dup) {
          curCd.notes.unshift({ date: today, text: item.note });
        }
      }
      d.cd[p] = curCd;
      mergedCount += 1;
    }
  });
  return mergedCount;
}

/* ---------- تحلیل پیشرفته تماس‌ها (فاز ۱) ---------- */

const PERSIAN_WEEKDAYS = Object.freeze([
  'شنبه',
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنجشنبه',
  'جمعه',
]);

/**
 * تبدیل تاریخ شمسی (YYYY/MM/DD) به اندیس روز هفته (۰=شنبه تا ۶=جمعه)
 * @param {string} jalaliIso
 * @returns {number|null}
 */
function jalaliDateToWeekdayIndex(jalaliIso) {
  const clean = toLatinDigits(String(jalaliIso || '')).replace(/-/g, '/').trim();
  const m = clean.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const jy = Number(m[1]);
  const jm = Number(m[2]);
  const jd = Number(m[3]);
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  const dt = new Date(Date.UTC(gy, gm - 1, gd));
  if (!Number.isFinite(dt.getTime())) return null;
  // getUTCDay(): Sun=0..Sat=6 -> Sat(6)=>0 (شنبه), Sun(0)=>1, ..., Fri(5)=>6 (جمعه)
  return (dt.getUTCDay() + 1) % 7;
}

/**
 * استخراج ساعت (۰ تا ۲۳) از رکورد تماس؛ در صورت نبود ساعت معتبر null برمی‌گرداند
 * @param {Record<string, any>} call
 * @returns {number|null}
 */
function extractCallHour(call) {
  if (!call || typeof call !== 'object') return null;
  const rawTime = toLatinDigits(String(call.time || '')).trim();
  if (rawTime) {
    const m = rawTime.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (m) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh;
    }
  }
  const rawDate = toLatinDigits(String(call.date || '')).trim();
  const dm = rawDate.match(/(?:\s|T)(\d{1,2}):(\d{2})(?::\d{2})?/);
  if (dm) {
    const hh = Number(dm[1]);
    const mm = Number(dm[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh;
  }
  if (Number.isFinite(Number(call.ts)) && Number(call.ts) > 0 && call.hasExplicitTime !== false) {
    const d = new Date(Number(call.ts));
    if (Number.isFinite(d.getTime())) {
      const hh = d.getHours();
      if (hh >= 0 && hh <= 23) return hh;
    }
  }
  return null;
}

/**
 * قالب‌بندی مدت مکالمه به فارسی خوانا
 * @param {number} totalSec
 * @returns {string}
 */
function formatDurationPersian(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  if (sec < 60) return `${faNumber(sec)} ثانیه`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) {
    return rem ? `${faNumber(mins)} دقیقه و ${faNumber(rem)} ثانیه` : `${faNumber(mins)} دقیقه`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${faNumber(hrs)} ساعت${remMin ? ` و ${faNumber(remMin)} دقیقه` : ''}`;
}

function normalizeCallDateIso(rawDate) {
  const clean = toLatinDigits(String(rawDate || '')).replace(/-/g, '/').trim();
  const m = clean.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}/${String(Number(m[2])).padStart(2, '0')}/${String(Number(m[3])).padStart(2, '0')}`;
}

function normalizeCallTimeStr(rawTime, rawDate = '') {
  for (const cand of [String(rawTime || ''), String(rawDate || '')]) {
    const m = toLatinDigits(cand).match(/(?:^|\s|T)(\d{1,2}):(\d{2})(?::\d{2})?/);
    if (m) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }
    }
  }
  return '';
}

function callSortStamp(call) {
  return `${call.date || '0000/00/00'} ${call.time || '00:00'}`;
}

/**
 * یکپارچه‌سازی تماس‌های ثبت‌شده دستی (state.calls) و گزارش‌های مرکز تلفن (crmRepo.pbxCalls) بدون تکرار
 */
function collectUnifiedCalls(state, profiles = []) {
  const data = crmRepo.getData();
  const profileByPhone = new Map();
  for (const p of profiles || []) {
    if (p?.phone) profileByPhone.set(p.phone, p);
  }

  const byId = new Map();

  const ingest = (raw, source) => {
    if (!raw || typeof raw !== 'object') return;
    const id = raw.id || uid(source === 'pbx' ? 'pbx' : 'call');
    if (byId.has(id)) return;
    const canon = toCanonicalPhone(raw.phone);
    const displayPhone = canon ? formatDisplayPhone(canon) : String(raw.phone || '—');
    const prof = canon ? profileByPhone.get(canon) : null;
    const date = normalizeCallDateIso(raw.date);
    const time = normalizeCallTimeStr(raw.time, raw.date);
    const hasExplicitTime = Boolean(time);
    const dirRaw = String(raw.direction || '').toLowerCase();
    const direction = dirRaw === 'inbound' ? 'inbound' : source === 'pbx' ? 'inbound' : 'outbound';
    const result = cleanText(raw.result, 60) || (raw.missed ? 'بی‌پاسخ' : 'پاسخ داده شد');
    const missed =
      typeof raw.missed === 'boolean'
        ? raw.missed
        : result === 'بی‌پاسخ' || result === 'عدم پاسخ';
    const durationSec = Math.max(0, Math.round(Number(raw.durationSec) || 0));
    const operator = cleanText(raw.operator || raw.extName, 60) || 'نامشخص';
    const customerName =
      (prof?.hasRealName ? prof.name : '') ||
      cleanText(raw.customerName, 80) ||
      displayPhone ||
      'نامشخص';

    byId.set(id, {
      id,
      source,
      date,
      time,
      hasExplicitTime,
      ts: Number.isFinite(Number(raw.ts)) && Number(raw.ts) > 0 ? Number(raw.ts) : null,
      phone: canon,
      rawPhone: String(raw.phone || ''),
      displayPhone,
      customerName,
      direction,
      result,
      missed,
      durationSec,
      operator,
      topic: cleanText(raw.topic, 80) || (source === 'pbx' ? 'تماس خط تلفن (PBX)' : 'سایر'),
      summary: cleanText(raw.summary, 400),
      followUpDate: raw.followUpDate || '',
      followUpDone: Boolean(raw.followUpDone),
    });
  };

  for (const c of state?.calls || []) ingest(c, 'app');
  for (const c of data?.pbxCalls || []) ingest(c, 'pbx');

  return Array.from(byId.values()).sort((a, b) => callSortStamp(b).localeCompare(callSortStamp(a)));
}

/**
 * محاسبه بازه تاریخ شمسی برای فیلتر گزارش‌های تماس
 */
function resolveCallDateRange(preset = '30d', customFrom = '', customTo = '') {
  const today = toJalaliISO();
  if (preset === '7d') {
    return { preset: '7d', from: addDaysToJalali(today, -6), to: today, label: '۷ روز اخیر' };
  }
  if (preset === '30d') {
    return { preset: '30d', from: addDaysToJalali(today, -29), to: today, label: '۳۰ روز اخیر' };
  }
  if (preset === 'month') {
    const monthStart = `${today.slice(0, 7)}/01`;
    return { preset: 'month', from: monthStart, to: today, label: 'ماه جاری شمسی' };
  }
  if (preset === 'custom') {
    const f = normalizeCallDateIso(customFrom);
    const t = normalizeCallDateIso(customTo);
    return { preset: 'custom', from: f, to: t, label: 'بازه دلخواه' };
  }
  return { preset: 'all', from: '', to: '', label: 'همه زمان‌ها' };
}

function filterCallsByDateRange(calls, rangeSpec) {
  const from = rangeSpec?.from || '';
  const to = rangeSpec?.to || '';
  if (!from && !to) return [...calls];
  return calls.filter((c) => {
    if (!c.date) return !from && !to;
    if (from && c.date < from) return false;
    if (to && c.date > to) return false;
    return true;
  });
}

function classifyCallSeries(call) {
  if (call.direction === 'outbound') return 'outbound';
  if (call.missed) return 'missed';
  return 'answered';
}

/**
 * موتور کامل تحلیل تماس‌ها (فاز ۱):
 * - توزیع ساعتی ۰ تا ۲۳ + گروه «نامشخص» (جمع دقیقاً برابر کل تماس‌ها)
 * - توزیع روز هفته شنبه تا جمعه (شنبه اولین روز)
 * - تماس‌های از دست رفته با شمارش تکرار شماره و تشخیص تماس مجدد
 * - آمار به تفکیک اپراتور
 * - اثر تماس بر فروش: هیستوگرام فاصله آخرین تماس تا اولین سفارش (۰ تا ۳۰ روز)، نرخ تبدیل و جمع فروش
 */
function buildCallAnalyticsReport(allCalls, profiles = [], rangeSpec = { preset: '30d' }) {
  const resolvedRange =
    rangeSpec && (rangeSpec.from !== undefined || rangeSpec.to !== undefined)
      ? rangeSpec
      : resolveCallDateRange(rangeSpec?.preset || '30d', rangeSpec?.customFrom, rangeSpec?.customTo);
  const filteredCalls = filterCallsByDateRange(allCalls, resolvedRange);

  let inbound = 0;
  let outbound = 0;
  let answeredInbound = 0;
  let missedInbound = 0;
  let missedTotal = 0;
  let durationSum = 0;
  let durationCount = 0;

  // ۱. توزیع ساعتی (۰ تا ۲۳ + نامشخص)
  const hourlyBuckets = Array.from({ length: 24 }, (_, h) => ({
    key: `h_${h}`,
    hour: h,
    label: faNumber(h),
    fullLabel: `ساعت ${String(h).padStart(2, '0')}:۰۰ تا ${String(h).padStart(2, '0')}:۵۹`,
    answered: 0,
    missed: 0,
    outbound: 0,
    total: 0,
    calls: [],
  }));
  const unknownHourBucket = {
    key: 'h_unknown',
    hour: null,
    label: 'نامشخص',
    fullLabel: 'ساعت نامشخص',
    answered: 0,
    missed: 0,
    outbound: 0,
    total: 0,
    calls: [],
  };

  // ۲. توزیع روز هفته (۰=شنبه .. ۶=جمعه + نامشخص)
  const weekdayBuckets = PERSIAN_WEEKDAYS.map((name, idx) => ({
    key: `w_${idx}`,
    dayIdx: idx,
    label: name,
    fullLabel: name,
    answered: 0,
    missed: 0,
    outbound: 0,
    total: 0,
    calls: [],
  }));
  const unknownDayBucket = {
    key: 'w_unknown',
    dayIdx: null,
    label: 'نامشخص',
    fullLabel: 'تاریخ نامشخص',
    answered: 0,
    missed: 0,
    outbound: 0,
    total: 0,
    calls: [],
  };

  // ۴. به تفکیک اپراتور، موضوع و نتیجه
  const opMap = new Map();
  const topicMap = new Map();
  const resultMap = new Map();

  for (const c of filteredCalls) {
    const series = classifyCallSeries(c);
    if (c.direction === 'inbound') {
      inbound += 1;
      if (c.missed) missedInbound += 1;
      else answeredInbound += 1;
    } else {
      outbound += 1;
    }
    if (c.missed) missedTotal += 1;
    if (c.durationSec > 0) {
      durationSum += c.durationSec;
      durationCount += 1;
    }

    const hour = extractCallHour(c);
    const hBucket = hour !== null ? hourlyBuckets[hour] : unknownHourBucket;
    hBucket[series] += 1;
    hBucket.total += 1;
    hBucket.calls.push(c);

    const wIdx = jalaliDateToWeekdayIndex(c.date);
    const wBucket = wIdx !== null ? weekdayBuckets[wIdx] : unknownDayBucket;
    wBucket[series] += 1;
    wBucket.total += 1;
    wBucket.calls.push(c);

    const opName = c.operator || 'نامشخص';
    if (!opMap.has(opName)) {
      opMap.set(opName, {
        key: `op_${opName}`,
        operator: opName,
        total: 0,
        inbound: 0,
        outbound: 0,
        answered: 0,
        missed: 0,
        durationSum: 0,
        durationCount: 0,
        calls: [],
      });
    }
    const opEntry = opMap.get(opName);
    opEntry.total += 1;
    if (c.direction === 'inbound') opEntry.inbound += 1;
    else opEntry.outbound += 1;
    if (c.missed) opEntry.missed += 1;
    else if (c.direction === 'inbound') opEntry.answered += 1;
    if (c.durationSec > 0) {
      opEntry.durationSum += c.durationSec;
      opEntry.durationCount += 1;
    }
    opEntry.calls.push(c);

    const topic = c.topic || 'سایر';
    if (!topicMap.has(topic)) topicMap.set(topic, []);
    topicMap.get(topic).push(c);

    const res = c.result || 'سایر';
    if (!resultMap.has(res)) resultMap.set(res, []);
    resultMap.get(res).push(c);
  }

  const hourly = unknownHourBucket.total > 0 ? [...hourlyBuckets, unknownHourBucket] : hourlyBuckets;
  const weekdays = unknownDayBucket.total > 0 ? [...weekdayBuckets, unknownDayBucket] : weekdayBuckets;

  // ۳. لیست تماس‌های از دست رفته با شمارش تکرار همان شماره و وضعیت تماس مجدد
  const missedCountByPhone = new Map();
  for (const c of filteredCalls) {
    if (!c.missed) continue;
    const key = c.phone || c.displayPhone || c.id;
    missedCountByPhone.set(key, (missedCountByPhone.get(key) || 0) + 1);
  }

  const allCallsByPhone = new Map();
  for (const c of allCalls) {
    if (!c.phone) continue;
    if (!allCallsByPhone.has(c.phone)) allCallsByPhone.set(c.phone, []);
    allCallsByPhone.get(c.phone).push(c);
  }

  const missedCalls = filteredCalls
    .filter((c) => c.missed)
    .map((c) => {
      const key = c.phone || c.displayPhone || c.id;
      const stamp = callSortStamp(c);
      const phoneHistory = c.phone ? allCallsByPhone.get(c.phone) || [] : [];
      const callbackRec = phoneHistory.find(
        (other) =>
          other.id !== c.id &&
          callSortStamp(other) > stamp &&
          (other.direction === 'outbound' || !other.missed)
      );
      const wIdx = jalaliDateToWeekdayIndex(c.date);
      return {
        ...c,
        weekdayLabel: wIdx !== null ? PERSIAN_WEEKDAYS[wIdx] : 'نامشخص',
        repeatCount: missedCountByPhone.get(key) || 1,
        calledBack: Boolean(callbackRec),
        calledBackAt: callbackRec ? `${callbackRec.date}${callbackRec.time ? ` ${callbackRec.time}` : ''}` : '',
        calledBackBy: callbackRec?.operator || '',
      };
    });

  const operators = Array.from(opMap.values())
    .map((op) => ({
      ...op,
      avgDurationSec: op.durationCount > 0 ? Math.round(op.durationSum / op.durationCount) : 0,
      missedRate: op.inbound > 0 ? op.missed / op.inbound : op.total > 0 ? op.missed / op.total : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const topics = Array.from(topicMap.entries())
    .map(([label, list]) => ({ key: `topic_${label}`, label, count: list.length, calls: list }))
    .sort((a, b) => b.count - a.count);

  const results = Array.from(resultMap.entries())
    .map(([label, list]) => ({ key: `res_${label}`, label, count: list.length, calls: list }))
    .sort((a, b) => b.count - a.count);

  // ۵. اثر تماس‌ها بر فروش (هیستوگرام ۰ تا ۳۰ روز + نرخ تبدیل ۳۰ روزه + جمع فروش)
  const histogram = Array.from({ length: 31 }, (_, day) => ({
    key: `gap_${day}`,
    day,
    label: faNumber(day),
    fullLabel: day === 0 ? 'همان روز (۰ روز)' : `${faNumber(day)} روز بعد از تماس`,
    count: 0,
    revenue: 0,
    entries: [],
    calls: [],
  }));

  const profileByPhone = new Map();
  for (const p of profiles || []) {
    if (p?.phone) profileByPhone.set(p.phone, p);
  }

  const filteredCallsByPhone = new Map();
  for (const c of filteredCalls) {
    if (!c.phone) continue;
    if (!filteredCallsByPhone.has(c.phone)) filteredCallsByPhone.set(c.phone, []);
    filteredCallsByPhone.get(c.phone).push(c);
  }

  let convertedCustomersCount = 0;
  let attributedRevenue = 0;
  const convertedCustomers = [];

  for (const [phone, phoneCallsInRange] of filteredCallsByPhone.entries()) {
    const prof = profileByPhone.get(phone);
    if (!prof || !Array.isArray(prof.orders) || !prof.orders.length) continue;

    // سفارش‌های معتبر (غیرکنسل) مرتب‌شده از قدیمی به جدید
    const validOrders = prof.orders
      .filter((o) => o && o.status !== 'cancelled' && normalizeCallDateIso(o.date))
      .map((o) => ({ ...o, normDate: normalizeCallDateIso(o.date) }))
      .sort((a, b) => a.normDate.localeCompare(b.normDate));
    if (!validOrders.length) continue;

    const allCustomerCalls = (allCallsByPhone.get(phone) || phoneCallsInRange)
      .filter((c) => Boolean(c.date))
      .sort((a, b) => callSortStamp(a).localeCompare(callSortStamp(b)));

    const rangeCallDates = phoneCallsInRange.map((c) => c.date).filter(Boolean).sort();
    if (!rangeCallDates.length) continue;

    // یافتن اولین سفارش بعد از تماس‌های این بازه که حداکثر تا ۳۰ روز بعد ثبت شده باشد
    let firstConvertedOrder = null;
    let lastCallBeforeFirst = null;
    let firstGapDays = null;
    let customerAttributedSales = 0;
    let qualifyingOrderCount = 0;

    for (const ord of validOrders) {
      // آیا تماسی در بازه‌ی انتخاب‌شده قبل از این سفارش و در فاصله ۰..۳۰ روز وجود دارد؟
      const hasRangeCallWithin30 = rangeCallDates.some((cd) => {
        const diff = daysBetweenJalali(cd, ord.normDate);
        return diff !== null && diff >= 0 && diff <= 30;
      });
      if (!hasRangeCallWithin30) continue;

      const amt = orderAmountToman(ord);
      customerAttributedSales += amt;
      qualifyingOrderCount += 1;

      if (!firstConvertedOrder) {
        // آخرین تماس مشتری پیش از این اولین سفارش
        let latestCall = null;
        for (const cl of allCustomerCalls) {
          if (cl.date <= ord.normDate) latestCall = cl;
          else break;
        }
        if (latestCall) {
          const gap = daysBetweenJalali(latestCall.date, ord.normDate);
          if (gap !== null && gap >= 0 && gap <= 30) {
            firstConvertedOrder = ord;
            lastCallBeforeFirst = latestCall;
            firstGapDays = gap;
          }
        }
      }
    }

    if (firstConvertedOrder && lastCallBeforeFirst && firstGapDays !== null) {
      convertedCustomersCount += 1;
      attributedRevenue += customerAttributedSales;
      const bucket = histogram[firstGapDays];
      bucket.count += 1;
      bucket.revenue += customerAttributedSales;
      bucket.entries.push({
        phone,
        displayPhone: formatDisplayPhone(phone),
        name: prof.name || lastCallBeforeFirst.customerName,
        gapDays: firstGapDays,
        call: lastCallBeforeFirst,
        order: firstConvertedOrder,
        revenue: customerAttributedSales,
        orderCount: qualifyingOrderCount,
      });
      bucket.calls.push(lastCallBeforeFirst);

      convertedCustomers.push({
        phone,
        displayPhone: formatDisplayPhone(phone),
        name: prof.name || lastCallBeforeFirst.customerName,
        callCount: phoneCallsInRange.length,
        orderCount: qualifyingOrderCount,
        gapDays: firstGapDays,
        lastCallDate: lastCallBeforeFirst.date,
        firstOrderDate: firstConvertedOrder.normDate,
        revenue: customerAttributedSales,
        call: lastCallBeforeFirst,
      });
    }
  }

  convertedCustomers.sort((a, b) => b.revenue - a.revenue);
  const calledCustomersCount = filteredCallsByPhone.size;
  const conversionRate = calledCustomersCount > 0 ? convertedCustomersCount / calledCustomersCount : 0;

  return {
    range: resolvedRange,
    filteredCalls,
    kpis: {
      total: filteredCalls.length,
      inbound,
      outbound,
      answeredInbound,
      missedInbound,
      missedTotal,
      answerRate: inbound > 0 ? answeredInbound / inbound : null,
      avgDurationSec: durationCount > 0 ? Math.round(durationSum / durationCount) : 0,
      unknownTimeCount: unknownHourBucket.total,
    },
    hourly,
    weekdays,
    missedCalls,
    operators,
    topics,
    results,
    salesImpact: {
      calledCustomersCount,
      convertedCustomersCount,
      conversionRate,
      attributedRevenue,
      histogram,
      topCustomers: convertedCustomers,
    },
  };
}

/**
 * ساخت خط زمانی واحد فعالیت‌های مشتری (تماس‌ها، پیام‌ها، سفارش‌ها، یادداشت‌ها و ویرایش سفارش‌ها)
 * مرتب‌سازی از جدیدترین به قدیمی‌ترین با مشخص بودن زمان و شخص انجام‌دهنده
 */
function buildCustomerTimeline(profile, appState) {
  if (!profile) return [];
  const items = [];
  const canon = toCanonicalPhone(profile.phone);

  const epochOrd = jalaliToOrdinalDays('1348/10/11') || 492341;
  const dateToTs = (jalaliDate, timeStr = '') => {
    const ord = jalaliToOrdinalDays(jalaliDate);
    if (ord === null) return 0;
    const baseMs = (ord - epochOrd) * 86400000;
    const tm = String(timeStr || '').match(/(\d{1,2}):(\d{2})/);
    if (tm) return baseMs + (Number(tm[1]) * 3600 + Number(tm[2]) * 60) * 1000;
    return baseMs;
  };

  // ۱. تماس‌های ثبت‌شده و خط تلفن (PBX)
  const seenCallIds = new Set();
  for (const c of profile.calls || []) {
    seenCallIds.add(c.id);
    items.push({
      id: `tl_call_${c.id || items.length}`,
      type: 'call',
      typeLabel: 'تماس',
      icon: c.direction === 'inbound' ? '📲' : '📞',
      tone: c.missed || c.result === 'بی‌پاسخ' ? 'bad' : 'info',
      ts: Number(c.ts) || dateToTs(c.date, c.time),
      date: c.date || '',
      time: c.time || '',
      actor: c.operator || 'اپراتور',
      title: `${c.direction === 'inbound' ? 'تماس ورودی' : 'تماس خروجی'} · ${c.topic || 'تماس'} (${c.result || 'ثبت‌شده'})`,
      detail: c.summary || (c.durationSec ? `مدت مکالمه: ${formatDurationPersian(c.durationSec)}` : ''),
    });
  }
  for (const x of profile.pbxCalls || []) {
    if (x.id && seenCallIds.has(x.id)) continue;
    items.push({
      id: `tl_pbx_${x.id || items.length}`,
      type: 'call',
      typeLabel: 'تماس',
      icon: '☎️',
      tone: x.missed ? 'bad' : 'info',
      ts: Number(x.ts) || dateToTs(x.date, x.time),
      date: x.date || '',
      time: x.time || '',
      actor: x.extName || 'خط تلفن',
      title: `${x.direction === 'inbound' ? 'ورودی خط تلفن' : 'خروجی خط تلفن'} · ${x.missed ? 'بی‌پاسخ' : 'پاسخ داده‌شد'}`,
      detail: x.durationSec ? `مدت مکالمه: ${formatDurationPersian(x.durationSec)}` : '',
    });
  }

  // ۲. سفارش‌ها و ویرایش‌های ثبت‌شده روی هر سفارش
  const orderCodes = new Set();
  for (const o of profile.orders || []) {
    const codeStr = String(o.stableCode || o.code || '');
    if (codeStr) orderCodes.add(codeStr);
    items.push({
      id: `tl_ord_${o.id}`,
      type: 'order',
      typeLabel: 'سفارش',
      icon: '🛍️',
      tone: o.om?.cancelled ? 'bad' : 'ok',
      ts: Number(o.createdAt) || dateToTs(o.date),
      date: o.date || '',
      time: '',
      actor: o.seller || 'سیستم',
      title: `سفارش #${faNumber(codeStr || o.id)} · ${o.product || 'محصول'}`,
      detail: `${o.color || '—'} / سایز ${o.size || '—'} · وضعیت: ${o.status || '—'}${o.barcode ? ` · بارکد: ${o.barcode}` : ''}`,
    });

    if (o.barcodeNotifiedAt) {
      const dt = new Date(o.barcodeNotifiedAt);
      items.push({
        id: `tl_bcn_${o.id}`,
        type: 'message',
        typeLabel: 'پیام',
        icon: '📦',
        tone: 'ok',
        ts: Number(o.barcodeNotifiedAt) || 0,
        date: toJalaliISO(dt),
        time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
        actor: o.barcodeNotifiedBy || 'اپراتور',
        title: `اطلاع‌رسانی بارکد سفارش #${faNumber(codeStr || o.id)}`,
        detail: o.parcel?.barcode || o.barcode || '',
      });
    }

    for (let i = 0; i < (o.history || []).length; i += 1) {
      const h = o.history[i];
      if (!h) continue;
      const dt = new Date(h.at || Date.now());
      items.push({
        id: `tl_oh_${o.id}_${i}`,
        type: 'edit',
        typeLabel: 'ویرایش',
        icon: '✏️',
        tone: 'gold',
        ts: Number(h.at) || 0,
        date: h.date || toJalaliISO(dt),
        time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
        actor: h.by || 'کاربر',
        title: `ویرایش سفارش #${faNumber(codeStr || o.id)} · ${h.field || 'تغییر'}`,
        detail:
          h.from !== undefined || h.to !== undefined
            ? `از «${String(h.from ?? '—')}» به «${String(h.to ?? '—')}»`
            : String(h.note || ''),
      });
    }
  }

  // ۳. پیام‌ها و پیامک‌های ارسالی ثبت‌شده در messageLog
  for (const m of appState?.messageLog || []) {
    if (!m || toCanonicalPhone(m.phone) !== canon) continue;
    const dt = new Date(m.at || Date.now());
    items.push({
      id: `tl_msg_${m.id || items.length}`,
      type: 'message',
      typeLabel: 'پیام',
      icon: '💬',
      tone: 'ok',
      ts: Number(m.at) || 0,
      date: m.date || toJalaliISO(dt),
      time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
      actor: m.by || 'اپراتور',
      title: `ارسال پیام (${m.channel || 'پیام‌رسان'})${m.kind ? ` · ${m.kind}` : ''}`,
      detail: cleanText(m.text || '', 220),
    });
  }

  // ۴. یادداشت‌ها
  if (profile.note) {
    items.push({
      id: `tl_note_main_${canon}`,
      type: 'note',
      typeLabel: 'یادداشت',
      icon: '📝',
      tone: 'muted',
      ts: dateToTs(profile.lastOrderDate || toJalaliISO()) - 1000,
      date: profile.lastOrderDate || '',
      time: '',
      actor: 'پروفایل',
      title: 'یادداشت اصلی پروفایل',
      detail: profile.note,
    });
  }
  if (profile.feedback) {
    items.push({
      id: `tl_fb_${canon}`,
      type: 'note',
      typeLabel: 'یادداشت',
      icon: '💭',
      tone: 'warn',
      ts: dateToTs(profile.lastOrderDate || toJalaliISO()) - 2000,
      date: profile.lastOrderDate || '',
      time: '',
      actor: profile.name || 'مشتری',
      title: 'پیشنهاد و انتقاد مشتری',
      detail: profile.feedback,
    });
  }
  for (let i = 0; i < (profile.expertNotes || []).length; i += 1) {
    const n = profile.expertNotes[i];
    if (!n?.text) continue;
    items.push({
      id: `tl_en_${canon}_${i}`,
      type: 'note',
      typeLabel: 'یادداشت',
      icon: '🗒️',
      tone: 'info',
      ts: Number(n.at) || dateToTs(n.date || ''),
      date: n.date || '',
      time: '',
      actor: n.by || n.operator || 'کارشناس',
      title: 'یادداشت کارشناس',
      detail: n.text,
    });
  }

  // ۵. رویدادهای ممیزی مرتبط با کد سفارش‌های این مشتری
  if (orderCodes.size > 0 && Array.isArray(appState?.auditLog)) {
    for (const a of appState.auditLog) {
      if (!a?.action) continue;
      const act = String(a.action);
      let matched = false;
      for (const c of orderCodes) {
        if (act.includes(`#${c}`)) {
          matched = true;
          break;
        }
      }
      if (!matched) continue;
      const dt = new Date(a.at || Date.now());
      items.push({
        id: `tl_aud_${a.id || items.length}`,
        type: 'edit',
        typeLabel: 'ویرایش',
        icon: '🛡️',
        tone: 'muted',
        ts: Number(a.at) || 0,
        date: toJalaliISO(dt),
        time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
        actor: a.actor || 'سیستم',
        title: 'رویداد ثبت‌شده در ممیزی',
        detail: act,
      });
    }
  }

  return items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

export {
  toCanonicalPhone,
  formatDisplayPhone,
  parseBirthdayInput,
  jalaliToOrdinalDays,
  daysBetweenJalali,
  addDaysToJalali,
  orderAmountToman,
  detectPaymentMethod,
  detectColorAndSize,
  normalizeSupplierName,
  splitTasteValues,
  buildAllCustomerProfiles,
  buildDailyCallQueue,
  buildCustomerTimeline,
  collectTasteAnalytics,
  exportCrm18Csv,
  downloadCrmEmptyTemplate,
  mapRowsToCrmImport,
  commitCrmImport,
  PERSIAN_WEEKDAYS,
  jalaliDateToWeekdayIndex,
  extractCallHour,
  formatDurationPersian,
  collectUnifiedCalls,
  resolveCallDateRange,
  filterCallsByDateRange,
  buildCallAnalyticsReport,
  CRM_KEYS,
  SOURCE_FLAGS,
  CALL_TOPICS,
  CALL_RESULTS,
  OM_PAYMENT_LABELS,
  TASTE_FIELDS,
  crmRepo,
};
