/**
 * مرکز پیام یکپارچه (پیامک، واتساپ، تلگرام، بله، ایتا) + ارسال نوبتی انبوه
 */

import { safeUrl } from '../core/security.js';
import { toIntlPhone, formatToman, faNumber } from '../core/jalali.js';

const MESSENGERS = Object.freeze([
  { id: 'sms', label: 'پیامک', icon: '💬' },
  { id: 'whatsapp', label: 'واتساپ', icon: '🟢' },
  { id: 'telegram', label: 'تلگرام', icon: '✈️' },
  { id: 'bale', label: 'بله', icon: '💚' },
  { id: 'eitaa', label: 'ایتا', icon: '🟠' },
  { id: 'rubika', label: 'روبیکا', icon: '🟣' },
  { id: 'instagram', label: 'اینستاگرام', icon: '📷' },
]);

/**
 * جایگذاری متغیرهای قالب پیام با اطلاعات سفارش/مشتری
 */
function renderTemplate(templateBody, context = {}) {
  const name = context.customerName || context.name || 'مشتری گرامی';
  const code = context.code ? `#${faNumber(context.code)}` : '—';
  const product = context.product || 'محصول چرم طبیعی';
  const barcode = context.barcode || '—';
  const amount = context.amount ? formatToman(context.amount) : '—';
  const city = context.city || '—';
  const date = context.date || '—';
  const tier = context.tier || 'VIP';
  const points = context.points ?? '۰';
  const nextGap = context.nextGap || '—';

  const vars = {
    '{name}': name,
    '{نام}': name,
    '{code}': code,
    '{کد}': code,
    '{product}': product,
    '{محصول}': product,
    '{barcode}': barcode,
    '{بارکد}': barcode,
    '{amount}': amount,
    '{مبلغ}': amount,
    '{city}': city,
    '{شهر}': city,
    '{date}': date,
    '{تاریخ}': date,
    '{tier}': tier,
    '{سطح}': tier,
    '{points}': String(points),
    '{امتیاز}': String(points),
    '{nextGap}': nextGap,
    '{فاصله}': nextGap,
  };
  let output = String(templateBody || '');
  for (const [key, val] of Object.entries(vars)) {
    output = output.split(key).join(val);
  }
  return output;
}

/**
 * ساخت لینک ایمن پیام‌رسان
 */
function buildMessengerUrl(channel, phone, text) {
  const intl = toIntlPhone(phone);
  const encoded = encodeURIComponent(text || '');
  switch (channel) {
    case 'sms':
      return safeUrl(`sms:+${intl}?body=${encoded}`);
    case 'whatsapp':
      return safeUrl(`https://wa.me/${intl}?text=${encoded}`);
    case 'telegram':
      return safeUrl(`https://t.me/+${intl}`);
    case 'bale':
      return safeUrl(`https://web.bale.ai/`);
    case 'eitaa':
      return safeUrl(`https://web.eitaa.com/`);
    case 'rubika':
      return safeUrl(`https://web.rubika.ir/`);
    case 'instagram':
      return safeUrl(`https://www.instagram.com/`);
    default:
      return '#';
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(String(text || ''));
    return true;
  } catch {
    return false;
  }
}

export {
  renderTemplate,
  buildMessengerUrl,
  copyToClipboard,
  MESSENGERS,
};
