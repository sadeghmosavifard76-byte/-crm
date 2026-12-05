/**
 * موتور هسته ماژول «سفارشات» — امپراطور چرم (مراحل ۱، ۵، ۶ و ۱۰)
 *
 * شامل:
 * - مدل داده یکپارچه سفارش و متادیتا (oc, cc, ws, rt, del, dby, notes, flags, edits, pk, match_reason, parcel, delay)
 * - همگام‌سازی کامل با کلیدهای محلی مرجع (hc_extra, hc_ships, hc_notes, hc_flags, hc_log, hc_om, hc_lists, hc_oedits, hc_tpl, hc_pk, hc_codes)
 * - تخصیص یکتا و ثابت کد سفارش (oc از ۱۰۰۱ بر اساس زودترین تاریخ) و کد مشتری (cc)
 * - الگوریتم دقیق تطبیق مرسولات پستی (scoreOne, matchAll, applyMatch) با امتیازدهی ۱۰۰/۹۰/۸۰/۷۰/۶۰/۵۰/۴۰ و قید یک بارکد = یک سفارش
 * - تشخیص خودکار شهر از آدرس، برچسب‌زنی خودکار نیاز به بررسی، و ابزار انتقال داده از فایل پشتیبان اپ مرجع با پیش‌نمایش و برگشت
 */

import { cleanText, safeJsonParse, uid } from './security.js';
import { toLatinDigits, normalizePersian, toJalaliISO, validateIranPostBarcode } from './jalali.js';
import { crmRepo, toCanonicalPhone, formatDisplayPhone, daysBetweenJalali, orderAmountToman } from './crmEngine.js';

const LEGACY_ORDER_KEYS = Object.freeze({
  extra: 'hc_extra',
  ships: 'hc_ships',
  notes: 'hc_notes',
  flags: 'hc_flags',
  log: 'hc_log',
  om: 'hc_om',
  lists: 'hc_lists',
  edits: 'hc_oedits',
  tpl: 'hc_tpl',
  pk: 'hc_pk',
  codes: 'hc_codes',
});

const SHIP_STATUSES = Object.freeze({
  shipped: { key: 'shipped', label: 'ارسال‌شده', tone: 'ok' },
  suspicious: { key: 'suspicious', label: 'مشکوک', tone: 'gold' },
  unshipped: { key: 'unshipped', label: 'ارسال‌نشده', tone: 'warn' },
  hist: { key: 'hist', label: 'سابقه فروش', tone: 'muted' },
});

const WORK_STATUSES = Object.freeze({
  review: { key: 'review', label: 'در حال بررسی', tone: 'warn' },
  transit: { key: 'transit', label: 'در حال ارسال', tone: 'info' },
  sent: { key: 'sent', label: 'ارسال شده', tone: 'ok' },
  cancelled: { key: 'cancelled', label: 'کنسل شده', tone: 'bad' },
});

const FOLLOWUP_STATUSES = Object.freeze({
  '': { label: 'بدون پیگیری', tone: 'muted' },
  need: { label: 'نیاز به پیگیری', tone: 'bad' },
  waiting: { label: 'منتظر پاسخ مشتری', tone: 'warn' },
  done: { label: 'پیگیری انجام شد', tone: 'ok' },
});

const REVIEW_TAGS = Object.freeze([
  'احتمال تکراری',
  'بیعانه',
  'نام/تلفن پیدا نشد',
  'بدون توضیحات',
  'حساب اکسل با متن فرق دارد',
  'لینک',
]);

const IRAN_CITIES = Object.freeze([
  'تهران', 'مشهد', 'اصفهان', 'کرج', 'شیراز', 'تبریز', 'قم', 'اهواز', 'کرمانشاه', 'ارومیه',
  'رشت', 'زاهدان', 'همدان', 'کرمان', 'یزد', 'اردبیل', 'بندرعباس', 'اراک', 'اسلامشهر', 'زنجان',
  'سنندج', 'قزوین', 'خرم‌آباد', 'گرگان', 'ساری', 'بجنورد', 'بوشهر', 'بیرجند', 'ایلام', 'شهرکرد',
  'یاسوج', 'سمنان', 'کاشان', 'نیشابور', 'دزفول', 'بابل', 'آمل', 'قائم‌شهر', 'خمینی‌شهر', 'نجف‌آباد',
  'سبزوار', 'سیرجان', 'بروجرد', 'آبادان', 'خرمشهر', 'ورامین', 'پاکدشت', 'شهریار', 'قدس', 'ملارد',
  'پردیس', 'دماوند', 'لاهیجان', 'انزلی', 'چالوس', 'نوشهر', 'رامسر', 'تنکابن', 'کیش', 'قشم',
  'مراغه', 'مرند', 'خوی', 'میاندوآب', 'مهاباد', 'بوکان', 'سقز', 'بانه', 'مریوان', 'جهرم',
  'مرودشت', 'فسا', 'کازرون', 'لار', 'رفسنجان', 'جیرفت', 'بم', 'شاهرود', 'دامغان', 'تربت حیدریه',
]);

function readLs(key, fallback) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeLs(key, val) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(val));
  } catch {
    // ignore quota errors
  }
}

/* ============================================================================
 * ۱. نرمال‌سازی، تشخیص شهر و اعتبارسنجی
 * ============================================================================ */

function normalizeSellerCode(raw) {
  const s = cleanText(raw, 60);
  if (!s) return 'نامشخص';
  const map = { F: 'فرشته', B: 'بنفشه', K: 'کیمیا', FB: 'فرشته + بنفشه' };
  return map[s.toUpperCase()] || s;
}

function detectCityFromAddress(address = '', explicitCity = '') {
  const cleanExplicit = cleanText(explicitCity, 40);
  if (cleanExplicit && cleanExplicit !== '—' && cleanExplicit !== 'نامشخص') return cleanExplicit;
  const norm = normalizePersian(address);
  if (!norm) return '';
  for (const city of IRAN_CITIES) {
    if (norm.includes(normalizePersian(city))) return city;
  }
  return '';
}

function parseSuppliersList(raw, fallbackSingle = '') {
  if (Array.isArray(raw)) {
    const arr = raw.map((x) => cleanText(x, 60)).filter(Boolean);
    if (arr.length) return Array.from(new Set(arr));
  }
  const text = cleanText(typeof raw === 'string' && raw ? raw : fallbackSingle, 160);
  if (!text) return [];
  return Array.from(
    new Set(
      text
        .split(/[+،,|/]/)
        .map((x) => cleanText(x, 60))
        .filter(Boolean)
    )
  );
}

function getShipStatus(order) {
  if (!order) return 'unshipped';
  if (order.shipStatus && SHIP_STATUSES[order.shipStatus]) return order.shipStatus;
  if (order.status === 'hist') return 'hist';
  if (order.status === 'suspicious') return 'suspicious';
  if (order.status === 'shipped' || order.status === 'delivered' || Boolean(order.parcel?.barcode || order.barcode)) {
    return 'shipped';
  }
  return 'unshipped';
}

function getDefaultWorkStatus(order) {
  if (!order) return 'review';
  if (order.status === 'cancelled') return 'cancelled';
  if (getShipStatus(order) === 'shipped') return 'sent';
  if (order.status === 'packing') return 'transit';
  return 'review';
}

function getEffectiveWorkStatus(order, omEntry = null) {
  const om = omEntry || ordersMetaRepo.getOm(order?.id);
  if (om?.ws && WORK_STATUSES[om.ws]) return om.ws;
  return getDefaultWorkStatus(order);
}

function isOrderArchived(order, omEntry = null) {
  const om = omEntry || ordersMetaRepo.getOm(order?.id);
  return Boolean(order?.archived || om?.del);
}

function computeOrderDelayDays(orderDate, parcelDate) {
  if (!orderDate || !parcelDate) return null;
  const d = daysBetweenJalali(orderDate, parcelDate);
  return Number.isFinite(d) ? d : null;
}

/**
 * اعتبارسنجی ورودی فرم ثبت/ویرایش سفارش
 */
function validateOrderInput({ date, customerName, product, amount, postalCode = '', postal_code = '', barcode = '' }) {
  const cleanDate = toLatinDigits(String(date || '')).trim().replace(/-/g, '/');
  if (!/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(cleanDate)) {
    return { ok: false, error: 'تاریخ سفارش باید به فرمت شمسی YYYY/MM/DD باشد (مثلاً 1405/09/20).' };
  }
  const [, mo, da] = cleanDate.split('/').map(Number);
  if (mo < 1 || mo > 12 || da < 1 || da > (mo <= 6 ? 31 : 30)) {
    return { ok: false, error: 'ماه یا روز تاریخ شمسی معتبر نیست.' };
  }
  if (!cleanText(customerName, 80)) {
    return { ok: false, error: 'نام مشتری الزامی است.' };
  }
  if (!cleanText(product, 140)) {
    return { ok: false, error: 'نام محصول الزامی است.' };
  }
  const numAmount = Number(toLatinDigits(String(amount ?? 0)).replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(numAmount) || numAmount < 0 || numAmount > 50_000_000_000) {
    return { ok: false, error: 'مبلغ سفارش باید عدد صحیح غیرمنفی و معتبر باشد.' };
  }
  const cleanPostal = toLatinDigits(String(postalCode || postal_code || '')).replace(/\D/g, '');
  if (cleanPostal && cleanPostal.length !== 10) {
    return { ok: false, error: 'کدپستی ایران باید دقیقاً ۱۰ رقم باشد (یا خالی بگذارید).' };
  }
  const cleanBarcode = toLatinDigits(String(barcode || '')).replace(/\D/g, '');
  const barcodeWarning =
    cleanBarcode && cleanBarcode.length !== 24
      ? `هشدار: بارکد واردشده ${cleanBarcode.length} رقم است (استاندارد پست ۲۴ رقم است).`
      : '';
  const normalizedDate = `${cleanDate.split('/')[0]}/${String(mo).padStart(2, '0')}/${String(da).padStart(2, '0')}`;
  return {
    ok: true,
    normalizedDate,
    amount: Math.round(numAmount),
    postalCode: cleanPostal,
    barcode: cleanBarcode,
    barcodeWarning,
    normalized: {
      date: normalizedDate,
      amount: Math.round(numAmount),
      postal_code: cleanPostal,
      barcode: cleanBarcode,
    },
  };
}

/**
 * برچسب‌زنی خودکار نیاز به بررسی روی سفارش (مرحله ۵)
 */
function autoTagOrder(order, existingOrders = []) {
  const tags = new Set(Array.isArray(order.tags) ? order.tags : []);
  const phone = toCanonicalPhone(order.phone);
  const name = cleanText(order.customerName || order.name, 80);

  if (!name || !phone) {
    tags.add('نام/تلفن پیدا نشد');
  }
  if (!cleanText(order.notes || order.description || order.address, 200)) {
    tags.add('بدون توضیحات');
  }
  const amt = orderAmountToman(order);
  const dep = Number(order.deposit) || 0;
  if (order.paymentMethod === 'deposit' || (dep > 0 && amt > 0 && dep < amt)) {
    tags.add('بیعانه');
  }
  if (order.excelAmountMismatch) {
    tags.add('حساب اکسل با متن فرق دارد');
  }
  if (order.src === 'link') {
    tags.add('لینک');
  }

  // بررسی احتمال تکراری (همین تلفن + محصول مشابه در بازه ۷ روز)
  if (phone && order.date) {
    const prodNorm = normalizePersian(order.product || '');
    const dup = existingOrders.some((other) => {
      if (!other || other.id === order.id || isOrderArchived(other)) return false;
      if (toCanonicalPhone(other.phone) !== phone) return false;
      const d = Math.abs(daysBetweenJalali(other.date, order.date));
      if (!Number.isFinite(d) || d > 7) return false;
      return !prodNorm || normalizePersian(other.product || '') === prodNorm;
    });
    if (dup) tags.add('احتمال تکراری');
  }

  return Array.from(tags);
}

/* ============================================================================
 * ۲. مخزن متادیتای سفارش‌ها و کدگذاری یکتا و ثابت (oc و cc)
 * ============================================================================ */

class OrdersMetaRepository {
  #notes = {};
  #flags = {};
  #edits = {};
  #om = {};
  #pk = {};
  #codes = { orderCodes: {}, nextOc: 1001 };
  #matchEligibleSuppliers = ['همراه چرم', 'کارگاه مرکزی'];
  #linkConfig = { formUrl: '' };
  #listeners = new Set();

  constructor() {
    this.#load();
  }

  #load() {
    this.#notes = readLs(LEGACY_ORDER_KEYS.notes, {}) || {};
    this.#flags = readLs(LEGACY_ORDER_KEYS.flags, {}) || {};
    this.#edits = readLs(LEGACY_ORDER_KEYS.edits, {}) || {};
    this.#om = readLs(LEGACY_ORDER_KEYS.om, {}) || {};
    this.#pk = readLs(LEGACY_ORDER_KEYS.pk, {}) || {};
    const savedCodes = readLs(LEGACY_ORDER_KEYS.codes, null);
    if (savedCodes && typeof savedCodes === 'object') {
      this.#codes = {
        orderCodes: savedCodes.orderCodes || savedCodes.o || {},
        nextOc: Number(savedCodes.nextOc || savedCodes.no || 1001),
      };
    }
    const savedLists = readLs(LEGACY_ORDER_KEYS.lists, null);
    if (savedLists && Array.isArray(savedLists.matchEligibleSuppliers) && savedLists.matchEligibleSuppliers.length) {
      this.#matchEligibleSuppliers = savedLists.matchEligibleSuppliers;
    }
    if (savedLists && typeof savedLists.linkFormUrl === 'string') {
      this.#linkConfig.formUrl = savedLists.linkFormUrl;
    }
  }

  #emit() {
    for (const fn of this.#listeners) fn();
  }

  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  getOm(orderId) {
    return (orderId && this.#om[orderId]) || {};
  }

  setOm(orderId, patch) {
    if (!orderId) return {};
    this.#om[orderId] = { ...(this.#om[orderId] || {}), ...patch, u: Date.now() };
    writeLs(LEGACY_ORDER_KEYS.om, this.#om);
    // همگام‌سازی همزمان با crmRepo.om برای یکپارچگی کامل با CRM و حسابداری
    try {
      crmRepo.setOrderMeta(orderId, patch);
    } catch {
      // ignore if crmRepo unavailable
    }
    this.#emit();
    return this.#om[orderId];
  }

  setArchived(orderId, archived, actor = '') {
    if (!orderId) return {};
    const patch = archived
      ? { del: true, dby: cleanText(actor, 60) }
      : { del: false, restoredAt: Date.now() };
    return this.setOm(orderId, patch);
  }

  getNote(orderId) {
    return (orderId && this.#notes[orderId]) || { s: '', t: '', u: 0 };
  }

  setNote(orderId, { s = '', t = '' }) {
    if (!orderId) return null;
    const entry = { s: cleanText(s, 24), t: cleanText(t, 600), u: Date.now() };
    this.#notes[orderId] = entry;
    writeLs(LEGACY_ORDER_KEYS.notes, this.#notes);
    this.#emit();
    return entry;
  }

  isFlagged(orderId, orderObj = null) {
    if (orderId && this.#flags[orderId] !== undefined) return Boolean(this.#flags[orderId]);
    return Boolean(orderObj?.flagged);
  }

  setFlag(orderId, val) {
    if (!orderId) return false;
    const next = Boolean(val);
    this.#flags[orderId] = next;
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    this.#emit();
    return next;
  }

  toggleFlag(orderId, fallbackVal = false) {
    if (!orderId) return false;
    const next = !this.isFlagged(orderId, { flagged: fallbackVal });
    this.#flags[orderId] = next;
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    this.#emit();
    return next;
  }

  getEdits(orderId) {
    return (orderId && Array.isArray(this.#edits[orderId]) ? this.#edits[orderId] : []);
  }

  recordEdit(orderId, actor, summary, diff = null) {
    if (!orderId) return;
    if (!Array.isArray(this.#edits[orderId])) this.#edits[orderId] = [];
    this.#edits[orderId].unshift({
      at: Date.now(),
      by: cleanText(actor || 'کاربر', 60),
      summary: cleanText(summary, 200),
      diff,
    });
    if (this.#edits[orderId].length > 30) this.#edits[orderId].length = 30;
    writeLs(LEGACY_ORDER_KEYS.edits, this.#edits);
    this.#emit();
  }

  isPacked(orderId) {
    return Boolean(orderId && this.#pk[orderId]);
  }

  togglePacked(orderId) {
    if (!orderId) return false;
    const next = !this.#pk[orderId];
    if (next) this.#pk[orderId] = Date.now();
    else delete this.#pk[orderId];
    writeLs(LEGACY_ORDER_KEYS.pk, this.#pk);
    this.#emit();
    return next;
  }

  getMatchEligibleSuppliers() {
    return [...this.#matchEligibleSuppliers];
  }

  setMatchEligibleSuppliers(arr) {
    const clean = (Array.isArray(arr) ? arr : []).map((x) => cleanText(x, 60)).filter(Boolean);
    if (clean.length) {
      this.#matchEligibleSuppliers = Array.from(new Set(clean));
      const lists = readLs(LEGACY_ORDER_KEYS.lists, {}) || {};
      lists.matchEligibleSuppliers = this.#matchEligibleSuppliers;
      writeLs(LEGACY_ORDER_KEYS.lists, lists);
      this.#emit();
    }
  }

  getLinkFormUrl() {
    return this.#linkConfig.formUrl || '';
  }

  setLinkFormUrl(url) {
    this.#linkConfig.formUrl = cleanText(url, 300);
    const lists = readLs(LEGACY_ORDER_KEYS.lists, {}) || {};
    lists.linkFormUrl = this.#linkConfig.formUrl;
    writeLs(LEGACY_ORDER_KEYS.lists, lists);
    this.#emit();
  }

  /**
   * تخصیص یکتا و ثابت کد سفارش (oc از ۱۰۰۱ بر اساس زودترین تاریخ) و کد مشتری (cc)
   * کدها پس از تخصیص هرگز تغییر نمی‌کنند.
   */
  ensureOrderCodes(orders = []) {
    let changed = false;
    let maxAssigned = Math.max(1000, Number(this.#codes.nextOc || 1001) - 1);

    for (const val of Object.values(this.#codes.orderCodes)) {
      const n = Number(val);
      if (Number.isInteger(n) && n > maxAssigned) maxAssigned = n;
    }
    for (const o of orders) {
      const existingCode = Number(o.oc || o.code);
      if (Number.isInteger(existingCode) && existingCode >= 1001) {
        if (!this.#codes.orderCodes[o.id]) {
          const alreadyUsed = Object.values(this.#codes.orderCodes).includes(existingCode);
          if (!alreadyUsed) {
            this.#codes.orderCodes[o.id] = existingCode;
            if (existingCode > maxAssigned) maxAssigned = existingCode;
            changed = true;
          }
        }
      }
    }

    // سفارش‌های بدون کد بر اساس زودترین تاریخ مرتب شده و شماره می‌خورند
    const unassigned = orders
      .filter((o) => o && o.id && !this.#codes.orderCodes[o.id])
      .sort((a, b) => String(a.date || '9999/99/99').localeCompare(String(b.date || '9999/99/99')));

    for (const o of unassigned) {
      maxAssigned += 1;
      this.#codes.orderCodes[o.id] = maxAssigned;
      changed = true;
    }

    if (changed || this.#codes.nextOc <= maxAssigned) {
      this.#codes.nextOc = maxAssigned + 1;
      writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    }

    return this.#codes.orderCodes;
  }

  getOrderCode(order) {
    if (!order) return 0;
    return this.#codes.orderCodes[order.id] || Number(order.oc || order.code) || 0;
  }

  reserveSpecificOrderCode(orderId, desiredCode) {
    const code = Number(desiredCode);
    if (!orderId || !Number.isInteger(code) || code < 1001) return null;
    const usedBy = Object.entries(this.#codes.orderCodes).find(([id, c]) => c === code && id !== orderId);
    if (usedBy) return null; // کد رزروشده قبلاً اشغال شده
    this.#codes.orderCodes[orderId] = code;
    if (code >= this.#codes.nextOc) this.#codes.nextOc = code + 1;
    writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    return code;
  }

  getCustomerCode(phone) {
    const canon = toCanonicalPhone(phone);
    if (!canon) return 0;
    const crmData = crmRepo.getData?.();
    const existing = crmData?.codes?.customers?.[canon];
    if (existing) return existing;
    return crmRepo.ensureCustomerCode ? crmRepo.ensureCustomerCode(canon) : 0;
  }

  /**
   * غنی‌سازی کامل یک شیء سفارش برای نمایش در لیست/جزئیات/خروجی
   */
  enrichOrder(order) {
    const om = this.getOm(order.id);
    const note = this.getNote(order.id);
    const oc = this.getOrderCode(order);
    const cc = this.getCustomerCode(order.phone);
    const canonPhone = toCanonicalPhone(order.phone);
    const shipStatus = getShipStatus(order);
    const ws = getEffectiveWorkStatus(order, om);
    const archived = isOrderArchived(order, om);
    const sups = parseSuppliersList(order.sups, order.supplier);
    const parcel =
      order.parcel ||
      (order.barcode
        ? {
            receiver: order.customerName,
            city: order.city,
            date: order.shipDate || order.date,
            barcode: order.barcode,
          }
        : null);
    const delay =
      order.delay !== undefined && order.delay !== null
        ? order.delay
        : computeOrderDelayDays(order.date, parcel?.date);

    return {
      ...order,
      oc,
      code: oc || order.code,
      cc,
      month: String(order.date || '').slice(0, 7),
      canonicalPhone: canonPhone,
      displayPhone: canonPhone ? formatDisplayPhone(canonPhone) : order.phone || '',
      city: detectCityFromAddress(order.address, order.city),
      postal_code: order.postal_code || order.postalCode || '',
      amountToman: orderAmountToman(order),
      amountRial: order.amountRial || Math.round(orderAmountToman(order) * 10),
      sups,
      supplier: sups[0] || order.supplier || 'نامشخص',
      seller: normalizeSellerCode(order.seller),
      shipStatus,
      ws,
      rt: om.rt || (order.status === 'exchange' ? 'x' : ''),
      archived,
      del: archived,
      dby: om.dby || order.archivedBy || '',
      flagged: this.isFlagged(order.id, order),
      manualNote: note,
      packed: this.isPacked(order.id),
      parcel,
      delay,
      tags: Array.isArray(order.tags) ? order.tags : [],
      match_reason: order.match_reason || '',
      om,
    };
  }

  exportSnapshot() {
    return {
      notes: this.#notes,
      flags: this.#flags,
      edits: this.#edits,
      om: this.#om,
      pk: this.#pk,
      codes: this.#codes,
      matchEligibleSuppliers: this.#matchEligibleSuppliers,
      linkFormUrl: this.#linkConfig.formUrl,
    };
  }

  importSnapshot(snap, { merge = true } = {}) {
    if (!snap || typeof snap !== 'object') return;
    if (merge) {
      this.#notes = { ...this.#notes, ...(snap.notes || {}) };
      this.#flags = { ...this.#flags, ...(snap.flags || {}) };
      this.#edits = { ...this.#edits, ...(snap.edits || {}) };
      // در ادغام om، اگر سفارشی بایگانی (del:true) شده، حذف/بایگانی برنگردد
      for (const [id, remoteOm] of Object.entries(snap.om || {})) {
        const localOm = this.#om[id] || {};
        const keepDel = Boolean(localOm.del || remoteOm.del);
        this.#om[id] = {
          ...(localOm.u > (remoteOm.u || 0) ? remoteOm : localOm),
          ...(localOm.u > (remoteOm.u || 0) ? localOm : remoteOm),
          ...(keepDel ? { del: true, dby: localOm.dby || remoteOm.dby || 'کاربر' } : {}),
        };
      }
      this.#pk = { ...this.#pk, ...(snap.pk || {}) };
      if (snap.codes?.orderCodes) {
        this.#codes.orderCodes = { ...snap.codes.orderCodes, ...this.#codes.orderCodes };
        this.#codes.nextOc = Math.max(this.#codes.nextOc, Number(snap.codes.nextOc || 1001));
      }
    } else {
      this.#notes = snap.notes || {};
      this.#flags = snap.flags || {};
      this.#edits = snap.edits || {};
      this.#om = snap.om || {};
      this.#pk = snap.pk || {};
      if (snap.codes) this.#codes = snap.codes;
    }
    if (Array.isArray(snap.matchEligibleSuppliers) && snap.matchEligibleSuppliers.length) {
      this.#matchEligibleSuppliers = snap.matchEligibleSuppliers;
    }
    if (typeof snap.linkFormUrl === 'string') {
      this.#linkConfig.formUrl = snap.linkFormUrl;
    }
    writeLs(LEGACY_ORDER_KEYS.notes, this.#notes);
    writeLs(LEGACY_ORDER_KEYS.flags, this.#flags);
    writeLs(LEGACY_ORDER_KEYS.edits, this.#edits);
    writeLs(LEGACY_ORDER_KEYS.om, this.#om);
    writeLs(LEGACY_ORDER_KEYS.pk, this.#pk);
    writeLs(LEGACY_ORDER_KEYS.codes, this.#codes);
    this.#emit();
  }
}

const ordersMetaRepo = new OrdersMetaRepository();

/* ============================================================================
 * ۳. الگوریتم دقیق تطبیق مرسولات پستی (مرحله ۵: scoreOne, matchAll, applyMatch)
 * ============================================================================ */

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function nameSimilarityPct(nameA, nameB) {
  const a = normalizePersian(nameA).replace(/\s+/g, ' ').trim();
  const b = normalizePersian(nameB).replace(/\s+/g, ' ').trim();
  if (!a || !b) return 0;
  if (a === b) return 100;
  const maxLen = Math.max(a.length, b.length);
  const dist = levenshtein(a, b);
  return Math.round(((maxLen - dist) / maxLen) * 100);
}

function isSupplierEligible(order, eligibleSuppliers) {
  if (!Array.isArray(eligibleSuppliers) || !eligibleSuppliers.length) return true;
  const normEligible = eligibleSuppliers.map((s) => normalizePersian(s)).filter(Boolean);
  if (!normEligible.length) return true;
  const sups = parseSuppliersList(order.sups, order.supplier).map((s) => normalizePersian(s));
  if (!sups.length) return false;
  return sups.some((s) => normEligible.some((e) => s.includes(e) || e.includes(s)));
}

/**
 * امتیازدهی دقیق یک جفت (سفارش، مرسوله پستی) دقیقاً مطابق معیار مرحله ۵:
 * - فقط تأمین‌کننده مشمول (پیش‌فرض شامل «همراه چرم»)
 * - فاصله ارسال از -۲ تا ۴۵ روز
 * - امتیازها:
 *   ۱) نام کامل + شهر = ۱۰۰ (shipped)
 *   ۲) شهر + شباهت ≥ ۸۵٪ = ۹۰ (shipped)
 *   ۳) نام کامل + شهر نامعلوم تا ۱۴ روز = ۸۰ (چندکلمه‌ای) یا ۷۰ (تک‌کلمه‌ای) (shipped)
 *   ۴) نام کامل با اختلاف شهر = ۵۰ (suspicious)
 *   ۵) شباهت ≥ ۷۵٪ + شهر = ۶۰ (suspicious)
 *   ۶) بخشی از نام + شهر تا ۲۱ روز = ۴۰ (suspicious)
 */
function scoreOne(order, parcel, { eligibleSuppliers = ['همراه چرم'] } = {}) {
  if (!order || !parcel) return null;
  if (isOrderArchived(order)) return null;
  if (!isSupplierEligible(order, eligibleSuppliers)) return null;

  const delay = daysBetweenJalali(order.date, parcel.date);
  if (!Number.isFinite(delay) || delay < -2 || delay > 45) return null;

  const oName = normalizePersian(order.customerName || order.name || '');
  const pName = normalizePersian(parcel.receiver || parcel.name || '');
  if (!oName || !pName) return null;

  const oCity = normalizePersian(detectCityFromAddress(order.address, order.city));
  const pCity = normalizePersian(parcel.city || '');
  const cityUnknown = !oCity || !pCity;
  const cityMatch = !cityUnknown && (oCity === pCity || oCity.includes(pCity) || pCity.includes(oCity));
  const cityMismatch = !cityUnknown && !cityMatch;

  const exactName = oName === pName;
  const sim = nameSimilarityPct(oName, pName);
  const oWords = oName.split(' ').filter((w) => w.length >= 2);
  const pWords = pName.split(' ').filter((w) => w.length >= 2);
  const isMultiWord = oWords.length >= 2;
  const hasPartialOverlap =
    oWords.length > 0 &&
    pWords.length > 0 &&
    (oWords.some((w) => pWords.includes(w)) || oName.includes(pName) || pName.includes(oName));

  // ۱. نام کامل + شهر = ۱۰۰ (shipped)
  if (exactName && cityMatch) {
    return { score: 100, status: 'shipped', delay, reason: 'نام کامل و شهر مطابق (۱۰۰)' };
  }
  // ۲. شهر + شباهت ≥ ۸۵٪ = ۹۰ (shipped)
  if (cityMatch && sim >= 85) {
    return { score: 90, status: 'shipped', delay, reason: `شهر مطابق و شباهت نام ${sim}٪ (۹۰)` };
  }
  // ۳. نام کامل + شهر نامعلوم تا ۱۴ روز = ۸۰ (یا ۷۰ تک‌کلمه) (shipped)
  if (exactName && cityUnknown && delay <= 14) {
    const sc = isMultiWord ? 80 : 70;
    return {
      score: sc,
      status: 'shipped',
      delay,
      reason: isMultiWord
        ? 'نام کامل (چندکلمه‌ای) با شهر نامعلوم تا ۱۴ روز (۸۰)'
        : 'نام کامل تک‌کلمه‌ای با شهر نامعلوم تا ۱۴ روز (۷۰)',
    };
  }
  // ۴. شباهت ≥ ۷۵٪ + شهر = ۶۰ (suspicious)
  if (cityMatch && sim >= 75) {
    return { score: 60, status: 'suspicious', delay, reason: `مشکوک: شهر مطابق و شباهت نام ${sim}٪` };
  }
  // ۵. نام کامل با اختلاف شهر = ۵۰ (suspicious)
  if (exactName && cityMismatch) {
    return { score: 50, status: 'suspicious', delay, reason: 'مشکوک: نام کامل با اختلاف شهر (۵۰)' };
  }
  // ۶. بخشی از نام + شهر تا ۲۱ روز = ۴۰ (suspicious)
  if (cityMatch && hasPartialOverlap && delay <= 21) {
    return { score: 40, status: 'suspicious', delay, reason: 'مشکوک: بخشی از نام و شهر مطابق تا ۲۱ روز (۴۰)' };
  }

  return null;
}

/**
 * تطبیق سراسری مرسوله‌ها با سفارش‌ها (قید اکید: هر بارکد حداکثر به یک سفارش، هر سفارش حداکثر یک بارکد)
 * سفارش‌های قدیمی ارسال‌نشده و مشکوک دوباره بررسی می‌شوند.
 */
function matchAll(orders = [], parcels = [], { eligibleSuppliers = ['همراه چرم'] } = {}) {
  const usedBarcodes = new Set();
  const lockedOrderIds = new Set();

  // بارکدهایی که قبلاً روی سفارش‌های ارسال‌شده قطعی هستند را رزرو نگه دار
  for (const o of orders) {
    if (isOrderArchived(o)) continue;
    const bc = cleanText(o.parcel?.barcode || o.barcode, 40);
    if (bc && getShipStatus(o) === 'shipped') {
      usedBarcodes.add(bc);
      lockedOrderIds.add(o.id);
    }
  }

  const candidateOrders = orders.filter(
    (o) => !isOrderArchived(o) && !lockedOrderIds.has(o.id) && getShipStatus(o) !== 'hist'
  );
  const candidateParcels = parcels.filter((p) => {
    const bc = cleanText(p?.barcode, 40);
    return bc && !usedBarcodes.has(bc);
  });

  const pairs = [];
  for (const order of candidateOrders) {
    for (const parcel of candidateParcels) {
      const scored = scoreOne(order, parcel, { eligibleSuppliers });
      if (scored) {
        pairs.push({
          orderId: order.id,
          parcelId: parcel.id || parcel.barcode,
          barcode: cleanText(parcel.barcode, 40),
          parcel,
          ...scored,
        });
      }
    }
  }

  // اولویت: امتیاز بالاتر، سپس فاصله روز کمتر
  pairs.sort((a, b) => b.score - a.score || Math.abs(a.delay) - Math.abs(b.delay));

  const assignedOrders = new Set();
  const assignedBarcodes = new Set();
  const matches = [];

  for (const pair of pairs) {
    if (assignedOrders.has(pair.orderId) || assignedBarcodes.has(pair.barcode)) continue;
    assignedOrders.add(pair.orderId);
    assignedBarcodes.add(pair.barcode);
    matches.push(pair);
  }

  return matches;
}

/**
 * اعمال نتیجه تطبیق (applyMatch) روی آرایه سفارش‌ها و متادیتا
 */
function applyMatch(orders = [], matches = [], { updateMeta = true } = {}) {
  const byOrderId = new Map(matches.map((m) => [m.orderId, m]));
  let appliedCount = 0;

  for (const o of orders) {
    const m = byOrderId.get(o.id);
    if (!m) continue;
    o.shipStatus = m.status;
    o.status = m.status === 'shipped' ? 'shipped' : o.status === 'pending' ? 'pending' : o.status;
    o.match_reason = m.reason;
    o.delay = m.delay;
    o.barcode = m.barcode;
    o.parcel = {
      receiver: m.parcel.receiver || m.parcel.name || o.customerName,
      city: m.parcel.city || o.city || '',
      date: m.parcel.date || toJalaliISO(),
      barcode: m.barcode,
    };
    o.updatedAt = Date.now();
    if (updateMeta && m.status === 'shipped') {
      ordersMetaRepo.setOm(o.id, { ws: 'sent' });
    }
    appliedCount += 1;
  }

  return appliedCount;
}

/* ============================================================================
 * ۴. ابزار انتقال داده از فایل پشتیبان اپ مرجع (مرحله ۱۰)
 * ============================================================================ */

function previewLegacyBackupMigration(rawJsonText, currentState) {
  const parsed = safeJsonParse(rawJsonText, null);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('فایل JSON پشتیبان مرجع معتبر نیست.');
  }

  // پشتیبانی از ساختارهای متنوع بکاپ مرجع (main/priv یا کلیدهای hc_* مستقیم یا آرایه orders)
  const rawOrders =
    parsed.orders ||
    parsed.hc_extra ||
    parsed.extra ||
    parsed.main?.orders ||
    parsed.publicPart?.orders ||
    [];
  const rawShips = parsed.ships || parsed.hc_ships || parsed.main?.ships || parsed.parcels || [];
  const rawOm = parsed.om || parsed.hc_om || parsed.main?.om || {};
  const rawNotes = parsed.notes || parsed.hc_notes || parsed.main?.notes || {};
  const rawFlags = parsed.flags || parsed.hc_flags || parsed.main?.flags || {};
  const rawPk = parsed.pk || parsed.hc_pk || parsed.main?.pk || {};
  const rawCodes = parsed.codes || parsed.hc_codes || parsed.main?.codes || {};

  if (!Array.isArray(rawOrders)) {
    throw new Error('آرایه سفارش‌ها در فایل پشتیبان مرجع یافت نشد.');
  }

  const existingIds = new Set((currentState?.orders || []).map((o) => o.id));
  const existingKeys = new Set(
    (currentState?.orders || []).map(
      (o) => `${o.date}|${toCanonicalPhone(o.phone)}|${normalizePersian(o.product)}|${orderAmountToman(o)}`
    )
  );

  let newCount = 0;
  let duplicateCount = 0;
  const normalizedOrders = [];

  for (const item of rawOrders) {
    if (!item || typeof item !== 'object') continue;
    const id = item.id || uid('ord_mig');
    const date = toLatinDigits(item.date || toJalaliISO()).replace(/-/g, '/');
    const phone = formatDisplayPhone(toCanonicalPhone(item.phone || ''));
    const product = cleanText(item.product || 'محصول چرمی', 140);
    // اگر در مرجع به ریال ذخیره شده (> 50 میلیون یا فیلد amountRial یا علامت rial) تبدیل به تومان
    const rawAmt = Number(item.amount) || 0;
    const isRial = Boolean(parsed.amountsInRial || item.unit === 'rial' || item.oc !== undefined);
    const amountToman = isRial ? Math.round(rawAmt / 10) : Math.round(rawAmt);
    const dedupeKey = `${date}|${toCanonicalPhone(phone)}|${normalizePersian(product)}|${amountToman}`;

    if (existingIds.has(id) || existingKeys.has(dedupeKey)) {
      duplicateCount += 1;
      continue;
    }

    newCount += 1;
    const sups = parseSuppliersList(item.sups, item.supplier);
    const omItem = rawOm[id] || {};
    const statusMap = {
      shipped: 'shipped',
      suspicious: 'pending',
      unshipped: 'pending',
      hist: 'delivered',
    };

    normalizedOrders.push({
      id,
      code: Number(item.oc || rawCodes?.orderCodes?.[id] || rawCodes?.o?.[id] || item.code) || 0,
      oc: Number(item.oc || rawCodes?.orderCodes?.[id] || rawCodes?.o?.[id] || item.code) || 0,
      cc: Number(item.cc || 0),
      date,
      customerName: cleanText(item.name || item.customerName || 'مشتری', 80),
      phone: phone || cleanText(item.phone || '', 24),
      city: detectCityFromAddress(item.address, item.city),
      address: cleanText(item.address || '', 240),
      postal_code: toLatinDigits(item.postal_code || item.postalCode || '').replace(/\D/g, ''),
      product,
      color: cleanText(item.color || '', 40),
      size: cleanText(item.size || '', 24),
      amount: amountToman,
      amountRial: isRial ? rawAmt : amountToman * 10,
      deposit: isRial ? Math.round((Number(omItem.dep || item.deposit) || 0) / 10) : Number(item.deposit) || 0,
      paymentMethod: item.pay || item.paymentMethod || 'card',
      seller: normalizeSellerCode(item.seller),
      supplier: sups[0] || 'نامشخص',
      sups,
      status: omItem.ws === 'cancelled' ? 'cancelled' : statusMap[item.status] || item.status || 'pending',
      shipStatus: SHIP_STATUSES[item.status] ? item.status : item.parcel?.barcode ? 'shipped' : 'unshipped',
      match_reason: cleanText(item.match_reason || '', 120),
      parcel: item.parcel || null,
      barcode: cleanText(item.parcel?.barcode || item.barcode || '', 30),
      delay: item.delay ?? null,
      tags: Array.isArray(item.tags) ? item.tags : [],
      src: item.src || 'legacy-migration',
      link_id: item.link_id || '',
      barcodeNotified: Boolean(item.barcodeNotified),
      flagged: Boolean(rawFlags[id] || item.flagged),
      archived: Boolean(omItem.del || item.archived),
      notes: cleanText(item.notes || rawNotes[id]?.t || '', 400),
      createdAt: item.createdAt || Date.now(),
      updatedAt: Date.now(),
    });
  }

  return {
    totalInFile: rawOrders.length,
    newCount,
    duplicateCount,
    shipsCount: Array.isArray(rawShips) ? rawShips.length : 0,
    preservedCodesCount: normalizedOrders.filter((o) => o.oc >= 1001).length,
    normalizedOrders,
    rawShips: Array.isArray(rawShips) ? rawShips : [],
    rawOm,
    rawNotes,
    rawFlags,
    rawPk,
    rawCodes,
  };
}

async function commitLegacyBackupMigration(preview, ctx) {
  if (!preview || !Array.isArray(preview.normalizedOrders)) {
    throw new Error('داده‌ای برای انتقال آماده نیست.');
  }
  // اسنپ‌شات پیش از انتقال برای قابلیت برگشت کامل (Rollback)
  await ctx.store.saveSnapshot('pre-legacy-migration');

  // حفظ کدهای oc و cc پیش از ادغام
  for (const o of preview.normalizedOrders) {
    if (o.oc >= 1001) {
      ordersMetaRepo.reserveSpecificOrderCode(o.id, o.oc);
    }
    if (o.cc >= 1001 && toCanonicalPhone(o.phone) && crmRepo.setCustomerCode) {
      crmRepo.setCustomerCode(toCanonicalPhone(o.phone), o.cc);
    }
  }

  ordersMetaRepo.importSnapshot(
    {
      om: preview.rawOm,
      notes: preview.rawNotes,
      flags: preview.rawFlags,
      pk: preview.rawPk,
    },
    { merge: true }
  );

  ctx.store.update((s) => {
    for (const o of preview.normalizedOrders) {
      s.orders.push(o);
      ctx.store.ensureCustomerForOrder(o);
    }
    const existingBarcodes = new Set(s.parcels.map((p) => p.barcode));
    for (const sh of preview.rawShips) {
      const bc = toLatinDigits(sh?.barcode || '').replace(/\D/g, '');
      if (!bc || existingBarcodes.has(bc)) continue;
      existingBarcodes.add(bc);
      s.parcels.push({
        id: sh.id || uid('prc'),
        date: sh.date || toJalaliISO(),
        name: cleanText(sh.receiver || sh.name || 'نامشخص', 80),
        city: cleanText(sh.city || '', 40),
        barcode: bc,
        orderId: sh.orderId || '',
        source: 'legacy-migration',
      });
    }
  }, `انتقال ${preview.newCount} سفارش از فایل پشتیبان مرجع (با حفظ کدها)`);

  ordersMetaRepo.ensureOrderCodes(ctx.store.getState().orders);
  return { importedOrders: preview.newCount, skippedDuplicates: preview.duplicateCount };
}

/**
 * بررسی ایمن کد رهگیری پیش از ثبت دستی در جزئیات سفارش (مرحله ۵)
 */
function checkManualBarcodeDuplicate(orders, currentOrderId, rawBarcode) {
  const bc = toLatinDigits(String(rawBarcode || '')).replace(/\D/g, '');
  if (!bc) return { ok: true, barcode: '', warning: '' };
  const clash = orders.find(
    (o) => o.id !== currentOrderId && !isOrderArchived(o) && cleanText(o.parcel?.barcode || o.barcode, 40) === bc
  );
  if (clash) {
    return {
      ok: false,
      barcode: bc,
      error: `بارکد تکراری! این کد رهگیری قبلاً روی سفارش #${ordersMetaRepo.getOrderCode(clash) || clash.code} (${clash.customerName}) ثبت شده است.`,
    };
  }
  const std = validateIranPostBarcode(bc);
  return {
    ok: true,
    barcode: bc,
    warning: std.valid ? '' : std.reason,
  };
}

export {
  normalizeSellerCode,
  detectCityFromAddress,
  parseSuppliersList,
  getShipStatus,
  getDefaultWorkStatus,
  getEffectiveWorkStatus,
  isOrderArchived,
  computeOrderDelayDays,
  validateOrderInput,
  autoTagOrder,
  nameSimilarityPct,
  scoreOne,
  matchAll,
  applyMatch,
  previewLegacyBackupMigration,
  commitLegacyBackupMigration,
  checkManualBarcodeDuplicate,
  LEGACY_ORDER_KEYS,
  SHIP_STATUSES,
  WORK_STATUSES,
  FOLLOWUP_STATUSES,
  REVIEW_TAGS,
  IRAN_CITIES,
  ordersMetaRepo,
};
