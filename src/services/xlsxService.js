/**
 * سرویس استاندارد خواندن و نوشتن فایل اکسل (.xlsx و .csv) بدون هیچ کتابخانه خارجی
 *
 * ویژگی‌ها:
 * - خواندن فایل‌های .xlsx با DecompressionStream استاندارد مرورگر و DOMParser
 * - خواندن فایل‌های .csv (UTF-8)
 * - ساخت فایل نمونه استاندارد .xlsx (قالب ورود سفارش و قالب گزارش PBX)
 * - محافظت در برابر Formula Injection در خروجی‌ها
 */

import { cleanText, sanitizeCsvCell, uid } from '../core/security.js';
import { normalizePhone, parseAmount, toJalaliISO, normalizePersian } from '../core/jalali.js';
import { downloadBlob } from './importExport.js';

/**
 * خواندن متن ورودی CSV به آرایه دوبعدی
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

/**
 * باز کردن فایل ZIP/XLSX با DecompressionStream استاندارد مرورگر
 * @param {ArrayBuffer} buffer
 * @returns {Promise<Map<string, string>>}
 */
async function unzipTextEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const entries = new Map();

  // یافتن End of Central Directory (EOCD)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('ساختار فایل اکسل (.xlsx) معتبر نیست.');

  const cdCount = view.getUint16(eocdOffset + 10, true);
  let cdPos = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');

  for (let idx = 0; idx < cdCount; idx += 1) {
    if (view.getUint32(cdPos, true) !== 0x02014b50) break;
    const method = view.getUint16(cdPos + 10, true);
    const compSize = view.getUint32(cdPos + 20, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    const localOffset = view.getUint32(cdPos + 42, true);
    const name = decoder.decode(bytes.subarray(cdPos + 46, cdPos + 46 + nameLen));
    cdPos += 46 + nameLen + extraLen + commentLen;

    if (!name.endsWith('.xml')) continue;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, decoder.decode(rawSlice));
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate-raw');
      const stream = new Blob([rawSlice]).stream().pipeThrough(ds);
      const outBuf = await new Response(stream).arrayBuffer();
      entries.set(name, decoder.decode(outBuf));
    }
  }
  return entries;
}

function colRefToIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/gi, '').toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, n - 1);
}

/**
 * خواندن شیت اول فایل .xlsx یا .csv به آرایه‌ای از ردیف‌ها
 * @param {File} file
 * @returns {Promise<string[][]>}
 */
async function readSpreadsheetFile(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    return parseCsvRows(await file.text());
  }
  if (!name.endsWith('.xlsx')) {
    throw new Error('لطفاً فایل با فرمت استاندارد .xlsx یا .csv انتخاب کنید.');
  }

  const entries = await unzipTextEntries(await file.arrayBuffer());
  const parser = new DOMParser();

  // رشته مشترک (Shared Strings)
  const sharedStrings = [];
  const ssXml = entries.get('xl/sharedStrings.xml');
  if (ssXml) {
    const ssDoc = parser.parseFromString(ssXml, 'application/xml');
    ssDoc.querySelectorAll('si').forEach((si) => {
      const parts = Array.from(si.querySelectorAll('t')).map((t) => t.textContent || '');
      sharedStrings.push(parts.join(''));
    });
  }

  const sheetXml =
    entries.get('xl/worksheets/sheet1.xml') ||
    Array.from(entries.entries()).find(([k]) => k.startsWith('xl/worksheets/sheet'))?.[1];
  if (!sheetXml) throw new Error('هیچ شیت قابل خواندنی در فایل اکسل یافت نشد.');

  const sheetDoc = parser.parseFromString(sheetXml, 'application/xml');
  const rows = [];
  sheetDoc.querySelectorAll('sheetData > row').forEach((rowEl) => {
    const outRow = [];
    rowEl.querySelectorAll('c').forEach((cellEl) => {
      const idx = colRefToIndex(cellEl.getAttribute('r'));
      const type = cellEl.getAttribute('t');
      let value = '';
      if (type === 's') {
        const sIdx = Number(cellEl.querySelector('v')?.textContent || 0);
        value = sharedStrings[sIdx] ?? '';
      } else if (type === 'inlineStr') {
        value = cellEl.querySelector('is t')?.textContent || '';
      } else {
        value = cellEl.querySelector('v')?.textContent || '';
      }
      outRow[idx] = String(value).trim();
    });
    if (outRow.some((v) => v && v.trim() !== '')) {
      rows.push(outRow.map((v) => v ?? ''));
    }
  });
  return rows;
}

/**
 * تبدیل ردیف‌های اکسل/CSV به پیش‌نویس سفارش‌های آماده بررسی و تأیید
 */
function mapRowsToDraftOrders(rows, defaults = {}) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(h));

  const findCol = (keywords) =>
    headers.findIndex((h) => keywords.some((kw) => h.includes(normalizePersian(kw))));

  const colName = findCol(['نام', 'مشتری', 'گیرنده', 'name', 'customer']);
  const colPhone = findCol(['موبایل', 'تلفن', 'شماره', 'phone', 'mobile']);
  const colCity = findCol(['شهر', 'مقصد', 'city']);
  const colAddress = findCol(['ادرس', 'آدرس', 'نشانی', 'address']);
  const colProduct = findCol(['محصول', 'کالا', 'مدل', 'product', 'item']);
  const colColor = findCol(['رنگ', 'color']);
  const colSize = findCol(['سایز', 'اندازه', 'size']);
  const colAmount = findCol(['مبلغ', 'قیمت', 'فروش', 'amount', 'price']);
  const colDeposit = findCol(['بیعانه', 'دریافتی', 'پیش پرداخت', 'deposit']);
  const colSeller = findCol(['فروشنده', 'اپراتور', 'seller']);
  const colSupplier = findCol(['تامین', 'تأمین', 'تولیدی', 'supplier']);
  const colDate = findCol(['تاریخ', 'date']);
  const colBarcode = findCol(['بارکد', 'رهگیری', 'پست', 'barcode']);
  const colNotes = findCol(['یادداشت', 'توضیح', 'note']);

  const drafts = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const get = (idx, fallback = '') => (idx >= 0 ? cleanText(r[idx], 220) : fallback);
    const customerName = get(colName >= 0 ? colName : 0);
    const phone = normalizePhone(get(colPhone >= 0 ? colPhone : 1));
    const product = get(colProduct >= 0 ? colProduct : 3);
    if (!customerName && !phone && !product) continue;

    const amount = parseAmount(get(colAmount >= 0 ? colAmount : 4, '0'));
    const depositRaw = colDeposit >= 0 ? get(colDeposit) : '';
    const deposit = depositRaw ? parseAmount(depositRaw) : amount;

    drafts.push({
      id: uid('imp'),
      approved: true,
      date: get(colDate) || toJalaliISO(),
      customerName: customerName || 'بدون نام',
      phone,
      city: get(colCity >= 0 ? colCity : 2),
      address: get(colAddress),
      product: product || 'محصول چرم طبیعی',
      color: get(colColor) || defaults.color || '',
      size: get(colSize) || defaults.size || '',
      amount,
      deposit,
      seller: get(colSeller) || defaults.seller || '',
      supplier: get(colSupplier) || defaults.supplier || '',
      barcode: get(colBarcode).replace(/\D/g, '').slice(0, 24),
      notes: get(colNotes),
    });
  }
  return drafts;
}

/**
 * پارس مدت مکالمه از عدد ثانیه یا قالب HH:MM:SS / MM:SS
 */
function parsePbxDurationSec(raw) {
  const s = String(raw ?? '').trim().replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  if (!s) return 0;
  if (s.includes(':')) {
    const parts = s.split(':').map((p) => Number(p.replace(/\D/g, '')) || 0);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  const n = Number(s.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * استخراج تاریخ شمسی و ساعت HH:MM از ردیف PBX (حتی اگر در یک ستون ترکیبی باشد)
 */
function parsePbxDateAndTime(rawDate, rawTime) {
  const toLatin = (v) => String(v ?? '').replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const dStr = toLatin(rawDate).replace(/-/g, '/').trim();
  const tStr = toLatin(rawTime).trim();

  let date = '';
  const jm = dStr.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (jm) {
    const y = Number(jm[1]);
    const mo = String(Number(jm[2])).padStart(2, '0');
    const da = String(Number(jm[3])).padStart(2, '0');
    if (y >= 1900 && y <= 2100) {
      date = toJalaliISO(new Date(y, Number(mo) - 1, Number(da)));
    } else {
      date = `${y}/${mo}/${da}`;
    }
  } else {
    date = cleanText(dStr, 20) || toJalaliISO();
  }

  let time = '';
  for (const cand of [tStr, dStr]) {
    const tm = cand.match(/(?:^|\s|T)(\d{1,2}):(\d{2})(?::\d{2})?/);
    if (tm) {
      const hh = Number(tm[1]);
      const mm = Number(tm[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        break;
      }
    }
  }
  return { date, time };
}

/**
 * تبدیل ردیف‌های گزارش خط تلفن PBX به تماس‌های CRM
 */
function mapRowsToPbxCalls(rows, defaultOperator = 'اپراتور خط') {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const headers = rows[0].map((h) => normalizePersian(h));
  const findCol = (kws) => headers.findIndex((h) => kws.some((k) => h.includes(normalizePersian(k))));

  const cDate = findCol(['تاریخ', 'date', 'زمان']);
  const cTime = findCol(['ساعت', 'time']);
  const cPhone = findCol(['شماره', 'مبدا', 'تماس گیرنده', 'caller', 'phone', 'src']);
  const cStatus = findCol(['وضعیت', 'نتیجه', 'disposition', 'status']);
  const cDur = findCol(['مدت', 'ثانیه', 'duration', 'billsec']);
  const cName = findCol(['نام', 'مشتری', 'name']);
  const cOp = findCol(['داخلی', 'اپراتور', 'کارشناس', 'ext', 'extension', 'operator', 'agent', 'dst']);
  const cDir = findCol(['جهت', 'نوع تماس', 'نوع', 'direction', 'type']);

  const list = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const phone = normalizePhone(r[cPhone >= 0 ? cPhone : 0]);
    if (!phone) continue;
    const statusRaw = normalizePersian(cStatus >= 0 ? r[cStatus] : '');
    const dur = parsePbxDurationSec(cDur >= 0 ? r[cDur] : '0');
    const dirRaw = normalizePersian(cDir >= 0 ? r[cDir] : '');
    const direction =
      dirRaw.includes('خروجی') || dirRaw.includes('outbound') || dirRaw.includes('ارسال')
        ? 'outbound'
        : 'inbound';

    const missed =
      statusRaw.includes('از دست') ||
      statusRaw.includes('بی پاسخ') ||
      statusRaw.includes('عدم پاسخ') ||
      statusRaw.includes('no answer') ||
      statusRaw.includes('missed') ||
      statusRaw.includes('busy') ||
      statusRaw.includes('failed') ||
      (direction === 'inbound' && cDur >= 0 && dur === 0 && !statusRaw.includes('پاسخ') && !statusRaw.includes('answer'));

    const { date, time } = parsePbxDateAndTime(cDate >= 0 ? r[cDate] : '', cTime >= 0 ? r[cTime] : '');
    const opVal = cOp >= 0 ? cleanText(r[cOp], 50) : '';
    const operator = opVal || defaultOperator;

    list.push({
      id: uid('pbx'),
      date,
      time,
      ts: null,
      operator,
      customerName: cleanText(cName >= 0 ? r[cName] : '', 80) || (direction === 'outbound' ? 'تماس خروجی خط تلفن' : 'تماس ورودی خط تلفن'),
      phone,
      topic: 'تماس خط تلفن (PBX)',
      result: missed ? 'بی‌پاسخ' : 'پاسخ داده شد',
      followUpDate: missed ? date : '',
      followUpDone: !missed,
      missed,
      direction,
      durationSec: dur,
      summary: missed ? 'تماس از دست رفته ثبت‌شده از فایل PBX (نیازمند تماس مجدد)' : `مکالمه خط تلفن (${dur} ثانیه)`,
    });
  }
  return list;
}

/**
 * دانلود فایل قالب استاندارد ورود سفارش (CSV UTF-8 آماده باز شدن در اکسل)
 */
function downloadSampleOrdersTemplate() {
  const headers = [
    'نام مشتری', 'موبایل', 'شهر', 'آدرس', 'محصول', 'رنگ', 'سایز',
    'مبلغ', 'بیعانه', 'فروشنده', 'تأمین‌کننده', 'تاریخ', 'بارکد', 'یادداشت',
  ];
  const sample = [
    'علی محمدی', '09121112233', 'تهران', 'تهران، ونک، خیابان ملاصدرا',
    'کفش آکسفورد چرم گاوی', 'مشکی', '42', '4950000', '4950000',
    'فرشته', 'کارگاه مرکزی', toJalaliISO(), '', 'نمونه قابل ویرایش',
  ];
  const csv =
    '\uFEFF' +
    [headers.map(sanitizeCsvCell).join(','), sample.map(sanitizeCsvCell).join(',')].join('\r\n');
  downloadBlob('emperor-orders-template.csv', csv, 'text/csv;charset=utf-8');
}

export {
  parseCsvRows,
  readSpreadsheetFile,
  mapRowsToDraftOrders,
  mapRowsToPbxCalls,
  downloadSampleOrdersTemplate,
};
