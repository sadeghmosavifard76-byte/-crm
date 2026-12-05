/**
 * سرویس استخراج کد رهگیری ۲۴ رقمی از فایل PDF / CSV / TXT رسید پستی + چاپ لیبل فارسی
 *
 * - بدون هیچ کتابخانه خارجی سنگین (استخراج مستقیم استریم‌های خام و فشرده FlateDecode مرورگر)
 * - پشتیبانی از چاپ تمیز برچسب و رسید پستی فارسی با @media print
 */

import { esc, cleanText } from '../core/security.js';
import { toLatinDigits, faNumber, toJalaliISO } from '../core/jalali.js';
import { parsePostalReceiptText } from './importExport.js';
import { openDialog } from '../ui/feedback.js';

function decodePdfLiteralString(str) {
  return str
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function decodeHexToText(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 4 || clean.length % 2 !== 0) return '';
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  try {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    if (bytes.length % 2 === 0 && bytes[0] === 0x06) {
      return new TextDecoder('utf-16be').decode(bytes);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return '';
  }
}

async function tryInflateStream(bytes) {
  if (typeof DecompressionStream === 'undefined') return '';
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(format);
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return new TextDecoder('latin1').decode(buf);
    } catch {
      // try next format
    }
  }
  return '';
}

function extractReadableTokens(pdfText) {
  const chunks = [];
  // رشته‌های داخل پرانتز PDF
  const parenRegex = /\(([^()]{3,200})\)/g;
  let m;
  while ((m = parenRegex.exec(pdfText)) !== null) {
    chunks.push(decodePdfLiteralString(m[1]));
  }
  // رشته‌های هگز UTF-16BE / ASCII
  const hexRegex = /<([0-9A-Fa-f\s]{8,400})>/g;
  while ((m = hexRegex.exec(pdfText)) !== null) {
    const decoded = decodeHexToText(m[1]);
    if (decoded) chunks.push(decoded);
  }
  // اسکن مستقیم کدهای ۲۴ رقمی خام
  const directBarcodes = toLatinDigits(pdfText).match(/\b\d{24}\b/g) || [];
  if (directBarcodes.length) chunks.push(directBarcodes.join('\n'));
  return chunks.join('\n');
}

/**
 * استخراج فهرست بارکدها و گیرندگان از فایل رسید پستی (.pdf / .csv / .txt)
 * @param {File} file
 * @returns {Promise<{ entries: Array<{barcode: string, name: string, city: string}>, rawText: string }>}
 */
async function extractReceiptFromFile(file) {
  const lower = String(file?.name || '').toLowerCase();
  if (!lower.endsWith('.pdf')) {
    const rawText = await file.text();
    return { entries: parsePostalReceiptText(rawText), rawText };
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const latin = new TextDecoder('latin1').decode(bytes);
  const collected = [extractReadableTokens(latin)];

  // استخراج استریم‌های فشرده داخل PDF (stream ... endstream)
  let searchPos = 0;
  let streamsChecked = 0;
  while (streamsChecked < 120) {
    const startIdx = latin.indexOf('stream', searchPos);
    if (startIdx < 0) break;
    let dataStart = startIdx + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;

    const endIdx = latin.indexOf('endstream', dataStart);
    if (endIdx < 0) break;
    searchPos = endIdx + 9;
    streamsChecked += 1;

    const len = endIdx - dataStart;
    if (len <= 8 || len > 1500000) continue;
    const inflated = await tryInflateStream(bytes.subarray(dataStart, endIdx));
    if (inflated) {
      collected.push(extractReadableTokens(inflated));
    }
  }

  const combinedText = collected.join('\n');
  const entries = parsePostalReceiptText(combinedText);
  return { entries, rawText: combinedText };
}

/**
 * پنجره ویرایش و چاپ برچسب پستی فارسی برای سفارش‌های انتخاب‌شده
 */
function openPostalPrintModal(orders = []) {
  let senderName = 'فروشگاه امپراطور چرم';
  let senderPhone = '021-00000000';
  let senderAddress = 'تهران — دفتر مرکزی ارسال امپراطور چرم';

  const list = orders.length ? orders : [];

  const renderPreview = (bodyEl) => {
    bodyEl.innerHTML = `
      <div class="stack">
        <div class="no-print form-grid">
          <label class="field">
            <span>نام فرستنده</span>
            <input type="text" id="pr-sender" value="${esc(senderName)}" />
          </label>
          <label class="field">
            <span>تلفن فرستنده</span>
            <input type="text" id="pr-phone" class="mono" value="${esc(senderPhone)}" />
          </label>
          <label class="field full">
            <span>آدرس فرستنده</span>
            <input type="text" id="pr-addr" value="${esc(senderAddress)}" />
          </label>
        </div>

        <div class="toolbar justify-between no-print">
          <span class="muted small">تعداد برچسب آماده چاپ: ${faNumber(list.length)} عدد</span>
          <button type="button" class="btn btn-primary" id="pr-print-now">🖨️ چاپ برچسب‌های پستی</button>
        </div>

        <div class="print-sheet" id="print-sheet">
          ${
            list.length
              ? list
                  .map(
                    (o) => `
              <article class="postal-label-card">
                <div class="postal-label-head">
                  <strong>👑 ${esc(senderName)}</strong>
                  <span class="small">سفارش #${faNumber(o.code)} · ${esc(o.date || toJalaliISO())}</span>
                </div>
                <div class="postal-label-sec">
                  <div class="small muted">فرستنده: ${esc(senderName)} (${esc(senderPhone)}) — ${esc(senderAddress)}</div>
                </div>
                <div class="postal-label-sec">
                  <div><strong>گیرنده: ${esc(o.customerName)}</strong></div>
                  <div>موبایل: <span class="mono">${esc(o.phone || '—')}</span> · شهر: <strong>${esc(o.city || '—')}</strong></div>
                  <div>نشانی: ${esc(o.address || 'نشانی ثبت نشده')}</div>
                </div>
                <div class="postal-label-foot">
                  <span>محتوا: ${esc(o.product)} (${esc(o.color || '—')} / سایز ${esc(o.size || '—')})</span>
                  ${o.barcode ? `<span class="mono">کد پست: ${esc(o.barcode)}</span>` : ''}
                </div>
              </article>`
                  )
                  .join('')
              : '<p class="muted">هیچ سفارشی برای چاپ انتخاب نشده است.</p>'
          }
        </div>
      </div>
    `;

    const syncSender = () => {
      senderName = cleanText(bodyEl.querySelector('#pr-sender')?.value, 80) || 'امپراطور چرم';
      senderPhone = cleanText(bodyEl.querySelector('#pr-phone')?.value, 30);
      senderAddress = cleanText(bodyEl.querySelector('#pr-addr')?.value, 180);
    };

    bodyEl.querySelector('#pr-sender')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-phone')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-addr')?.addEventListener('change', () => {
      syncSender();
      renderPreview(bodyEl);
    });
    bodyEl.querySelector('#pr-print-now')?.addEventListener('click', () => {
      syncSender();
      window.print();
    });
  };

  openDialog({
    title: '🖨️ چاپ برچسب و رسید پستی فارسی',
    html: '',
    onMount: (bodyEl) => renderPreview(bodyEl),
  });
}

export {
  extractReceiptFromFile,
  openPostalPrintModal,
};
