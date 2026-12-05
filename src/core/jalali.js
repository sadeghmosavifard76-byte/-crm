/**
 * ابزارهای بومی فارسی: اعداد، مبلغ تومان، شماره موبایل ایران، بارکد پست و تقویم شمسی (جلالی)
 */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/**
 * تبدیل اعداد فارسی و عربی به لاتین برای پردازش و ذخیره استاندارد
 * @param {unknown} input
 * @returns {string}
 */
function toLatinDigits(input) {
  return String(input ?? '')
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

/**
 * نمایش اعداد به فارسی با جداکننده هزارگان
 * @param {number|string} num
 * @returns {string}
 */
function faNumber(num) {
  const n = Number(toLatinDigits(num).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(n)) return '۰';
  return n.toLocaleString('fa-IR');
}

/**
 * نمایش مبلغ به تومان
 * @param {number|string} amount
 * @returns {string}
 */
function formatToman(amount) {
  return `${faNumber(Math.round(Number(amount) || 0))} تومان`;
}

/**
 * پارس عدد تمیز از ورودی کاربر (با حذف کاما و حروف اضافه)
 * @param {unknown} val
 * @returns {number}
 */
function parseAmount(val) {
  const cleaned = toLatinDigits(val).replace(/[^\d.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

/**
 * نرمال‌سازی شماره موبایل ایران به قالب استاندارد 09XXXXXXXXX
 * @param {unknown} raw
 * @returns {string}
 */
function normalizePhone(raw) {
  let digits = toLatinDigits(raw).replace(/\D/g, '');
  if (digits.startsWith('0098')) digits = digits.slice(4);
  else if (digits.startsWith('98') && digits.length >= 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('9')) digits = `0${digits}`;
  return digits;
}

/**
 * تبدیل شماره موبایل به قالب بین‌المللی 989XXXXXXXXX برای واتساپ/تلگرام/تماس
 * @param {string} raw
 * @returns {string}
 */
function toIntlPhone(raw) {
  const local = normalizePhone(raw);
  if (local.length === 11 && local.startsWith('09')) {
    return `98${local.slice(1)}`;
  }
  return local;
}

/**
 * نرمال‌سازی متن فارسی برای جستجوی هوشمند (یکسان‌سازی ی/ك، حذف نیم‌فاصله و اعراب)
 * @param {unknown} text
 * @returns {string}
 */
function normalizePersian(text) {
  return toLatinDigits(text)
    .replace(/[يئ]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[\u200c\u200d\u064B-\u065F\u0670]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * اعتبارسنجی کد رهگیری ۲۴ رقمی شرکت ملی پست ایران
 * @param {unknown} code
 * @returns {{ valid: boolean, normalized: string, reason: string }}
 */
function validateIranPostBarcode(code) {
  const normalized = toLatinDigits(code).replace(/\D/g, '');
  if (!normalized) {
    return { valid: false, normalized: '', reason: 'کد رهگیری خالی است' };
  }
  if (normalized.length !== 24) {
    return {
      valid: false,
      normalized,
      reason: `کد پست باید ۲۴ رقم باشد (فعلی: ${faNumber(normalized.length)} رقم)`,
    };
  }
  return { valid: true, normalized, reason: 'معتبر' };
}

/**
 * تاریخ امروز به قالب جلالی استاندارد YYYY/MM/DD (با ارقام لاتین برای مرتب‌سازی دقیق)
 * @param {Date} date
 * @returns {string}
 */
function toJalaliISO(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-persian', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '1405';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
  } catch {
    return date.toISOString().slice(0, 10).replace(/-/g, '/');
  }
}

/**
 * نمایش خوانای تاریخ شمسی برای کاربر
 * @param {string} jalaliIso
 * @returns {string}
 */
function displayJalali(jalaliIso) {
  if (!jalaliIso) return '—';
  return String(jalaliIso).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}

/**
 * نمایش تاریخ و روز هفته امروز به فارسی
 * @returns {string}
 */
function todayLongPersian() {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date());
  } catch {
    return displayJalali(toJalaliISO());
  }
}

/**
 * محاسبه فاصله تقریبی روز تا تولد بعدی بر اساس ماه/روز شمسی (MM/DD)
 * @param {string} birthJalali مثال: 1375/09/14 یا 09/14
 * @returns {number|null}
 */
function daysUntilJalaliBirthday(birthJalali) {
  const norm = toLatinDigits(birthJalali).replace(/-/g, '/').trim();
  const match = norm.match(/(?:\d{4}\/)?(\d{1,2})\/(\d{1,2})/);
  if (!match) return null;
  const bm = Number(match[1]);
  const bd = Number(match[2]);
  if (bm < 1 || bm > 12 || bd < 1 || bd > 31) return null;

  const [, tm, td] = toJalaliISO().split('/').map(Number);
  const toDayOfYear = (m, d) => (m <= 6 ? (m - 1) * 31 + d : 186 + (m - 7) * 30 + d);
  const diff = toDayOfYear(bm, bd) - toDayOfYear(tm, td);
  return diff >= 0 ? diff : diff + 365;
}

/**
 * تبدیل دقیق تاریخ شمسی (جلالی) به میلادی [gy, gm, gd]
 * @param {number} jy
 * @param {number} jm
 * @param {number} jd
 * @returns {[number, number, number]}
 */
function jalaliToGregorian(jy, jm, jd) {
  let y = Number(jy);
  const m = Number(jm);
  const d = Number(jd);
  let gy;
  if (y > 979) {
    gy = 1600;
    y -= 979;
  } else {
    gy = 621;
  }
  let days =
    365 * y +
    Math.floor(y / 33) * 8 +
    Math.floor(((y % 33) + 3) / 4) +
    78 +
    d +
    (m < 7 ? (m - 1) * 31 : (m - 7) * 30 + 186);
  gy += 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const salA = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm;
  for (gm = 0; gm < 13; gm++) {
    const v = salA[gm];
    if (gd <= v) break;
    gd -= v;
  }
  return [gy, gm, gd];
}

export {
  toLatinDigits,
  faNumber,
  formatToman,
  parseAmount,
  normalizePhone,
  toIntlPhone,
  normalizePersian,
  validateIranPostBarcode,
  toJalaliISO,
  displayJalali,
  todayLongPersian,
  daysUntilJalaliBirthday,
  jalaliToGregorian,
};
