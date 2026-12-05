/**
 * سرویس ذخیره فشرده تصاویر در IndexedDB (فقط روی دستگاه کاربر)
 *
 * شامل دو بخش:
 * 1. عکس سفارش‌ها (تا ۸ عکس برای هر سفارش با پاک‌سازی خودکار پس از ۹۰ روز)
 * 2. بانک عکس‌های آماده برای ارسال تکی و ارسال انبوه نوبتی در پیام‌رسان‌ها
 */

import { uid, cleanText } from '../core/security.js';

const DB_NAME = 'EmperorLeatherPhotosV4';
const STORE_ORDER_PHOTOS = 'order_photos';
const STORE_PROMO_PHOTOS = 'promo_photos';
const RETENTION_DAYS = 90;
const MAX_PHOTOS_PER_ORDER = 8;

function openPhotoDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('مرورگر از IndexedDB پشتیبانی نمی‌کند.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ORDER_PHOTOS)) {
        const s1 = db.createObjectStore(STORE_ORDER_PHOTOS, { keyPath: 'id' });
        s1.createIndex('orderId', 'orderId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PROMO_PHOTOS)) {
        db.createObjectStore(STORE_PROMO_PHOTOS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * فشرده‌سازی خودکار تصویر روی Canvas (حداکثر ضلع 1280px و حجم بهینه JPEG)
 * @param {File} file
 * @returns {Promise<string>} dataURL
 */
function compressImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) {
      reject(new Error('فایل انتخاب‌شده تصویر معتبر نیست.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 1280 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let quality = 0.74;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > 420000 && quality > 0.42) {
          quality -= 0.08;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(dataUrl);
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('خواندن تصویر ناموفق بود.'));
    };
    img.src = url;
  });
}

async function getOrderPhotos(orderId) {
  try {
    const db = await openPhotoDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ORDER_PHOTOS, 'readonly');
      const idx = tx.objectStore(STORE_ORDER_PHOTOS).index('orderId');
      const req = idx.getAll(orderId);
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => a.createdAt - b.createdAt));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function addOrderPhoto(orderId, file) {
  const existing = await getOrderPhotos(orderId);
  if (existing.length >= MAX_PHOTOS_PER_ORDER) {
    throw new Error(`حداکثر ${MAX_PHOTOS_PER_ORDER} عکس برای هر سفارش مجاز است.`);
  }
  const dataUrl = await compressImageFile(file);
  const record = {
    id: uid('oph'),
    orderId,
    dataUrl,
    createdAt: Date.now(),
  };
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ORDER_PHOTOS, 'readwrite');
    tx.objectStore(STORE_ORDER_PHOTOS).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteOrderPhoto(photoId) {
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ORDER_PHOTOS, 'readwrite');
    tx.objectStore(STORE_ORDER_PHOTOS).delete(photoId);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function purgeExpiredOrderPhotos() {
  try {
    const cutoff = Date.now() - RETENTION_DAYS * 86400000;
    const db = await openPhotoDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_ORDER_PHOTOS, 'readwrite');
      const store = tx.objectStore(STORE_ORDER_PHOTOS);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if ((cursor.value?.createdAt || 0) < cutoff) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    // ignore if storage unavailable
  }
}

function daysUntilPhotoExpiry(createdAt) {
  const diff = (createdAt + RETENTION_DAYS * 86400000 - Date.now()) / 86400000;
  return Math.max(0, Math.ceil(diff));
}

/* ---------- بانک عکس آماده برای ارسال پیام / ارسال انبوه ---------- */

async function listPromoPhotos() {
  try {
    const db = await openPhotoDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PROMO_PHOTOS, 'readonly');
      const req = tx.objectStore(STORE_PROMO_PHOTOS).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.createdAt - a.createdAt));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

async function savePromoPhoto(file, title = '') {
  const dataUrl = await compressImageFile(file);
  const record = {
    id: uid('prm'),
    title: cleanText(title || file.name.replace(/\.\w+$/, ''), 60) || 'عکس آماده',
    dataUrl,
    createdAt: Date.now(),
  };
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROMO_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PROMO_PHOTOS).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

async function deletePromoPhoto(id) {
  const db = await openPhotoDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROMO_PHOTOS, 'readwrite');
    tx.objectStore(STORE_PROMO_PHOTOS).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * کپی تصویر آماده در کلیپ‌بورد سیستم (برای پیست مستقیم داخل واتساپ/تلگرام/ایتا/بله)
 */
async function copyDataUrlImageToClipboard(dataUrl) {
  try {
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') return false;
    const res = await fetch(dataUrl);
    const srcBlob = await res.blob();
    const img = await createImageBitmap(srcBlob);
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

export {
  compressImageFile,
  getOrderPhotos,
  addOrderPhoto,
  deleteOrderPhoto,
  purgeExpiredOrderPhotos,
  daysUntilPhotoExpiry,
  listPromoPhotos,
  savePromoPhoto,
  deletePromoPhoto,
  copyDataUrlImageToClipboard,
};
