/**
 * موتور هسته حسابداری «امپراطور چرم» (Pure Zero-DOM Core + Persistent Repository)
 *
 * ماژول‌های داخلی خالص (Pure):
 * - Money       : اعداد صحیح تومان، بیس‌پوینت (۲٫۵٪ = ۲۵۰)، گردکردن مرکزی بدون خطای جمع
 * - Dates       : اعتبارسنجی تاریخ شمسی (ماه ۱-۱۲، روز مطابق طول ماه)، شمارش عددی ماه‌ها و نسبت روزانه
 * - Validator   : اعتبارسنجی مبلغ، درصد، تصویر base64 ایمن، ۴ رقم آخر کارت
 * - Calc        : فرمول دقیق سود سفارش، مرجوعی/تعویض/کنسلی/بیعانه، تکرار هزینه، پورسانت، سربه‌سر و پیش‌بینی
 * - Ledger      : سند خودکار و دستی دوطرفه (تراز اجباری)، ترازنامه آزمایشی و گردش حساب
 * - Reports     : سودآوری به تفکیک فروشنده/دسته/تأمین‌کننده/پرداخت/شهر/محصول/رنگ و سایز، سن مطالبات، LTV
 * - BackupCrypto: بکاپ JSON نسخه‌دار با امضای SHA-256 و رمزنگاری اختیاری AES-GCM
 * - accRepo     : مخزن با UUID، قفل دوره، حذف نرم + سطل بازیافت، همزمانی نسخه‌ای، لاگ ممیزی فقط‌افزودنی و Undo
 */

import { cleanText, safeJsonParse, sanitizeCsvCell, sha256Hex, hasPermission } from './security.js';
import { toLatinDigits, faNumber, toJalaliISO, normalizePersian, jalaliToGregorian } from './jalali.js';
import { crmRepo, orderAmountToman, detectPaymentMethod, detectColorAndSize, normalizeSupplierName, daysBetweenJalali, toCanonicalPhone, formatDisplayPhone } from './crmEngine.js';

const ACC_STORAGE_KEY = 'emperor_acc_v5';
const MAX_SAFE_TOMAN = 50_000_000_000; // سقف منطقی ۵۰ میلیارد تومان برای هر ردیف
const MAX_RECEIPT_BYTES = 1_500_000; // ۱.۵ مگابایت

/* ============================================================================
 * ۱. ثابت‌ها و دسته‌بندی‌ها
 * ============================================================================ */

const PAYMENT_METHOD_KEYS = Object.freeze([
  { key: 'cash', label: 'نقد / کارت / پوز' },
  { key: 'snap', label: 'اسنپ‌پی' },
  { key: 'digi', label: 'دیجی‌پی' },
  { key: 'torob', label: 'ترب‌پی' },
  { key: 'other', label: 'سایر' },
]);

const INSTALLMENT_PLATFORMS = Object.freeze(['snap', 'digi', 'torob']);

const EXPENSE_CATEGORIES = Object.freeze([
  { key: 'pack', label: 'بسته‌بندی', icon: '📦' },
  { key: 'gift', label: 'هدیه', icon: '🎁' },
  { key: 'transport', label: 'حمل و پیک', icon: '🚚' },
  { key: 'ads', label: 'تبلیغ و بازاریابی', icon: '📣' },
  { key: 'pay', label: 'حقوق و دستمزد پرسنل', icon: '👥' },
  { key: 'rent', label: 'اجاره و قبوض', icon: '🏢' },
  { key: 'internet', label: 'اینترنت، نرم‌افزار و سرور', icon: '🌐' },
  { key: 'photo', label: 'عکاسی، مدل و تولید محتوا', icon: '📸' },
  { key: 'bankfee', label: 'کارمزد بانکی و شاپرک', icon: '🏦' },
  { key: 'repair', label: 'تعمیرات و نگهداری', icon: '🛠️' },
  { key: 'consulting', label: 'حسابداری، حقوقی و مشاوره', icon: '⚖️' },
  { key: 'oth', label: 'سایر', icon: '🧾' },
]);

const RETURN_REASONS = Object.freeze([
  'نامناسب بودن سایز',
  'عدم تطابق رنگ با انتظار',
  'ایراد کیفی یا دوخت',
  'انصراف مشتری',
  'تأخیر در ارسال',
  'آسیب در حمل‌ونقل',
  'سایر دلایل',
]);

const CHART_OF_ACCOUNTS = Object.freeze([
  { code: '101', key: 'cash', label: 'صندوق نقدی', type: 'asset' },
  { code: '102', key: 'bank', label: 'حساب‌های بانکی', type: 'asset' },
  { code: '103', key: 'receivable_platform', label: 'مطالبات پلتفرم‌های اقساطی', type: 'asset' },
  { code: '104', key: 'inventory', label: 'موجودی کالا', type: 'asset' },
  { code: '105', key: 'cheque_in', label: 'اسناد دریافتنی (چک‌ها)', type: 'asset' },
  { code: '201', key: 'payable_supplier', label: 'بدهی به تأمین‌کنندگان', type: 'liability' },
  { code: '202', key: 'deposits', label: 'پیش‌دریافت و بیعانه مشتریان', type: 'liability' },
  { code: '203', key: 'cheque_out', label: 'اسناد پرداختنی (چک‌ها)', type: 'liability' },
  { code: '301', key: 'equity', label: 'سرمایه مالک', type: 'equity' },
  { code: '302', key: 'drawings', label: 'برداشت شخصی مالک', type: 'equity' },
  { code: '401', key: 'sales', label: 'درآمد فروش کالا', type: 'revenue' },
  { code: '402', key: 'returns', label: 'برگشت از فروش و تعویض', type: 'contra_revenue' },
  { code: '501', key: 'cogs', label: 'بهای تمام‌شده کالای فروش‌رفته', type: 'expense' },
  { code: '502', key: 'commission', label: 'هزینه کمیسیون پلتفرم‌ها و درگاه', type: 'expense' },
  { code: '503', key: 'tax', label: 'مالیات و ارزش افزوده', type: 'expense' },
  { code: '504', key: 'opex', label: 'هزینه‌های عملیاتی و متفرقه', type: 'expense' },
]);

const PRODUCT_CATEGORIES = Object.freeze([
  { key: 'کیف پول', rx: /کیف\s*پول|جاکارتی/ },
  { key: 'کیف', rx: /کیف|کوله|دوشی|اداری/ },
  { key: 'کمربند', rx: /کمربند/ },
  { key: 'بوت', rx: /بوت|نیم[\s‌]*بوت|چکمه/ },
  { key: 'کتونی', rx: /کتونی|اسنیکر|ورزشی/ },
  { key: 'صندل', rx: /صندل|دمپایی/ },
  { key: 'کفش', rx: /کفش|لوفر|دربی|آکسفورد|کالج|مجلسی/ },
]);

function detectProductCategory(productName) {
  const norm = normalizePersian(productName || '');
  for (const cat of PRODUCT_CATEGORIES) {
    if (cat.rx.test(norm)) return cat.key;
  }
  return 'سایر محصولات';
}

function newUuid() {
  if (globalThis.crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback RFC4122-v4 using getRandomValues
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ============================================================================
 * ۲. ماژول خالص پول و بیس‌پوینت (Money)
 * ============================================================================ */

const Money = Object.freeze({
  /** گردکردن مرکزی عدد صحیح تومان (نصف به بالا برای اعداد مثبت) */
  roundMoney(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n);
  },

  /** تبدیل ورودی کاربر (ارقام فارسی/عربی + جداکننده هزارگان) به عدد صحیح تومان */
  parseToman(raw, { allowNegative = false, max = MAX_SAFE_TOMAN } = {}) {
    if (raw === '' || raw === null || raw === undefined) return { ok: true, value: 0 };
    const latin = toLatinDigits(String(raw)).replace(/[,٬،\s_]/g, '').trim();
    if (!latin) return { ok: true, value: 0 };
    if (!/^-?\d+(\.\d+)?$/.test(latin)) {
      return { ok: false, error: 'مبلغ باید یک عدد معتبر باشد.' };
    }
    const num = Math.round(Number(latin));
    if (!Number.isSafeInteger(num)) {
      return { ok: false, error: 'مبلغ خارج از محدوده مجاز است.' };
    }
    if (!allowNegative && num < 0) {
      return { ok: false, error: 'مبلغ نمی‌تواند منفی باشد.' };
    }
    if (Math.abs(num) > max) {
      return { ok: false, error: 'مبلغ از سقف منطقی مجاز بیشتر است.' };
    }
    return { ok: true, value: num };
  },

  /** تبدیل درصد (مثلاً 2.5) به بیس‌پوینت عدد صحیح (250) */
  pctToBp(rawPct) {
    const latin = toLatinDigits(String(rawPct ?? '0')).replace(/[,٬،%\s]/g, '').trim();
    if (!latin) return { ok: true, value: 0 };
    const num = Number(latin);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      return { ok: false, error: 'درصد باید بین ۰ تا ۱۰۰ باشد.' };
    }
    return { ok: true, value: Math.round(num * 100) };
  },

  bpToPct(bp) {
    return (Number(bp) || 0) / 100;
  },

  /** اعمال بیس‌پوینت (۱۰۰۰۰ = ۱۰۰٪) با گردکردن مرکزی صحیح */
  applyBp(tomanInt, bp) {
    const base = Math.trunc(Number(tomanInt) || 0);
    const rate = Math.trunc(Number(bp) || 0);
    if (base === 0 || rate === 0) return 0;
    return Money.roundMoney((base * rate) / 10000);
  },

  /** نمایش مبلغ تومان فارسی (با پشتیبانی حالت نمایش عمومی 🙈) */
  format(tomanInt, { masked = false, unit = true, approx = false } = {}) {
    if (masked) return '••••••';
    const n = Money.roundMoney(tomanInt);
    const sign = n < 0 ? '−' : '';
    const absStr = Math.abs(n).toLocaleString('en-US');
    const prefix = approx ? '≈ ' : '';
    return `${prefix}${sign}${faNumber(absStr)}${unit ? ' تومان' : ''}`;
  },

  formatPctFromBp(bp) {
    const pct = Money.bpToPct(bp);
    const str = Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
    return `${faNumber(str)}٪`;
  },
});

/* ============================================================================
 * ۳. ماژول خالص تاریخ شمسی (Dates)
 * ============================================================================ */

const Dates = Object.freeze({
  isJalaliLeap(jy) {
    const r = ((Number(jy) % 33) + 33) % 33;
    return [1, 5, 9, 13, 17, 22, 26, 30].includes(r);
  },

  daysInMonth(jy, jm) {
    if (jm < 1 || jm > 12) return 0;
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    return Dates.isJalaliLeap(jy) ? 30 : 29;
  },

  /** اعتبارسنجی دقیق تاریخ شمسی YYYY/MM/DD */
  parseJalali(raw) {
    const s = toLatinDigits(String(raw || '')).trim().replace(/-/g, '/');
    const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y < 1300 || y > 1500 || mo < 1 || mo > 12) return null;
    const maxD = Dates.daysInMonth(y, mo);
    if (d < 1 || d > maxD) return null;
    const iso = `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
    return { y, m: mo, d, ym: `${y}/${String(mo).padStart(2, '0')}`, iso };
  },

  isValidJalaliDate(raw) {
    return Dates.parseJalali(raw) !== null;
  },

  /** تبدیل YYYY/MM به عدد صحیح برای مقایسه دقیق ریاضی (نه رشته‌ای!) */
  ymToInt(ym) {
    const s = toLatinDigits(String(ym || '')).trim().replace(/-/g, '/');
    const m = s.match(/^(\d{4})\/(\d{1,2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    return y * 12 + (mo - 1);
  },

  intToYm(n) {
    const y = Math.floor(n / 12);
    const mo = (n % 12) + 1;
    return `${y}/${String(mo).padStart(2, '0')}`;
  },

  compareYM(a, b) {
    const ia = Dates.ymToInt(a);
    const ib = Dates.ymToInt(b);
    if (ia === null || ib === null) return 0;
    return ia - ib;
  },

  monthsBetweenYM(startYm, endYm) {
    const a = Dates.ymToInt(startYm);
    const b = Dates.ymToInt(endYm);
    if (a === null || b === null) return null;
    return b - a;
  },

  shiftYM(ym, deltaMonths) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return ym;
    return Dates.intToYm(idx + deltaMonths);
  },

  monthStart(ym) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return '';
    return `${Dates.intToYm(idx)}/01`;
  },

  monthEnd(ym) {
    const idx = Dates.ymToInt(ym);
    if (idx === null) return '';
    const norm = Dates.intToYm(idx);
    const [y, m] = norm.split('/').map(Number);
    return `${norm}/${String(Dates.daysInMonth(y, m)).padStart(2, '0')}`;
  },

  /** تبدیل تاریخ شمسی به شماره روز مطلق میلادی جهت محاسبه دقیق روزهای بازه */
  toEpochDay(isoJalali) {
    const p = Dates.parseJalali(isoJalali);
    if (!p) return null;
    const [gy, gm, gd] = jalaliToGregorian(p.y, p.m, p.d);
    return Math.floor(Date.UTC(gy, gm - 1, gd) / 86400000);
  },

  isDateInRange(dateIso, startIso, endIso) {
    const d = Dates.toEpochDay(dateIso);
    if (d === null) return false;
    const s = startIso ? Dates.toEpochDay(startIso) : null;
    const e = endIso ? Dates.toEpochDay(endIso) : null;
    if (s !== null && d < s) return false;
    if (e !== null && d > e) return false;
    return true;
  },

  /** محاسبه تعداد روز همپوشانی یک ماه شمسی با بازه [startIso, endIso] */
  overlapDaysInMonth(ym, startIso, endIso) {
    const ms = Dates.toEpochDay(Dates.monthStart(ym));
    const me = Dates.toEpochDay(Dates.monthEnd(ym));
    const rs = Dates.toEpochDay(startIso);
    const re = Dates.toEpochDay(endIso);
    if (ms === null || me === null || rs === null || re === null) return { overlap: 0, totalDays: 30 };
    const totalDays = me - ms + 1;
    const from = Math.max(ms, rs);
    const to = Math.min(me, re);
    return { overlap: to >= from ? to - from + 1 : 0, totalDays };
  },

  listMonthsBetween(startIso, endIso) {
    const ps = Dates.parseJalali(startIso);
    const pe = Dates.parseJalali(endIso);
    if (!ps || !pe) return [];
    const a = Dates.ymToInt(ps.ym);
    const b = Dates.ymToInt(pe.ym);
    if (a === null || b === null || b < a) return [];
    const out = [];
    for (let i = a; i <= b; i += 1) out.push(Dates.intToYm(i));
    return out;
  },
});

/* ============================================================================
 * ۴. ماژول اعتبارسنجی امنیتی (Validator)
 * ============================================================================ */

const Validator = Object.freeze({
  validateReceiptDataUrl(dataUrl) {
    if (!dataUrl) return { ok: true, value: '' };
    const s = String(dataUrl).trim();
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) {
      return { ok: false, error: 'فقط تصویر JPG، PNG یا WebP معتبر مجاز است.' };
    }
    const approxBytes = Math.floor((s.length * 3) / 4);
    if (approxBytes > MAX_RECEIPT_BYTES) {
      return { ok: false, error: 'حجم تصویر رسید بیش از حد مجاز (۱.۵ مگابایت) است.' };
    }
    return { ok: true, value: s };
  },

  /** استخراج ایمن فقط ۴ رقم آخر کارت (هرگز شماره ۱۶ رقمی کامل ذخیره نمی‌شود) */
  extractLast4Card(raw) {
    const digits = toLatinDigits(String(raw || '')).replace(/\D/g, '');
    if (!digits) return '';
    return digits.slice(-4);
  },

  normalizePayMethod(rawPay) {
    const p = String(rawPay || '').toLowerCase().trim();
    if (p === 'snap' || p === 'snappay') return 'snap';
    if (p === 'digi' || p === 'digipay') return 'digi';
    if (p === 'torob' || p === 'torobpay') return 'torob';
    if (p === 'cash' || p === 'card' || p === 'gateway' || p === 'deposit') return 'cash';
    if (p === 'other') return 'other';
    const detected = detectPaymentMethod(rawPay, 'cash');
    if (detected === 'snappay') return 'snap';
    if (detected === 'digipay') return 'digi';
    if (detected === 'torobpay') return 'torob';
    if (detected === 'cash') return 'cash';
    return 'other';
  },
});

/* ============================================================================
 * ۵. تنظیمات و داده‌های پایه حسابداری
 * ============================================================================ */

function createDefaultSettings() {
  return {
    v: 5,
    fyStart: '01/01',
    pct: {
      snap: 600,   // ۶٪
      digi: 550,   // ۵.۵٪
      torob: 400,  // ۴٪
      cash: 100,   // ۱٪ کارمزد درگاه/پوز
      other: 0,
      vat: 0,      // ارزش افزوده جداگانه (اختیاری)
      tax: 0,      // مالیات حدودی
    },
    taxOn: 'profit',         // 'sales' | 'profit'
    bpApprox: 0,             // بیس‌پوینت بهای خرید تقریبی (۰ = خودکار از سفارش‌های کامل ≥۱۰)
    eShip: 135000,           // ارسال + بسته‌بندی تقریبی هر سفارش (تومان)
    commission: {
      defaultBp: 500,        // ۵٪
      floor: 0,
      cap: 0,                // ۰ = بدون سقف
      bySeller: {},          // { 'فرشته': 600, 'بنفشه': 500 }
    },
    commissionOn: 'sales',   // 'sales' | 'profit'
    minMarginBp: 1800,       // حداقل حاشیه سود مجاز ۱۸٪ برای هشدار
    returnRateWarnBp: 1000,  // آستانه هشدار نرخ مرجوعی ۱۰٪
    idleLockMinutes: 15,     // قفل خودکار بی‌کاری بخش حسابداری (۰ = خاموش)
    categoryBudgets: {
      ads: 8000000,
      pay: 18000000,
      rent: 12000000,
      pack: 4000000,
    },
  };
}

function createSeedAccountingData() {
  const today = toJalaliISO();
  const curYm = today.slice(0, 7);
  const prevYm = Dates.shiftYM(curYm, -1);

  return {
    schemaVersion: 5,
    settings: createDefaultSettings(),
    orderFin: {
      ord_1000: {
        orderId: 'ord_1000',
        buy: 1600000,
        ship: 75000,
        pack: 40000,
        other: 0,
        supplierId: 'sup_central',
        buyDate: `${prevYm}/10`,
        supplierPaid: true,
        settleStatus: 'settled',
        settledAmount: 2950000,
        settledAt: `${prevYm}/12`,
        realFee: 29500,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 86400000 * 50,
        updatedBy: 'سیستم',
      },
      ord_1001: {
        orderId: 'ord_1001',
        buy: 2650000,
        ship: 85000,
        pack: 45000,
        other: 0,
        supplierId: 'sup_central',
        buyDate: today,
        supplierPaid: true,
        settleStatus: 'settled',
        settledAmount: 4850000,
        settledAt: today,
        realFee: 48500,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 86400000,
        updatedBy: 'سیستم',
      },
      ord_1002: {
        orderId: 'ord_1002',
        buy: 2100000,
        ship: 90000,
        pack: 50000,
        other: 0,
        supplierId: 'sup_tabriz',
        buyDate: today,
        supplierPaid: false,
        settleStatus: 'pending',
        settledAmount: 0,
        settledAt: '',
        realFee: 0,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 3600000 * 6,
        updatedBy: 'سیستم',
      },
      ord_1003: {
        orderId: 'ord_1003',
        buy: 0, // عمداً ناقص برای نمایش هشدار تکمیل قیمت خرید
        ship: 0,
        pack: 0,
        other: 0,
        supplierId: 'sup_mashhad',
        buyDate: today,
        supplierPaid: false,
        settleStatus: 'pending',
        settledAmount: 0,
        settledAt: '',
        realFee: 0,
        returnReason: '',
        version: 1,
        updatedAt: Date.now() - 3600000 * 2,
        updatedBy: 'سیستم',
      },
    },
    expenses: [
      {
        id: newUuid(),
        type: 'pack',
        amount: 1200000,
        date: `${curYm}/02`,
        note: 'خرید جعبه کادویی چرم و ساک دستی ماهانه',
        payMethod: 'cash',
        accountId: 'acc_bank_main',
        receiptImg: '',
        recur: { every: 'monthly', until: '', skip: [] },
        deletedAt: null,
        version: 1,
        updatedAt: Date.now() - 86400000 * 5,
        updatedBy: 'سیستم',
      },
      {
        id: newUuid(),
        type: 'ads',
        amount: 2400000,
        date: `${curYm}/05`,
        note: 'کمپین تبلیغات اینستاگرام فصل پاییز',
        payMethod: 'cash',
        accountId: 'acc_bank_main',
        receiptImg: '',
        recur: { every: 'none', until: '', skip: [] },
        deletedAt: null,
        version: 1,
        updatedAt: Date.now() - 86400000 * 3,
        updatedBy: 'سیستم',
      },
    ],
    suppliers: [
      { id: 'sup_central', name: 'کارگاه مرکزی', phone: '09121110001', openingBalance: 0, deletedAt: null, version: 1 },
      { id: 'sup_tabriz', name: 'تأمین تبریز', phone: '09141110002', openingBalance: 3500000, deletedAt: null, version: 1 },
      { id: 'sup_mashhad', name: 'تأمین مشهد', phone: '09151110003', openingBalance: 1800000, deletedAt: null, version: 1 },
    ],
    accounts: [
      { id: 'acc_cash', name: 'صندوق نقدی فروشگاه', kind: 'cash', last4: '', openingBalance: 4500000, reconciledBalance: null, reconciledAt: '' },
      { id: 'acc_bank_main', name: 'کارت اصلی فروش (ملت)', kind: 'bank', last4: '4821', openingBalance: 24000000, reconciledBalance: null, reconciledAt: '' },
      { id: 'acc_wallet_snap', name: 'کیف پول اسنپ‌پی', kind: 'wallet', last4: '', openingBalance: 0, reconciledBalance: null, reconciledAt: '' },
    ],
    payments: [], // { id, kind:'supplier|owner_draw|owner_invest|transfer|petty', from, to, supplierId, amount, date, method, note, allocations:[{orderId,amount}], deletedAt, version }
    cheques: [
      {
        id: newUuid(),
        dir: 'out',
        no: '458912',
        bank: 'ملت',
        amount: 4200000,
        due: `${curYm}/28`,
        status: 'pending', // pending | cleared | bounced
        partyName: 'تأمین تبریز',
        note: 'چک تسویه سفارش‌های چرم فلوتر',
        deletedAt: null,
        version: 1,
      },
    ],
    journal: [], // سندهای دستی (سندهای خودکار در لحظه تولید می‌شوند)
    inventory: [
      { id: 'inv_1', sku: 'DRB-BRN-42', name: 'کفش دربی چرم گاوی', color: 'قهوه‌ای شکلاتی', size: '42', qty: 6, avgCost: 2650000, minQty: 3, lastMovedDate: today, version: 1 },
      { id: 'inv_2', sku: 'BAG-HNY-OS', name: 'کیف دوشی چرم فلوتر', color: 'عسلی', size: 'تک‌سایز', qty: 2, avgCost: 2100000, minQty: 3, lastMovedDate: today, version: 1 },
      { id: 'inv_3', sku: 'BOT-BLK-43', name: 'نیم‌بوت هورس واکسی', color: 'مشکی', size: '43', qty: 4, avgCost: 3500000, minQty: 2, lastMovedDate: `${prevYm}/05`, version: 1 },
    ],
    periods: {}, // { '1405/08': { key:'1405/08', closedAt, closedBy, reopenReason } }
    audit: [
      {
        id: newUuid(),
        at: Date.now(),
        by: 'سیستم',
        action: 'init',
        entity: 'accounting',
        entityId: 'v5',
        before: null,
        after: { version: 5 },
      },
    ],
  };
}

/* ============================================================================
 * ۶. ماژول محاسبات خالص حسابداری (Calc)
 * ============================================================================ */

const Calc = Object.freeze({
  /** محاسبه خودکار نسبت بهای خرید تقریبی (بیس‌پوینت) از سفارش‌های کامل (حداقل ۱۰ سفارش) */
  computeAutoApproxBuyBp(orders, orderFinMap, omMap) {
    let salesSum = 0;
    let buySum = 0;
    let count = 0;
    for (const o of orders) {
      if (o.archived) continue;
      const om = omMap?.[o.id] || {};
      if (om.cancelled || o.status === 'cancelled' || om.depositOnly) continue;
      const fin = orderFinMap?.[o.id];
      const buy = Money.roundMoney(fin?.buy ?? o.accounting?.buyCost ?? 0);
      const gross = orderAmountToman(o);
      if (buy > 0 && gross > 0) {
        salesSum += gross;
        buySum += buy;
        count += 1;
      }
    }
    if (count < 10 || salesSum <= 0) return 5500; // پیش‌فرض ۵۵٪ وقتی کمتر از ۱۰ سفارش کامل داریم
    return Math.min(9500, Math.max(1000, Math.round((buySum / salesSum) * 10000)));
  },

  /**
   * فرمول دقیق سود یک سفارش (مطابق بخش ۴-۳)
   * تمام خروجی‌ها عدد صحیح تومان هستند تا مجموع ردیف‌ها دقیقاً برابر سود کل باشد.
   */
  calculateOrderFinancial(order, settings, orderFin, om = {}, autoApproxBp = 5500) {
    const gross = Money.roundMoney(orderAmountToman(order));
    const cancelled = Boolean(om.cancelled || order.status === 'cancelled' || order.status === 'canceled');
    const depositOnly = Boolean(om.depositOnly);
    const payKey = Validator.normalizePayMethod(om.payment || order.paymentMethod);

    // مرجوعی یا تعویض دقیقاً طبق بخش ۴-۳
    let returnAmount = 0;
    if (!cancelled) {
      if (om.type === 'return') {
        returnAmount = Money.roundMoney(Number(om.returnAmount) > 0 ? om.returnAmount : gross);
      } else if (om.type === 'exchange') {
        const oldVal = Money.roundMoney(Number(om.returnAmount) > 0 ? om.returnAmount : gross);
        const newVal = Money.roundMoney(Number(om.newPrice) || 0);
        returnAmount = oldVal - newVal;
      }
    }

    const depositToman = Money.roundMoney(
      Number(order.depositRial) > 0 ? Number(order.depositRial) / 10 : Number(order.deposit) || 0
    );

    if (cancelled) {
      return {
        orderId: order.id,
        order,
        payKey,
        cancelled: true,
        depositOnly: false,
        missingBuy: false,
        isEstimated: false,
        gross: 0,
        cancelledGross: gross,
        returnAmount: 0,
        netSales: 0,
        depositToman: 0,
        remainingDeposit: 0,
        commission: 0,
        buy: 0,
        ship: 0,
        pack: 0,
        other: 0,
        prevCost: 0,
        totalCosts: 0,
        vat: 0,
        tax: 0,
        profit: 0,
        marginBp: 0,
        fin: orderFin || null,
        om,
      };
    }

    if (depositOnly) {
      return {
        orderId: order.id,
        order,
        payKey,
        cancelled: false,
        depositOnly: true,
        missingBuy: false,
        isEstimated: false,
        gross,
        cancelledGross: 0,
        returnAmount: 0,
        netSales: 0,
        depositToman,
        remainingDeposit: Math.max(0, gross - depositToman),
        commission: 0,
        buy: 0,
        ship: 0,
        pack: 0,
        other: 0,
        prevCost: 0,
        totalCosts: 0,
        vat: 0,
        tax: 0,
        profit: 0,
        marginBp: 0,
        fin: orderFin || null,
        om,
      };
    }

    const netSales = gross - returnAmount;
    const payBp = Number(settings?.pct?.[payKey] ?? 0);
    const commission = Money.applyBp(netSales, payBp);

    const hasFinRecord = Boolean(orderFin && orderFin.buy !== undefined && orderFin.buy !== null);
    const rawBuy = hasFinRecord ? Money.roundMoney(orderFin.buy) : Money.roundMoney(order.accounting?.buyCost ?? 0);
    const isGiftZero = Boolean(orderFin?.isGiftZero);
    const missingBuy = rawBuy <= 0 && !isGiftZero;

    let buy = rawBuy;
    let ship = Money.roundMoney(orderFin?.ship ?? order.accounting?.shipCost ?? 0);
    let pack = Money.roundMoney(orderFin?.pack ?? order.accounting?.packCost ?? 0);
    const other = Money.roundMoney(orderFin?.other ?? order.accounting?.otherCost ?? 0);
    const prevCost = Money.roundMoney(om.orderCost || 0);
    let isEstimated = false;

    if (missingBuy) {
      const approxBp = Number(settings?.bpApprox) > 0 ? Number(settings.bpApprox) : autoApproxBp;
      buy = Money.applyBp(Math.max(0, netSales), approxBp);
      if (ship === 0 && pack === 0) {
        ship = Money.roundMoney(settings?.eShip || 0);
      }
      isEstimated = true;
    }

    const totalCosts = buy + ship + pack + other + prevCost;
    const vat = Money.applyBp(Math.max(0, netSales), Number(settings?.pct?.vat || 0));
    const taxBp = Number(settings?.pct?.tax || 0);
    const taxBase =
      settings?.taxOn === 'sales'
        ? Math.max(0, netSales)
        : Math.max(0, netSales - commission - totalCosts);
    const tax = Money.applyBp(taxBase, taxBp);
    const profit = netSales - commission - tax - vat - totalCosts;
    const marginBp = netSales > 0 ? Math.round((profit / netSales) * 10000) : 0;

    return {
      orderId: order.id,
      order,
      payKey,
      cancelled: false,
      depositOnly: false,
      missingBuy,
      isEstimated,
      gross,
      cancelledGross: 0,
      returnAmount,
      netSales,
      depositToman,
      remainingDeposit: 0,
      commission,
      buy,
      ship,
      pack,
      other,
      prevCost,
      totalCosts,
      vat,
      tax,
      profit,
      marginBp,
      fin: orderFin || null,
      om,
    };
  },

  /**
   * گسترش هزینه‌های متفرقه در بازه [startIso, endIso] با محاسبه عددی واقعی ماه‌ها
   * و پشتیبانی از تکرار (monthly / quarterly / yearly)، تاریخ پایان، استثنای ماهانه (skip[])
   * و محاسبه به نسبت روز هنگام فیلتر بازه کوتاه‌تر از یک ماه.
   */
  expandExpensesForRange(expenses, startIso, endIso) {
    const months = Dates.listMonthsBetween(startIso, endIso);
    if (!months.length) return { items: [], total: 0, byCategory: {} };

    const active = (expenses || []).filter((e) => !e.deletedAt);
    const items = [];
    const byCategory = {};
    let total = 0;

    for (const exp of active) {
      const parsed = Dates.parseJalali(exp.date);
      if (!parsed) continue;
      const recurEvery = exp.recur?.every || (exp.recurring ? 'monthly' : 'none');

      if (recurEvery === 'none') {
        if (Dates.isDateInRange(parsed.iso, startIso, endIso)) {
          const amt = Money.roundMoney(exp.amount);
          items.push({ ...exp, effectiveDate: parsed.iso, effectiveYm: parsed.ym, effectiveAmount: amt, prorated: false });
          total += amt;
          byCategory[exp.type] = (byCategory[exp.type] || 0) + amt;
        }
        continue;
      }

      const step = recurEvery === 'yearly' ? 12 : recurEvery === 'quarterly' ? 3 : 1;
      const startYmInt = Dates.ymToInt(parsed.ym);
      const untilParsed = exp.recur?.until ? Dates.parseJalali(exp.recur.until) : null;
      const untilYmInt = untilParsed ? Dates.ymToInt(untilParsed.ym) : null;
      const skipSet = new Set(Array.isArray(exp.recur?.skip) ? exp.recur.skip : []);

      for (const ym of months) {
        const curInt = Dates.ymToInt(ym);
        if (curInt === null || curInt < startYmInt) continue;
        if (untilYmInt !== null && curInt > untilYmInt) continue;
        if ((curInt - startYmInt) % step !== 0) continue;
        if (skipSet.has(ym)) continue;

        const { overlap, totalDays } = Dates.overlapDaysInMonth(ym, startIso, endIso);
        if (overlap <= 0) continue;

        const baseAmt = Money.roundMoney(exp.amount);
        const prorated = overlap < totalDays;
        const effAmt = prorated ? Money.roundMoney((baseAmt * overlap) / totalDays) : baseAmt;
        items.push({
          ...exp,
          effectiveDate: `${ym}/${String(Math.min(parsed.d, Dates.daysInMonth(Number(ym.slice(0, 4)), Number(ym.slice(5, 7))))).padStart(2, '0')}`,
          effectiveYm: ym,
          effectiveAmount: effAmt,
          prorated,
          overlapDays: overlap,
          monthDays: totalDays,
        });
        total += effAmt;
        byCategory[exp.type] = (byCategory[exp.type] || 0) + effAmt;
      }
    }

    return { items, total, byCategory };
  },

  /** محاسبه هزینه‌های دستی ثبت‌شده برای مشتریان (CX.costs) در بازه */
  sumCustomerCostsInRange(cxMap, startIso, endIso) {
    let total = 0;
    const byCustomer = {};
    for (const [phone, cx] of Object.entries(cxMap || {})) {
      if (!Array.isArray(cx?.expenses)) continue;
      for (const item of cx.expenses) {
        if (!item?.date || Dates.isDateInRange(item.date, startIso, endIso)) {
          const amt = Money.roundMoney(item.amount);
          total += amt;
          byCustomer[phone] = (byCustomer[phone] || 0) + amt;
        }
      }
    }
    return { total, byCustomer };
  },

  /**
   * خلاصه کامل مالی دوره (تضمین مطلق: جمع سود تک‌تک سفارش‌ها == ordersProfit)
   */
  calculatePeriodSummary({ orders, accData, omMap, cxMap, filters = {} }) {
    const today = toJalaliISO();
    const month = filters.month || today.slice(0, 7);
    const startIso = filters.startDate && Dates.isValidJalaliDate(filters.startDate)
      ? Dates.parseJalali(filters.startDate).iso
      : Dates.monthStart(month);
    const endIso = filters.endDate && Dates.isValidJalaliDate(filters.endDate)
      ? Dates.parseJalali(filters.endDate).iso
      : Dates.monthEnd(month);

    const activeOrders = (orders || []).filter((o) => !o.archived);
    const autoApproxBp = Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);

    const rows = [];
    for (const o of activeOrders) {
      if (!Dates.isDateInRange(o.date, startIso, endIso)) continue;
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id];
      const row = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoApproxBp);

      if (filters.seller && !normalizePersian(o.seller || '').includes(normalizePersian(filters.seller))) continue;
      if (filters.category && detectProductCategory(o.product) !== filters.category) continue;
      if (filters.supplier) {
        const supName = normalizeSupplierName(o.supplier);
        const supId = fin?.supplierId || '';
        if (supName !== filters.supplier && supId !== filters.supplier) continue;
      }
      if (filters.payMethod && row.payKey !== filters.payMethod) continue;

      rows.push(row);
    }

    let grossSales = 0;
    let totalReturns = 0;
    let netSales = 0;
    let totalCommission = 0;
    let totalBuy = 0;
    let totalShipPack = 0;
    let totalOtherOrderCosts = 0;
    let totalTax = 0;
    let totalVat = 0;
    let ordersProfit = 0;
    let confirmedProfit = 0;
    let estimatedProfit = 0;
    let estimatedCount = 0;
    let missingBuyCount = 0;
    let cancelledCount = 0;
    let cancelledGross = 0;
    let openDepositsCount = 0;
    let openDepositsTotal = 0;
    let returnCount = 0;
    let exchangeCount = 0;

    for (const r of rows) {
      if (r.cancelled) {
        cancelledCount += 1;
        cancelledGross += r.cancelledGross;
        continue;
      }
      if (r.depositOnly) {
        openDepositsCount += 1;
        openDepositsTotal += r.depositToman;
        continue;
      }
      grossSales += r.gross;
      totalReturns += r.returnAmount;
      netSales += r.netSales;
      totalCommission += r.commission;
      totalBuy += r.buy;
      totalShipPack += r.ship + r.pack;
      totalOtherOrderCosts += r.other + r.prevCost;
      totalTax += r.tax;
      totalVat += r.vat;
      ordersProfit += r.profit;
      if (r.isEstimated) {
        estimatedProfit += r.profit;
        estimatedCount += 1;
      } else {
        confirmedProfit += r.profit;
      }
      if (r.missingBuy) missingBuyCount += 1;
      if (r.om?.type === 'return') returnCount += 1;
      if (r.om?.type === 'exchange') exchangeCount += 1;
    }

    const expExpanded = Calc.expandExpensesForRange(accData.expenses, startIso, endIso);
    const cxCosts = Calc.sumCustomerCostsInRange(cxMap, startIso, endIso);
    const finalProfit = ordersProfit - expExpanded.total - cxCosts.total;
    const marginBp = netSales > 0 ? Math.round((finalProfit / netSales) * 10000) : 0;

    // نقطه سربه‌سر (Break-even): هزینه‌های ثابت ÷ نسبت حاشیه ناخالص
    const contributionMargin = netSales - totalCommission - totalBuy - totalShipPack - totalOtherOrderCosts;
    const contributionRatio = netSales > 0 ? contributionMargin / netSales : 0;
    const fixedCosts = expExpanded.total + cxCosts.total;
    const breakEvenSales = contributionRatio > 0.01 ? Money.roundMoney(fixedCosts / contributionRatio) : 0;

    // پیش‌بینی ماه جاری بر اساس میانگین روزانه
    const todayIso = toJalaliISO();
    const todayP = Dates.parseJalali(todayIso);
    const rangeStartP = Dates.parseJalali(startIso);
    let forecastSales = netSales;
    let forecastProfit = finalProfit;
    if (todayP && rangeStartP && todayP.ym === rangeStartP.ym && todayP.d > 0) {
      const monthTotalDays = Dates.daysInMonth(todayP.y, todayP.m);
      forecastSales = Money.roundMoney((netSales / todayP.d) * monthTotalDays);
      forecastProfit = Money.roundMoney((ordersProfit / todayP.d) * monthTotalDays) - fixedCosts;
    }

    const confirmedOrderCount = rows.filter((r) => !r.cancelled && !r.depositOnly && !r.missingBuy).length;
    const avgConfirmedProfit = confirmedOrderCount > 0 ? Money.roundMoney(confirmedProfit / confirmedOrderCount) : 0;
    const sellerCommissions = Calc.calculateSellerCommissions(rows, accData.settings);
    const sellerCommissionTotal = sellerCommissions.reduce((a, c) => a + c.commission, 0);

    return {
      startIso,
      endIso,
      month,
      autoApproxBp,
      rows,
      orderCount: rows.filter((r) => !r.cancelled && !r.depositOnly).length,
      confirmedOrderCount,
      avgConfirmedProfit,
      grossSales,
      totalReturns,
      netSales,
      totalCommission,
      sellerCommissionTotal,
      totalBuy,
      totalShipPack,
      totalOtherOrderCosts,
      totalTax,
      totalVat,
      ordersProfit,
      confirmedProfit,
      estimatedProfit,
      estimatedCount,
      missingBuyCount,
      cancelledCount,
      cancelledGross,
      openDepositsCount,
      openDepositsTotal,
      returnCount,
      exchangeCount,
      expensesTotal: expExpanded.total,
      expensesByCategory: expExpanded.byCategory,
      expenseItems: expExpanded.items,
      customerCostsTotal: cxCosts.total,
      customerCostsByPhone: cxCosts.byCustomer,
      finalProfit,
      finalProfitAfterSellerCommission: finalProfit - sellerCommissionTotal,
      marginBp,
      breakEvenSales,
      forecastSales,
      forecastProfit,
    };
  },

  /**
   * تابع خالص محاسبه سود خالص ماهانه بعد از هزینه‌های متفرقه (فاز ۲):
   * سود خالص ماه = Σ(فروش − قیمت خرید − مرجوعی − هزینه‌های مستقیم سفارش) − Σ(هزینه‌های متفرقه همان ماه) [− پورسانت فروشندگان در صورت فعال‌بودن]
   */
  calculateMonthlyNetProfit({ orders, accData, omMap, cxMap, month, deductSellerCommission = false }) {
    const summary = Calc.calculatePeriodSummary({
      orders,
      accData,
      omMap,
      cxMap,
      filters: { month },
    });
    const sellerCommission = summary.sellerCommissionTotal || 0;
    const monthlyNetProfit = deductSellerCommission
      ? summary.finalProfit - sellerCommission
      : summary.finalProfit;
    return {
      month: summary.month,
      grossSales: summary.grossSales,
      totalReturns: summary.totalReturns,
      netSales: summary.netSales,
      totalBuy: summary.totalBuy,
      ordersProfit: summary.ordersProfit,
      confirmedOrderCount: summary.confirmedOrderCount,
      missingBuyCount: summary.missingBuyCount,
      avgConfirmedProfit: summary.avgConfirmedProfit,
      expensesTotal: summary.expensesTotal,
      customerCostsTotal: summary.customerCostsTotal,
      sellerCommission,
      deductSellerCommission: Boolean(deductSellerCommission),
      netProfit: monthlyNetProfit,
      marginBp: summary.netSales > 0 ? Math.round((monthlyNetProfit / summary.netSales) * 10000) : 0,
      isApproximate: true,
    };
  },

  /** محاسبه پورسانت فروشنده‌ها (پشتیبانی از نرخ اختصاصی، کف، سقف و فروشندگان ترکیبی مثل «فرشته + بنفشه») */
  calculateSellerCommissions(rows, settings) {
    const cfg = settings.commission || { defaultBp: 500, floor: 0, cap: 0, bySeller: {} };
    const onProfit = settings.commissionOn === 'profit';
    const bySeller = new Map();

    for (const r of rows) {
      if (r.cancelled || r.depositOnly) continue;
      const rawSeller = cleanText(r.order.seller || 'نامشخص', 80);
      const parts = rawSeller.split(/[+،,]/).map((s) => s.trim()).filter(Boolean);
      const sellers = parts.length ? parts : ['نامشخص'];
      const shareBase = onProfit ? Math.max(0, r.profit) : Math.max(0, r.netSales);
      const perSellerBase = Money.roundMoney(shareBase / sellers.length);
      const perSellerSales = Money.roundMoney(r.netSales / sellers.length);
      const perSellerProfit = Money.roundMoney(r.profit / sellers.length);

      for (const sName of sellers) {
        if (!bySeller.has(sName)) {
          bySeller.set(sName, { seller: sName, orders: 0, sales: 0, profit: 0, base: 0, rateBp: cfg.bySeller?.[sName] ?? cfg.defaultBp ?? 500 });
        }
        const entry = bySeller.get(sName);
        entry.orders += 1;
        entry.sales += perSellerSales;
        entry.profit += perSellerProfit;
        entry.base += perSellerBase;
      }
    }

    return Array.from(bySeller.values())
      .map((s) => {
        let comm = Money.applyBp(s.base, s.rateBp);
        if (cfg.floor > 0 && s.orders > 0) comm = Math.max(comm, Money.roundMoney(cfg.floor));
        if (cfg.cap > 0) comm = Math.min(comm, Money.roundMoney(cfg.cap));
        return { ...s, commission: comm };
      })
      .sort((a, b) => b.commission - a.commission);
  },
});

/* ============================================================================
 * ۷. ماژول دفتر روزنامه دوطرفه و ترازنامه آزمایشی (Ledger)
 * ============================================================================ */

const Ledger = Object.freeze({
  validateEntry(entry) {
    if (!entry || !Dates.isValidJalaliDate(entry.date)) {
      return { ok: false, error: 'تاریخ سند شمسی معتبر نیست.' };
    }
    if (!Array.isArray(entry.lines) || entry.lines.length < 2) {
      return { ok: false, error: 'هر سند باید حداقل دو ردیف بدهکار و بستانکار داشته باشد.' };
    }
    let debit = 0;
    let credit = 0;
    for (const ln of entry.lines) {
      const d = Money.roundMoney(ln.debit || 0);
      const c = Money.roundMoney(ln.credit || 0);
      if (d < 0 || c < 0) return { ok: false, error: 'مبالغ سند نمی‌تواند منفی باشد.' };
      if (!ln.account) return { ok: false, error: 'حساب همه ردیف‌ها باید مشخص باشد.' };
      debit += d;
      credit += c;
    }
    if (debit <= 0 || debit !== credit) {
      return {
        ok: false,
        error: `سند تراز نیست! جمع بدهکار (${faNumber(debit.toLocaleString('en-US'))}) با بستانکار (${faNumber(credit.toLocaleString('en-US'))}) برابر نیست.`,
      };
    }
    return { ok: true, debit, credit };
  },

  /** تولید خودکار سندهای دوطرفه از سفارش‌ها، هزینه‌ها و پرداخت‌ها (همیشه تراز) */
  buildAutoEntries(summary, accData) {
    const entries = [];

    for (const r of summary.rows) {
      if (r.cancelled) continue;
      if (r.depositOnly) {
        if (r.depositToman > 0) {
          entries.push({
            id: `auto_dep_${r.orderId}`,
            date: r.order.date,
            desc: `دریافت بیعانه سفارش #${r.order.code || r.orderId} (${r.order.customerName})`,
            auto: true,
            ref: { type: 'deposit', id: r.orderId },
            lines: [
              { account: 'bank', debit: r.depositToman, credit: 0 },
              { account: 'deposits', debit: 0, credit: r.depositToman },
            ],
          });
        }
        continue;
      }

      const debitAcc = INSTALLMENT_PLATFORMS.includes(r.payKey) && r.fin?.settleStatus !== 'settled'
        ? 'receivable_platform'
        : 'bank';
      const lines = [];
      const netReceivable = Math.max(0, r.netSales - r.commission);
      if (netReceivable > 0) lines.push({ account: debitAcc, debit: netReceivable, credit: 0 });
      if (r.commission > 0) lines.push({ account: 'commission', debit: r.commission, credit: 0 });
      if (r.returnAmount > 0) lines.push({ account: 'returns', debit: r.returnAmount, credit: 0 });
      const totalCreditSales = netReceivable + r.commission + Math.max(0, r.returnAmount);
      if (totalCreditSales > 0) lines.push({ account: 'sales', debit: 0, credit: totalCreditSales });

      if (r.totalCosts > 0) {
        lines.push({ account: 'cogs', debit: r.totalCosts, credit: 0 });
        lines.push({ account: r.fin?.supplierPaid ? 'bank' : 'payable_supplier', debit: 0, credit: r.totalCosts });
      }
      if (r.tax + r.vat > 0) {
        lines.push({ account: 'tax', debit: r.tax + r.vat, credit: 0 });
        lines.push({ account: 'bank', debit: 0, credit: r.tax + r.vat });
      }
      if (lines.length >= 2) {
        entries.push({
          id: `auto_ord_${r.orderId}`,
          date: r.order.date,
          desc: `فروش سفارش #${r.order.code || r.orderId} — ${r.order.product}`,
          auto: true,
          ref: { type: 'order', id: r.orderId },
          lines,
        });
      }
    }

    for (const ex of summary.expenseItems) {
      if (ex.effectiveAmount <= 0) continue;
      entries.push({
        id: `auto_exp_${ex.id}_${ex.effectiveYm}`,
        date: ex.effectiveDate,
        desc: `هزینه: ${ex.note || ex.type}`,
        auto: true,
        ref: { type: 'expense', id: ex.id },
        lines: [
          { account: 'opex', debit: ex.effectiveAmount, credit: 0 },
          { account: ex.accountId === 'acc_cash' ? 'cash' : 'bank', debit: 0, credit: ex.effectiveAmount },
        ],
      });
    }

    for (const p of (accData.payments || []).filter((x) => !x.deletedAt)) {
      if (!Dates.isDateInRange(p.date, summary.startIso, summary.endIso)) continue;
      const amt = Money.roundMoney(p.amount);
      if (amt <= 0) continue;
      const srcAcc = p.from === 'acc_cash' ? 'cash' : 'bank';
      const dstAcc = p.kind === 'supplier'
        ? 'payable_supplier'
        : p.kind === 'owner_draw'
          ? 'drawings'
          : p.kind === 'owner_invest'
            ? 'bank'
            : p.to === 'acc_cash'
              ? 'cash'
              : 'bank';
      const lines =
        p.kind === 'owner_invest'
          ? [
              { account: dstAcc, debit: amt, credit: 0 },
              { account: 'equity', debit: 0, credit: amt },
            ]
          : [
              { account: dstAcc, debit: amt, credit: 0 },
              { account: srcAcc, debit: 0, credit: amt },
            ];
      entries.push({
        id: `auto_pay_${p.id}`,
        date: p.date,
        desc: `پرداخت / جابه‌جایی: ${p.note || p.kind}`,
        auto: true,
        ref: { type: 'payment', id: p.id },
        lines,
      });
    }

    const manual = (accData.journal || []).filter(
      (j) => !j.deletedAt && Dates.isDateInRange(j.date, summary.startIso, summary.endIso)
    );
    return [...manual, ...entries].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  },

  computeTrialBalance(entries) {
    const map = new Map(CHART_OF_ACCOUNTS.map((a) => [a.key, { ...a, debit: 0, credit: 0, balance: 0 }]));
    let totalDebit = 0;
    let totalCredit = 0;
    for (const e of entries) {
      for (const ln of e.lines || []) {
        const d = Money.roundMoney(ln.debit || 0);
        const c = Money.roundMoney(ln.credit || 0);
        totalDebit += d;
        totalCredit += c;
        if (!map.has(ln.account)) {
          map.set(ln.account, { code: '999', key: ln.account, label: ln.account, type: 'other', debit: 0, credit: 0, balance: 0 });
        }
        const row = map.get(ln.account);
        row.debit += d;
        row.credit += c;
        row.balance = row.debit - row.credit;
      }
    }
    return {
      accounts: Array.from(map.values()).filter((a) => a.debit > 0 || a.credit > 0),
      totalDebit,
      totalCredit,
      balanced: totalDebit === totalCredit,
    };
  },
});

/* ============================================================================
 * ۸. ماژول گزارش‌ها، تحلیل‌ها، مطالبات، تأمین‌کننده‌ها و هشدارها (Reports)
 * ============================================================================ */

const Reports = Object.freeze({
  groupBreakdown(rows, keyFn) {
    const map = new Map();
    for (const r of rows) {
      if (r.cancelled || r.depositOnly) continue;
      const k = keyFn(r) || 'نامشخص';
      if (!map.has(k)) {
        map.set(k, { label: k, orders: 0, sales: 0, buyCost: 0, totalCosts: 0, profit: 0, returns: 0, returnCount: 0, rows: [] });
      }
      const g = map.get(k);
      g.orders += 1;
      g.sales += r.netSales;
      g.buyCost += r.buy;
      g.totalCosts += r.totalCosts;
      g.profit += r.profit;
      g.returns += Math.max(0, r.returnAmount);
      if (r.om?.type === 'return' || r.om?.type === 'exchange') g.returnCount += 1;
      g.rows.push(r);
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        marginBp: g.sales > 0 ? Math.round((g.profit / g.sales) * 10000) : 0,
        returnRateBp: g.orders > 0 ? Math.round((g.returnCount / g.orders) * 10000) : 0,
      }))
      .sort((a, b) => b.profit - a.profit);
  },

  computeMonthlyTrend(orders, accData, omMap, cxMap, anchorYm, monthsCount = 12, { deductSellerCommission = false } = {}) {
    const series = [];
    for (let i = monthsCount - 1; i >= 0; i -= 1) {
      const ym = Dates.shiftYM(anchorYm, -i);
      const s = Calc.calculatePeriodSummary({ orders, accData, omMap, cxMap, filters: { month: ym } });
      const profitVal = deductSellerCommission ? s.finalProfit - (s.sellerCommissionTotal || 0) : s.finalProfit;
      series.push({
        ym,
        orders: s.orderCount,
        sales: s.netSales,
        buyCost: s.totalBuy,
        ordersProfit: s.ordersProfit,
        profit: profitVal,
        expenses: s.expensesTotal + s.customerCostsTotal,
        commission: s.sellerCommissionTotal || 0,
        marginBp: s.netSales > 0 ? Math.round((profitVal / s.netSales) * 10000) : 0,
      });
    }
    return series;
  },

  computeReceivables(orders, accData, omMap) {
    const today = toJalaliISO();
    const active = (orders || []).filter((o) => !o.archived);
    const autoBp = Calc.computeAutoApproxBuyBp(active, accData.orderFin, omMap);
    const pending = [];
    const settled = [];
    const deposits = [];
    const aging = { d0_7: 0, d8_30: 0, d31_plus: 0, count0_7: 0, count8_30: 0, count31_plus: 0 };

    for (const o of active) {
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id] || {};
      const r = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp);
      if (r.cancelled) continue;
      if (r.depositOnly) {
        deposits.push({
          orderId: o.id,
          code: o.code,
          date: o.date,
          customerName: o.customerName,
          phone: o.phone,
          product: o.product,
          gross: r.gross,
          deposit: r.depositToman,
          remaining: r.remainingDeposit,
        });
        continue;
      }
      if (!INSTALLMENT_PLATFORMS.includes(r.payKey)) continue;
      const expectedNet = Math.max(0, r.netSales - r.commission);
      const ageDays = Math.max(0, daysBetweenJalali(o.date, today) ?? 0);
      const item = {
        orderId: o.id,
        code: o.code,
        date: o.date,
        customerName: o.customerName,
        payKey: r.payKey,
        netSales: r.netSales,
        estimatedFee: r.commission,
        expectedNet,
        status: fin.settleStatus === 'settled' ? 'settled' : 'pending',
        settledAmount: Money.roundMoney(fin.settledAmount || 0),
        settledAt: fin.settledAt || '',
        realFee: Money.roundMoney(fin.realFee || 0),
        feeVariance: fin.settleStatus === 'settled' ? Money.roundMoney(fin.realFee || 0) - r.commission : 0,
        ageDays,
      };
      if (item.status === 'settled') {
        settled.push(item);
      } else {
        pending.push(item);
        if (ageDays <= 7) {
          aging.d0_7 += expectedNet;
          aging.count0_7 += 1;
        } else if (ageDays <= 30) {
          aging.d8_30 += expectedNet;
          aging.count8_30 += 1;
        } else {
          aging.d31_plus += expectedNet;
          aging.count31_plus += 1;
        }
      }
    }

    return {
      pending: pending.sort((a, b) => b.ageDays - a.ageDays),
      settled: settled.sort((a, b) => String(b.settledAt).localeCompare(String(a.settledAt))),
      deposits,
      aging,
      totalPending: pending.reduce((acc, x) => acc + x.expectedNet, 0),
      totalFeeVariance: settled.reduce((acc, x) => acc + x.feeVariance, 0),
    };
  },

  computeSupplierLedgers(orders, accData, omMap) {
    const map = new Map();
    for (const sup of (accData.suppliers || []).filter((s) => !s.deletedAt)) {
      map.set(sup.id, {
        ...sup,
        totalPurchases: 0,
        totalPaid: 0,
        balance: Money.roundMoney(sup.openingBalance || 0),
        ordersCount: 0,
        returnCount: 0,
        profit: 0,
        unpaidOrders: [],
      });
    }

    const activeOrders = (orders || []).filter((o) => !o.archived);
    const autoBp = Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);

    const findSupEntry = (o, fin) => {
      if (fin?.supplierId && map.has(fin.supplierId)) return map.get(fin.supplierId);
      const normName = normalizeSupplierName(o.supplier);
      for (const s of map.values()) {
        if (normalizePersian(s.name) === normalizePersian(normName)) return s;
      }
      const dynId = `dyn_${normName}`;
      if (!map.has(dynId)) {
        map.set(dynId, {
          id: dynId,
          name: normName,
          phone: '',
          openingBalance: 0,
          totalPurchases: 0,
          totalPaid: 0,
          balance: 0,
          ordersCount: 0,
          returnCount: 0,
          profit: 0,
          unpaidOrders: [],
        });
      }
      return map.get(dynId);
    };

    for (const o of activeOrders) {
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id] || {};
      const r = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp);
      if (r.cancelled || r.depositOnly) continue;
      const sup = findSupEntry(o, fin);
      sup.ordersCount += 1;
      sup.profit += r.profit;
      if (om.type === 'return' || om.type === 'exchange') sup.returnCount += 1;
      const buyVal = Money.roundMoney(fin.buy ?? o.accounting?.buyCost ?? 0);
      if (buyVal > 0) {
        sup.totalPurchases += buyVal;
        if (fin.supplierPaid) {
          sup.totalPaid += buyVal;
        } else {
          sup.balance += buyVal;
          sup.unpaidOrders.push({ orderId: o.id, code: o.code, date: o.date, product: o.product, buy: buyVal });
        }
      }
    }

    for (const p of (accData.payments || []).filter((x) => !x.deletedAt && x.kind === 'supplier')) {
      const sup = map.get(p.supplierId);
      if (!sup) continue;
      const amt = Money.roundMoney(p.amount);
      sup.totalPaid += amt;
      sup.balance -= amt;
    }

    return Array.from(map.values())
      .map((s) => ({
        ...s,
        returnRateBp: s.ordersCount > 0 ? Math.round((s.returnCount / s.ordersCount) * 10000) : 0,
      }))
      .sort((a, b) => b.balance - a.balance);
  },

  computeAccountBalances(orders, accData, omMap) {
    const map = new Map(
      (accData.accounts || []).map((a) => [
        a.id,
        { ...a, computedBalance: Money.roundMoney(a.openingBalance || 0) },
      ])
    );
    const activeOrders = (orders || []).filter((o) => !o.archived);
    const autoBp = Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);

    for (const o of activeOrders) {
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id] || {};
      const r = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp);
      if (r.cancelled) continue;
      if (r.depositOnly) {
        const bank = map.get('acc_bank_main');
        if (bank) bank.computedBalance += r.depositToman;
        continue;
      }
      if (INSTALLMENT_PLATFORMS.includes(r.payKey)) {
        if (fin.settleStatus === 'settled') {
          const bank = map.get('acc_bank_main');
          if (bank) bank.computedBalance += Money.roundMoney(fin.settledAmount || (r.netSales - r.commission));
        } else {
          const wallet = map.get('acc_wallet_snap');
          if (wallet) wallet.computedBalance += Math.max(0, r.netSales - r.commission);
        }
      } else {
        const bank = map.get('acc_bank_main');
        if (bank) bank.computedBalance += Math.max(0, r.netSales - r.commission);
      }
    }

    for (const e of (accData.expenses || []).filter((x) => !x.deletedAt)) {
      const acc = map.get(e.accountId || 'acc_bank_main');
      if (acc) acc.computedBalance -= Money.roundMoney(e.amount);
    }

    for (const p of (accData.payments || []).filter((x) => !x.deletedAt)) {
      const amt = Money.roundMoney(p.amount);
      if (p.kind === 'transfer') {
        const from = map.get(p.from);
        const to = map.get(p.to);
        if (from) from.computedBalance -= amt;
        if (to) to.computedBalance += amt;
      } else if (p.kind === 'owner_invest') {
        const to = map.get(p.to || 'acc_bank_main');
        if (to) to.computedBalance += amt;
      } else {
        const from = map.get(p.from || 'acc_bank_main');
        if (from) from.computedBalance -= amt;
      }
    }

    return Array.from(map.values()).map((a) => ({
      ...a,
      variance: a.reconciledBalance !== null && a.reconciledBalance !== undefined
        ? Money.roundMoney(a.reconciledBalance) - a.computedBalance
        : null,
    }));
  },

  getCustomerLinkedExpenses(accData, phone) {
    const canon = toCanonicalPhone(phone);
    if (!canon) return [];
    return (accData?.expenses || [])
      .filter((e) => !e.deletedAt && toCanonicalPhone(e.customerPhone) === canon)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  },

  computeCustomerLtv(orders, accData, omMap, cxMap) {
    const activeOrders = (orders || []).filter((o) => !o.archived);
    const autoBp = Calc.computeAutoApproxBuyBp(activeOrders, accData.orderFin, omMap);
    const map = new Map();

    for (const o of activeOrders) {
      const phone = toCanonicalPhone(o.phone) || o.phone || o.customerName;
      const om = omMap?.[o.id] || {};
      const fin = accData.orderFin?.[o.id] || {};
      const r = Calc.calculateOrderFinancial(o, accData.settings, fin, om, autoBp);
      if (r.cancelled || r.depositOnly) continue;
      if (!map.has(phone)) {
        map.set(phone, {
          phone,
          displayPhone: formatDisplayPhone(phone),
          name: o.customerName || 'مشتری',
          orders: 0,
          netSales: 0,
          ordersProfit: 0,
          cxCosts: 0,
        });
      }
      const c = map.get(phone);
      c.orders += 1;
      c.netSales += r.netSales;
      c.ordersProfit += r.profit;
    }

    for (const [phone, cx] of Object.entries(cxMap || {})) {
      const totalCx = (cx.expenses || []).reduce((acc, x) => acc + Money.roundMoney(x.amount), 0);
      if (map.has(phone)) {
        map.get(phone).cxCosts += totalCx;
        if (cx.name) map.get(phone).name = cx.name;
      }
    }

    for (const e of (accData?.expenses || [])) {
      if (e.deletedAt || !e.customerPhone) continue;
      const canon = toCanonicalPhone(e.customerPhone);
      if (canon && map.has(canon)) {
        map.get(canon).cxCosts += Money.roundMoney(e.amount);
      }
    }

    return Array.from(map.values())
      .map((c) => ({ ...c, netLtv: c.ordersProfit - c.cxCosts }))
      .sort((a, b) => b.netLtv - a.netLtv);
  },

  /** تحلیل کوتاه هوشمند + لیست هشدارهای عملیاتی حسابداری (بخش ۴-۱۱ و ۴-۱۳) */
  buildAlertsAndInsights(summary, accData, receivables, ltvList) {
    const today = toJalaliISO();
    const alerts = [];
    const insights = [];

    // ۱. سفارش بدون قیمت خرید بیش از ۳ روز
    const oldMissing = summary.rows.filter(
      (r) => r.missingBuy && (daysBetweenJalali(r.order.date, today) ?? 0) >= 3
    );
    if (oldMissing.length > 0) {
      alerts.push({ level: 'warn', text: `${faNumber(oldMissing.length)} سفارش بیش از ۳ روز است که قیمت خرید ندارند.` });
    }

    // ۲. سفارش‌های زیان‌ده یا حاشیه زیر حداقل مجاز
    const lossOrders = summary.rows.filter((r) => !r.cancelled && !r.depositOnly && r.profit < 0);
    if (lossOrders.length > 0) {
      alerts.push({ level: 'bad', text: `${faNumber(lossOrders.length)} سفارش در این دوره زیان‌ده هستند!` });
    }

    // ۳. مطالبات معوق (> ۱۴ روز)
    const overdueRec = receivables.pending.filter((x) => x.ageDays >= 14);
    if (overdueRec.length > 0) {
      alerts.push({ level: 'warn', text: `${faNumber(overdueRec.length)} مطالبه اقساطی بیش از ۱۴ روز تسویه نشده است.` });
    }

    // ۴. چک نزدیک سررسید (تا ۷ روز آینده)
    const dueCheques = (accData.cheques || []).filter((c) => {
      if (c.deletedAt || c.status !== 'pending') return false;
      const diff = daysBetweenJalali(today, c.due);
      return diff !== null && diff <= 7;
    });
    if (dueCheques.length > 0) {
      alerts.push({ level: 'bad', text: `${faNumber(dueCheques.length)} چک در ۷ روز آینده سررسید دارد.` });
    }

    // ۵. عبور از بودجه ماهانه دسته‌ها
    const budgets = accData.settings.categoryBudgets || {};
    for (const [catKey, limit] of Object.entries(budgets)) {
      const spent = summary.expensesByCategory[catKey] || 0;
      if (limit > 0 && spent > limit) {
        const label = EXPENSE_CATEGORIES.find((c) => c.key === catKey)?.label || catKey;
        alerts.push({ level: 'warn', text: `هزینه «${label}» از بودجه ماهانه عبور کرده است.` });
      }
    }

    // ۶. یادآوری بستن ماه در روزهای پایانی ماه
    const tp = Dates.parseJalali(today);
    if (tp && tp.d >= 27 && !accData.periods?.[tp.ym]?.closedAt) {
      alerts.push({ level: 'info', text: `روزهای پایانی ماه ${faNumber(tp.ym)} است؛ پس از کنترل، ماه را ببندید.` });
    }

    // بینش‌های متنی
    if (summary.netSales > 0) {
      const commShareBp = Math.round((summary.totalCommission / summary.netSales) * 10000);
      const taxShareBp = Math.round(((summary.totalTax + summary.totalVat) / summary.netSales) * 10000);
      insights.push(`سهم کمیسیون پلتفرم‌ها و درگاه ${Money.formatPctFromBp(commShareBp)} و سهم مالیات ${Money.formatPctFromBp(taxShareBp)} از فروش خالص است.`);
    }
    const byCat = Reports.groupBreakdown(summary.rows, (r) => detectProductCategory(r.order.product));
    if (byCat.length >= 2) {
      const best = [...byCat].sort((a, b) => b.marginBp - a.marginBp)[0];
      const worst = [...byCat].sort((a, b) => a.marginBp - b.marginBp)[0];
      insights.push(`بهترین حاشیه سود: «${best.label}» (${Money.formatPctFromBp(best.marginBp)}) · ضعیف‌ترین: «${worst.label}» (${Money.formatPctFromBp(worst.marginBp)}).`);
    }
    if (lossOrders.length > 0) {
      insights.push(`سفارش‌های زیان‌ده: ${lossOrders.slice(0, 3).map((x) => `#${faNumber(x.order.code || x.orderId)}`).join('، ')} نیاز به بررسی قیمت‌گذاری یا هزینه ارسال دارند.`);
    }
    const costHeavyCustomers = (ltvList || []).filter((c) => c.cxCosts > c.ordersProfit && c.cxCosts > 0);
    if (costHeavyCustomers.length > 0) {
      insights.push(`هشدار هزینه مشتری: برای ${faNumber(costHeavyCustomers.length)} مشتری (مثل ${costHeavyCustomers[0].name}) هزینه ما از سود سفارش‌هایش بیشتر شده است.`);
    }
    if (summary.minMarginBp && summary.marginBp < accData.settings.minMarginBp && summary.netSales > 0) {
      insights.push(`حاشیه سود نهایی (${Money.formatPctFromBp(summary.marginBp)}) کمتر از حداقل هدف تعیین‌شده (${Money.formatPctFromBp(accData.settings.minMarginBp)}) است.`);
    }

    return { alerts, insights };
  },
});

/* ============================================================================
 * ۹. پشتیبان امضادار (SHA-256) و رمزنگاری اختیاری (AES-GCM)
 * ============================================================================ */

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const BackupCrypto = Object.freeze({
  async createSignedBackup(accData, password = '') {
    const payload = {
      v: 2,
      exportedAt: new Date().toISOString(),
      data: accData,
    };
    const canonical = JSON.stringify(payload.data);
    const checksum = await sha256Hex(canonical);
    const signed = { ...payload, checksum };

    if (!password) {
      return JSON.stringify(signed, null, 2);
    }

    // رمزنگاری اختیاری AES-GCM با PBKDF2 از WebCrypto
    if (!globalThis.crypto?.subtle) {
      throw new Error('مرورگر در این محیط از رمزنگاری WebCrypto پشتیبانی نمی‌کند.');
    }
    const enc = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      keyMat,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(JSON.stringify(signed)));
    return JSON.stringify(
      {
        v: 2,
        encrypted: true,
        alg: 'AES-GCM',
        kdf: 'PBKDF2-SHA256',
        salt: bytesToB64(salt),
        iv: bytesToB64(iv),
        ciphertext: bytesToB64(new Uint8Array(cipherBuf)),
      },
      null,
      2
    );
  },

  async verifyAndParseBackup(rawJson, password = '') {
    const parsed = safeJsonParse(rawJson, null);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('فایل JSON معتبر نیست.');
    }

    let envelope = parsed;
    if (parsed.encrypted) {
      if (!password) throw new Error('این فایل پشتیبان رمزگذاری شده است؛ گذرواژه را وارد کنید.');
      if (!globalThis.crypto?.subtle) throw new Error('WebCrypto در این محیط فعال نیست.');
      try {
        const enc = new TextEncoder();
        const salt = b64ToBytes(parsed.salt);
        const iv = b64ToBytes(parsed.iv);
        const cipher = b64ToBytes(parsed.ciphertext);
        const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
        const aesKey = await crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
          keyMat,
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt']
        );
        const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipher);
        envelope = safeJsonParse(new TextDecoder().decode(plainBuf), null);
      } catch {
        throw new Error('گذرواژه نادرست است یا فایل رمزگذاری‌شده آسیب دیده است.');
      }
    }

    if (!envelope || envelope.v !== 2 || !envelope.data || typeof envelope.checksum !== 'string') {
      throw new Error('نسخه یا ساختار فایل پشتیبان حسابداری نامعتبر است.');
    }

    const expectedChecksum = await sha256Hex(JSON.stringify(envelope.data));
    if (expectedChecksum !== envelope.checksum) {
      throw new Error('امضای صحت داده (SHA-256 Checksum) مطابقت ندارد! فایل دستکاری یا خراب شده است.');
    }

    const d = envelope.data;
    if (!d.settings || !Array.isArray(d.expenses) || typeof d.orderFin !== 'object') {
      throw new Error('ساختار داده‌های داخلی فایل پشتیبان ناقص است.');
    }

    return {
      data: d,
      exportedAt: envelope.exportedAt,
      preview: {
        orderFinCount: Object.keys(d.orderFin || {}).length,
        expensesCount: (d.expenses || []).filter((e) => !e.deletedAt).length,
        suppliersCount: (d.suppliers || []).length,
        chequesCount: (d.cheques || []).length,
        journalCount: (d.journal || []).length,
        periodsCount: Object.keys(d.periods || {}).length,
      },
    };
  },
});

/* ============================================================================
 * ۱۰. خروجی CSV امن ضد تزریق فرمول
 * ============================================================================ */

function buildSafeCsv(headers, rows) {
  const headLine = headers.map(sanitizeCsvCell).join(',');
  const bodyLines = rows.map((r) => r.map(sanitizeCsvCell).join(','));
  return '\uFEFF' + [headLine, ...bodyLines].join('\r\n');
}

/* ============================================================================
 * ۱۱. مخزن حسابداری با همزمانی نسخه‌ای، قفل دوره، لاگ فقط‌افزودنی و Undo
 * ============================================================================ */

class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
  }
}

class PeriodLockedError extends Error {
  constructor(ym) {
    super(`دوره مالی ${faNumber(ym)} بسته شده است و امکان ویرایش یا حذف ندارد.`);
    this.name = 'PeriodLockedError';
    this.periodKey = ym;
  }
}

const isRecordMap = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** دو نسخه از یک ردیف: تازه‌تر برنده است و حذف نرم از بین نمی‌رود */
function newerRow(local, remote) {
  const win = Number(local?.updatedAt || 0) > Number(remote?.updatedAt || 0) ? local : remote;
  const deletedAt = local?.deletedAt || remote?.deletedAt;
  return deletedAt && isRecordMap(win) ? { ...win, deletedAt } : win;
}

/** ادغام حسابداری هنگام دریافت، تا ثبت‌های ارسال‌نشده‌ی همین دستگاه پاک نشوند */
function mergeAccounting(local, remote) {
  const out = { ...remote };
  for (const [key, mine] of Object.entries(local)) {
    const theirs = remote[key];
    if (key === 'settings' || key === 'audit') continue;
    if (Array.isArray(mine) && Array.isArray(theirs) && [...mine, ...theirs].every((r) => r?.id)) {
      const map = new Map(theirs.map((r) => [r.id, r]));
      for (const r of mine) map.set(r.id, map.has(r.id) ? newerRow(r, map.get(r.id)) : r);
      out[key] = Array.from(map.values());
    } else if (isRecordMap(mine) && isRecordMap(theirs)) {
      const merged = { ...mine, ...theirs };
      for (const k of Object.keys(mine)) {
        if (k in theirs && isRecordMap(mine[k])) merged[k] = newerRow(mine[k], theirs[k]);
      }
      out[key] = merged;
    }
  }
  return out;
}

class AccountingRepository {
  #data;
  #listeners = new Set();
  #undoStack = [];

  constructor() {
    this.#data = this.#load();
  }

  #load() {
    try {
      const raw = localStorage.getItem(ACC_STORAGE_KEY);
      if (!raw) {
        const seed = createSeedAccountingData();
        this.#persist(seed);
        return seed;
      }
      const parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
        const seed = createSeedAccountingData();
        this.#persist(seed);
        return seed;
      }
      const def = createDefaultSettings();
      return {
        ...createSeedAccountingData(),
        ...parsed,
        settings: {
          ...def,
          ...(parsed.settings || {}),
          pct: { ...def.pct, ...(parsed.settings?.pct || {}) },
          commission: { ...def.commission, ...(parsed.settings?.commission || {}) },
          categoryBudgets: { ...def.categoryBudgets, ...(parsed.settings?.categoryBudgets || {}) },
        },
        audit: Array.isArray(parsed.audit) ? parsed.audit : [],
      };
    } catch {
      return createSeedAccountingData();
    }
  }

  #persist(d) {
    try {
      localStorage.setItem(ACC_STORAGE_KEY, JSON.stringify(d));
    } catch {
      // quota fallback
    }
  }

  #emit() {
    for (const fn of this.#listeners) fn(this.#data);
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  getData() {
    return this.#data;
  }

  /** دسترسی خواندنی به لاگ ممیزی فقط‌افزودنی */
  getAuditLog() {
    return this.#data.audit.map((x) => Object.freeze({ ...x }));
  }

  #appendAudit({ by, action, entity, entityId, before, after }) {
    this.#data.audit.unshift({
      id: newUuid(),
      at: Date.now(),
      by: cleanText(by || 'کاربر', 60),
      action,
      entity,
      entityId: String(entityId || ''),
      before: before ? JSON.parse(JSON.stringify(before)) : null,
      after: after ? JSON.parse(JSON.stringify(after)) : null,
    });
  }

  #pushUndo(label, undoFn) {
    this.#undoStack.push({ label, undoFn });
    if (this.#undoStack.length > 20) this.#undoStack.shift();
  }

  canUndo() {
    return this.#undoStack.length > 0;
  }

  getLastUndoLabel() {
    return this.#undoStack[this.#undoStack.length - 1]?.label || '';
  }

  undoLast(actor = 'کاربر') {
    const top = this.#undoStack.pop();
    if (!top) return null;
    top.undoFn();
    this.#appendAudit({ by: actor, action: 'undo', entity: 'undo', entityId: '', before: null, after: { label: top.label } });
    this.#persist(this.#data);
    this.#emit();
    return top.label;
  }

  isPeriodClosed(dateOrYm) {
    const ym = String(dateOrYm || '').slice(0, 7);
    return Boolean(this.#data.periods?.[ym]?.closedAt);
  }

  assertPeriodOpen(dateOrYm) {
    const ym = String(dateOrYm || '').slice(0, 7);
    if (this.isPeriodClosed(ym)) {
      throw new PeriodLockedError(ym);
    }
  }

  closePeriod(ym, actor, roleState) {
    if (!hasPermission(roleState, 'acc.close')) throw new Error('مجوز بستن ماه ندارید.');
    if (Dates.ymToInt(ym) === null) throw new Error('ماه انتخاب‌شده معتبر نیست.');
    const before = this.#data.periods[ym] || null;
    this.#data.periods[ym] = { key: ym, closedAt: Date.now(), closedBy: actor, reopenReason: '' };
    this.#appendAudit({ by: actor, action: 'close_period', entity: 'period', entityId: ym, before, after: this.#data.periods[ym] });
    this.#persist(this.#data);
    this.#emit();
  }

  reopenPeriod(ym, reason, actor, roleState) {
    if (!hasPermission(roleState, 'acc.unlock')) {
      throw new Error('فقط سرپرست با مجوز بازکردن دوره (acc.unlock) می‌تواند ماه بسته‌شده را باز کند.');
    }
    const cleanReason = cleanText(reason, 200);
    if (cleanReason.length < 4) {
      throw new Error('برای باز کردن ماه بسته‌شده، ثبت دلیل الزامی است.');
    }
    const before = this.#data.periods[ym] || null;
    this.#data.periods[ym] = { key: ym, closedAt: null, closedBy: '', reopenReason: cleanReason, reopenedAt: Date.now(), reopenedBy: actor };
    this.#appendAudit({ by: actor, action: 'reopen_period', entity: 'period', entityId: ym, before, after: this.#data.periods[ym] });
    this.#persist(this.#data);
    this.#emit();
  }

  /** ذخیره اعداد مالی سفارش با بررسی قفل ماه و تداخل نسخه (Optimistic Concurrency) */
  saveOrderFin(orderId, orderDate, patch, { expectedVersion = null, actor = 'کاربر' } = {}) {
    this.assertPeriodOpen(orderDate);
    const prev = this.#data.orderFin[orderId] || null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این سفارش همزمان از دستگاه یا تب دیگری ویرایش شده است. صفحه را تازه‌سازی کنید تا داده‌ای از بین نرود.');
    }
    const next = {
      orderId,
      buy: Money.roundMoney(patch.buy ?? prev?.buy ?? 0),
      ship: Money.roundMoney(patch.ship ?? prev?.ship ?? 0),
      pack: Money.roundMoney(patch.pack ?? prev?.pack ?? 0),
      other: Money.roundMoney(patch.other ?? prev?.other ?? 0),
      isGiftZero: Boolean(patch.isGiftZero ?? prev?.isGiftZero ?? false),
      supplierId: cleanText(patch.supplierId ?? prev?.supplierId ?? '', 60),
      buyDate: patch.buyDate ?? prev?.buyDate ?? orderDate,
      supplierPaid: Boolean(patch.supplierPaid ?? prev?.supplierPaid ?? false),
      settleStatus: patch.settleStatus ?? prev?.settleStatus ?? 'pending',
      settledAmount: Money.roundMoney(patch.settledAmount ?? prev?.settledAmount ?? 0),
      settledAt: patch.settledAt ?? prev?.settledAt ?? '',
      realFee: Money.roundMoney(patch.realFee ?? prev?.realFee ?? 0),
      returnReason: cleanText(patch.returnReason ?? prev?.returnReason ?? '', 80),
      version: (prev?.version || 0) + 1,
      updatedAt: Date.now(),
      updatedBy: actor,
    };
    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    this.#data.orderFin[orderId] = next;
    this.#pushUndo(`ویرایش مالی سفارش #${orderId}`, () => {
      if (prevCopy) this.#data.orderFin[orderId] = prevCopy;
      else delete this.#data.orderFin[orderId];
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'orderFin', entityId: orderId, before: prevCopy, after: next });
    this.#persist(this.#data);
    this.#emit();
    return next;
  }

  /** ثبت یا ویرایش هزینه متفرقه */
  saveExpense(input, { expectedVersion = null, actor = 'کاربر' } = {}) {
    const parsedDate = Dates.parseJalali(input.date);
    if (!parsedDate) throw new Error('تاریخ شمسی هزینه معتبر نیست.');
    this.assertPeriodOpen(parsedDate.iso);

    const amtCheck = Money.parseToman(input.amount);
    if (!amtCheck.ok || amtCheck.value <= 0) throw new Error(amtCheck.error || 'مبلغ هزینه باید مثبت باشد.');

    const imgCheck = Validator.validateReceiptDataUrl(input.receiptImg);
    if (!imgCheck.ok) throw new Error(imgCheck.error);

    const existingIdx = input.id ? this.#data.expenses.findIndex((e) => e.id === input.id) : -1;
    const prev = existingIdx >= 0 ? this.#data.expenses[existingIdx] : null;
    if (expectedVersion !== null && prev && prev.version !== expectedVersion) {
      throw new ConflictError('این هزینه همزمان در جای دیگری تغییر کرده است.');
    }

    const catKey = EXPENSE_CATEGORIES.some((c) => c.key === (input.category || input.type))
      ? input.category || input.type
      : 'oth';
    const titleClean = cleanText(input.title || input.note, 220);
    const linkedPhone = input.customerPhone ? toCanonicalPhone(input.customerPhone) : '';
    const linkedOrderId = cleanText(input.orderId || '', 60);

    const record = {
      id: prev?.id || newUuid(),
      type: catKey,
      category: catKey,
      title: titleClean,
      amount: amtCheck.value,
      date: parsedDate.iso,
      note: titleClean,
      customerPhone: linkedPhone,
      orderId: linkedOrderId,
      payMethod: Validator.normalizePayMethod(input.payMethod || 'cash'),
      accountId: cleanText(input.accountId || 'acc_bank_main', 60),
      receiptImg: imgCheck.value,
      recur: {
        every: ['none', 'monthly', 'quarterly', 'yearly'].includes(input.recur?.every) ? input.recur.every : 'none',
        until: input.recur?.until && Dates.isValidJalaliDate(input.recur.until) ? Dates.parseJalali(input.recur.until).iso : '',
        skip: Array.isArray(input.recur?.skip) ? input.recur.skip : prev?.recur?.skip || [],
      },
      deletedAt: null,
      version: (prev?.version || 0) + 1,
      updatedAt: Date.now(),
      updatedBy: actor,
    };

    const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
    if (existingIdx >= 0) {
      this.#data.expenses[existingIdx] = record;
    } else {
      this.#data.expenses.unshift(record);
    }

    this.#pushUndo(prev ? 'ویرایش هزینه' : 'ثبت هزینه جدید', () => {
      const i = this.#data.expenses.findIndex((e) => e.id === record.id);
      if (prevCopy && i >= 0) this.#data.expenses[i] = prevCopy;
      else if (!prevCopy && i >= 0) this.#data.expenses.splice(i, 1);
    });
    this.#appendAudit({ by: actor, action: prev ? 'update' : 'create', entity: 'expense', entityId: record.id, before: prevCopy, after: record });
    this.#persist(this.#data);
    this.#emit();
    return record;
  }

  /** استثنا کردن یک ماه خاص برای هزینه تکراری */
  skipExpenseMonth(expenseId, ym, actor = 'کاربر') {
    this.assertPeriodOpen(ym);
    const target = this.#data.expenses.find((e) => e.id === expenseId);
    if (!target) return;
    const before = JSON.parse(JSON.stringify(target));
    const set = new Set(target.recur?.skip || []);
    set.add(ym);
    target.recur = { ...(target.recur || { every: 'monthly', until: '' }), skip: Array.from(set) };
    target.version = (target.version || 1) + 1;
    this.#appendAudit({ by: actor, action: 'skip_month', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  /** حذف نرم هزینه (ارسال به سطل بازیافت) */
  softDeleteExpense(expenseId, actor = 'کاربر') {
    const target = this.#data.expenses.find((e) => e.id === expenseId && !e.deletedAt);
    if (!target) return;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = Date.now();
    target.version = (target.version || 1) + 1;
    this.#pushUndo('حذف هزینه', () => {
      target.deletedAt = null;
    });
    this.#appendAudit({ by: actor, action: 'soft_delete', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  restoreExpense(expenseId, actor = 'کاربر') {
    const target = this.#data.expenses.find((e) => e.id === expenseId && e.deletedAt);
    if (!target) return;
    this.assertPeriodOpen(target.date);
    const before = JSON.parse(JSON.stringify(target));
    target.deletedAt = null;
    target.version = (target.version || 1) + 1;
    this.#appendAudit({ by: actor, action: 'restore', entity: 'expense', entityId: expenseId, before, after: target });
    this.#persist(this.#data);
    this.#emit();
  }

  /** تسویه گروهی مطالبات پلتفرم اقساطی */
  settleBatchOrders(orderIds, { settledTotal, settledAt, realFeeTotal, actor = 'کاربر' }) {
    const parsed = Dates.parseJalali(settledAt);
    if (!parsed) throw new Error('تاریخ تسویه معتبر نیست.');
    this.assertPeriodOpen(parsed.iso);
    if (!orderIds.length) throw new Error('هیچ سفارشی انتخاب نشده است.');
    const perAmt = Money.roundMoney(settledTotal / orderIds.length);
    const perFee = Money.roundMoney(realFeeTotal / orderIds.length);
    for (const id of orderIds) {
      const prev = this.#data.orderFin[id] || { orderId: id, buy: 0, ship: 0, pack: 0, other: 0, version: 0 };
      const before = JSON.parse(JSON.stringify(prev));
      this.#data.orderFin[id] = {
        ...prev,
        settleStatus: 'settled',
        settledAmount: perAmt,
        settledAt: parsed.iso,
        realFee: perFee,
        version: (prev.version || 0) + 1,
        updatedAt: Date.now(),
        updatedBy: actor,
      };
      this.#appendAudit({ by: actor, action: 'settle', entity: 'orderFin', entityId: id, before, after: this.#data.orderFin[id] });
    }
    this.#persist(this.#data);
    this.#emit();
  }

  saveSupplier(input, actor = 'کاربر') {
    const name = cleanText(input.name, 80);
    if (!name) throw new Error('نام تأمین‌کننده الزامی است.');
    const bal = Money.parseToman(input.openingBalance || 0, { allowNegative: true });
    if (!bal.ok) throw new Error(bal.error);
    const rec = {
      id: newUuid(),
      name,
      phone: cleanText(input.phone, 20),
      openingBalance: bal.value,
      deletedAt: null,
      version: 1,
    };
    this.#data.suppliers.push(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'supplier', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  addPayment(input, actor = 'کاربر') {
    const parsed = Dates.parseJalali(input.date);
    if (!parsed) throw new Error('تاریخ پرداخت معتبر نیست.');
    this.assertPeriodOpen(parsed.iso);
    const amt = Money.parseToman(input.amount);
    if (!amt.ok || amt.value <= 0) throw new Error(amt.error || 'مبلغ پرداخت باید مثبت باشد.');
    const rec = {
      id: newUuid(),
      kind: input.kind || 'supplier', // supplier | owner_draw | owner_invest | transfer | petty
      from: cleanText(input.from || 'acc_bank_main', 60),
      to: cleanText(input.to || '', 60),
      supplierId: cleanText(input.supplierId || '', 60),
      amount: amt.value,
      date: parsed.iso,
      method: cleanText(input.method || 'کارت‌به‌کارت', 40),
      note: cleanText(input.note, 180),
      allocations: Array.isArray(input.allocations) ? input.allocations : [],
      deletedAt: null,
      version: 1,
    };
    this.#data.payments.unshift(rec);
    for (const al of rec.allocations) {
      if (al.orderId && this.#data.orderFin[al.orderId]) {
        this.#data.orderFin[al.orderId].supplierPaid = true;
      }
    }
    this.#appendAudit({ by: actor, action: 'create', entity: 'payment', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  saveAccount(input, actor = 'کاربر') {
    const name = cleanText(input.name, 70);
    if (!name) throw new Error('نام حساب الزامی است.');
    const bal = Money.parseToman(input.openingBalance || 0, { allowNegative: true });
    if (!bal.ok) throw new Error(bal.error);
    const rec = {
      id: newUuid(),
      name,
      kind: ['cash', 'bank', 'wallet'].includes(input.kind) ? input.kind : 'bank',
      last4: Validator.extractLast4Card(input.last4),
      openingBalance: bal.value,
      reconciledBalance: null,
      reconciledAt: '',
    };
    this.#data.accounts.push(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'account', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  reconcileAccount(accountId, actualBalance, actor = 'کاربر') {
    const acc = this.#data.accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('حساب یافت نشد.');
    const parsed = Money.parseToman(actualBalance, { allowNegative: true });
    if (!parsed.ok) throw new Error(parsed.error);
    const before = JSON.parse(JSON.stringify(acc));
    acc.reconciledBalance = parsed.value;
    acc.reconciledAt = toJalaliISO();
    this.#appendAudit({ by: actor, action: 'reconcile', entity: 'account', entityId: accountId, before, after: acc });
    this.#persist(this.#data);
    this.#emit();
  }

  saveCheque(input, actor = 'کاربر') {
    const parsed = Dates.parseJalali(input.due);
    if (!parsed) throw new Error('تاریخ سررسید چک معتبر نیست.');
    const amt = Money.parseToman(input.amount);
    if (!amt.ok || amt.value <= 0) throw new Error(amt.error || 'مبلغ چک باید مثبت باشد.');
    const rec = {
      id: newUuid(),
      dir: input.dir === 'in' ? 'in' : 'out',
      no: cleanText(input.no, 30),
      bank: cleanText(input.bank, 50),
      amount: amt.value,
      due: parsed.iso,
      status: ['pending', 'cleared', 'bounced'].includes(input.status) ? input.status : 'pending',
      partyName: cleanText(input.partyName, 80),
      note: cleanText(input.note, 150),
      deletedAt: null,
      version: 1,
    };
    this.#data.cheques.unshift(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'cheque', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  updateChequeStatus(chequeId, status, actor = 'کاربر') {
    const ch = this.#data.cheques.find((c) => c.id === chequeId && !c.deletedAt);
    if (!ch) return;
    const before = JSON.parse(JSON.stringify(ch));
    ch.status = status;
    ch.version = (ch.version || 1) + 1;
    this.#appendAudit({ by: actor, action: 'status_change', entity: 'cheque', entityId: chequeId, before, after: ch });
    this.#persist(this.#data);
    this.#emit();
  }

  addManualJournal(entry, actor = 'کاربر') {
    const check = Ledger.validateEntry(entry);
    if (!check.ok) throw new Error(check.error);
    this.assertPeriodOpen(entry.date);
    const rec = {
      id: newUuid(),
      date: Dates.parseJalali(entry.date).iso,
      desc: cleanText(entry.desc || 'سند دستی حسابداری', 200),
      lines: entry.lines.map((l) => ({
        account: l.account,
        debit: Money.roundMoney(l.debit || 0),
        credit: Money.roundMoney(l.credit || 0),
      })),
      auto: false,
      ref: { type: 'manual', id: '' },
      createdBy: actor,
      deletedAt: null,
      version: 1,
    };
    this.#data.journal.unshift(rec);
    this.#appendAudit({ by: actor, action: 'create', entity: 'journal', entityId: rec.id, before: null, after: rec });
    this.#persist(this.#data);
    this.#emit();
    return rec;
  }

  adjustInventory(itemInput, actor = 'کاربر') {
    const name = cleanText(itemInput.name, 80);
    if (!name) throw new Error('نام کالا الزامی است.');
    const delta = Math.trunc(Number(toLatinDigits(String(itemInput.qtyDelta ?? 0))) || 0);
    const unitCost = Money.parseToman(itemInput.unitCost || 0);
    if (!unitCost.ok) throw new Error(unitCost.error);

    let item = this.#data.inventory.find((x) => x.id === itemInput.id || (x.sku && x.sku === itemInput.sku));
    const before = item ? JSON.parse(JSON.stringify(item)) : null;
    if (!item) {
      item = {
        id: newUuid(),
        sku: cleanText(itemInput.sku || `SKU-${Math.floor(1000 + Math.random() * 9000)}`, 30),
        name,
        color: cleanText(itemInput.color, 30),
        size: cleanText(itemInput.size, 20),
        qty: Math.max(0, delta),
        avgCost: unitCost.value,
        minQty: Math.max(0, Number(itemInput.minQty) || 2),
        lastMovedDate: toJalaliISO(),
        version: 1,
      };
      this.#data.inventory.unshift(item);
    } else {
      // محاسبه میانگین موزون هنگام ورود خرید جدید
      if (delta > 0 && unitCost.value > 0) {
        const prevVal = item.qty * item.avgCost;
        const addVal = delta * unitCost.value;
        const nextQty = item.qty + delta;
        item.avgCost = nextQty > 0 ? Money.roundMoney((prevVal + addVal) / nextQty) : item.avgCost;
        item.qty = nextQty;
      } else {
        item.qty = Math.max(0, item.qty + delta);
      }
      item.lastMovedDate = toJalaliISO();
      item.version = (item.version || 1) + 1;
    }
    this.#appendAudit({ by: actor, action: before ? 'adjust' : 'create', entity: 'inventory', entityId: item.id, before, after: item });
    this.#persist(this.#data);
    this.#emit();
    return item;
  }

  updateSettings(patch, actor = 'کاربر') {
    const before = JSON.parse(JSON.stringify(this.#data.settings));
    this.#data.settings = {
      ...this.#data.settings,
      ...patch,
      pct: { ...this.#data.settings.pct, ...(patch.pct || {}) },
      commission: {
        ...this.#data.settings.commission,
        ...(patch.commission || {}),
        bySeller: { ...(this.#data.settings.commission?.bySeller || {}), ...(patch.commission?.bySeller || {}) },
      },
      categoryBudgets: {
        ...(this.#data.settings.categoryBudgets || {}),
        ...(patch.categoryBudgets || {}),
      },
    };
    this.#appendAudit({ by: actor, action: 'update_settings', entity: 'settings', entityId: 'acc', before, after: this.#data.settings });
    this.#persist(this.#data);
    this.#emit();
  }

  replaceFromVerifiedBackup(verifiedData, actor = 'کاربر') {
    const prevAudit = [...this.#data.audit];
    const incomingAudit = Array.isArray(verifiedData.audit) ? verifiedData.audit : [];
    const mergedAuditMap = new Map(prevAudit.map((a) => [a.id, a]));
    for (const a of incomingAudit) {
      if (a?.id && !mergedAuditMap.has(a.id)) mergedAuditMap.set(a.id, a);
    }
    this.#data = {
      ...createSeedAccountingData(),
      ...verifiedData,
      audit: Array.from(mergedAuditMap.values()).sort((a, b) => (b.at || 0) - (a.at || 0)),
    };
    this.#appendAudit({ by: actor, action: 'restore_backup', entity: 'accounting', entityId: 'full', before: null, after: { restoredAt: Date.now() } });
    this.#persist(this.#data);
    this.#emit();
  }

  exportSnapshot() {
    return JSON.parse(JSON.stringify(this.#data));
  }

  importSnapshot(snap, { keepLocal = false } = {}) {
    if (!snap || typeof snap !== 'object') return;
    // ادغام فقط‌افزودنی لاگ ممیزی
    const auditMap = new Map((this.#data.audit || []).map((a) => [a.id, a]));
    for (const a of snap.audit || []) {
      if (a?.id && !auditMap.has(a.id)) auditMap.set(a.id, a);
    }
    this.#data = {
      ...this.#data,
      ...(keepLocal ? mergeAccounting(this.#data, snap) : snap),
      audit: Array.from(auditMap.values()).sort((a, b) => (b.at || 0) - (a.at || 0)),
    };
    this.#persist(this.#data);
    this.#emit();
  }
}

const accRepo = new AccountingRepository();

function getAccountingContextHelpers() {
  const crmData = crmRepo.getData();
  return {
    omMap: crmData.om || {},
    cxMap: crmData.cx || {},
  };
}

export {
  detectProductCategory,
  newUuid,
  createDefaultSettings,
  buildSafeCsv,
  getAccountingContextHelpers,
  ConflictError,
  PeriodLockedError,
  PAYMENT_METHOD_KEYS,
  INSTALLMENT_PLATFORMS,
  EXPENSE_CATEGORIES,
  RETURN_REASONS,
  CHART_OF_ACCOUNTS,
  PRODUCT_CATEGORIES,
  Money,
  Dates,
  Validator,
  Calc,
  Ledger,
  Reports,
  BackupCrypto,
  accRepo,
};
