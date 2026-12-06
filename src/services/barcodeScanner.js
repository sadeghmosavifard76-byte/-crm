/**
 * اسکنر بارکد و کد QR با دوربین مرورگر (BarcodeDetector API) + پشتیبان بارکدخوان USB و ورود دستی
 *
 * - بدون هیچ کتابخانه خارجی و کاملاً منطبق با CSP سخت‌گیرانه
 * - در مرورگرهایی که BarcodeDetector یا دوربین پشتیبانی نمی‌شود، با پیام واضح حالت USB/دستی فعال می‌ماند
 * - در پایان یا بستن دیالوگ، تمام ترک‌های دوربین فوراً آزاد می‌شوند
 */

import { esc } from '../core/security.js';
import { toLatinDigits } from '../core/jalali.js';
import { openDialog, showToast } from '../ui/feedback.js';

function isBarcodeDetectorSupported() {
  return (
    typeof window !== 'undefined' &&
    'BarcodeDetector' in window &&
    Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

/**
 * استخراج هوشمند کد رهگیری ۲۴ رقمی یا کد سفارش از رشته اسکن‌شده (متن ساده یا لینک پست)
 */
function normalizeScannedCode(raw) {
  const str = toLatinDigits(String(raw || '')).trim();
  if (!str) return '';
  // اگر لینک رهگیری پست اسکن شده باشد: https://tracking.post.ir/?id=9876...
  const urlMatch = str.match(/[?&]id=(\d{16,28})/i);
  if (urlMatch) return urlMatch[1];
  // اگر بارکد ۲۴ رقمی درون متن باشد
  const postMatch = str.match(/\d{24}/);
  if (postMatch) return postMatch[0];
  // اگر کد QR سفارش ما باشد: EL-ORDER-1042
  const ordMatch = str.match(/^EL-ORDER-(.+)$/i);
  if (ordMatch) return ordMatch[1].trim();
  return str;
}

function openCameraBarcodeScannerModal({
  title = '📷 اسکن بارکد / کد QR',
  hint = 'دوربین را روبه‌روی بارکد ۲۴ رقمی پست یا کد QR بگیرید، یا با بارکدخوان USB اسکن کنید.',
  onDetected,
} = {}) {
  const supported = isBarcodeDetectorSupported();
  let stream = null;
  let rafId = 0;
  let stopped = false;

  const stopCamera = () => {
    stopped = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      stream = null;
    }
  };

  openDialog({
    title,
    html: `
      <div class="stack">
        <p class="small muted">${esc(hint)}</p>
        ${
          supported
            ? `<div class="scanner-stage">
                 <video id="scan-video" class="scanner-video" autoplay playsinline muted></video>
                 <div class="small muted mt-1" id="scan-status">در حال فعال‌سازی دوربین پشت...</div>
               </div>`
            : `<div class="panel pad-sm">
                 <strong class="small">ℹ️ اسکنر دوربین در این مرورگر در دسترس نیست</strong>
                 <p class="small muted mt-1">مرورگر شما از <code>BarcodeDetector</code> یا دسترسی دوربین پشتیبانی نمی‌کند. می‌توانید بارکدخوان USB (حالت صفحه‌کلید) یا کادر زیر را مستقیماً استفاده کنید.</p>
               </div>`
        }
        <form id="scan-manual-form" class="stack">
          <div class="field">
            <label for="scan-manual-in">اسکن با بارکدخوان USB یا ورود دستی کد</label>
            <div class="toolbar">
              <input class="input ltr mono flex-1" id="scan-manual-in" autocomplete="off" placeholder="بارکد ۲۴ رقمی، لینک رهگیری یا کد سفارش..." autofocus />
              <button type="submit" class="btn btn-primary btn-sm">✓ تأیید کد</button>
            </div>
          </div>
        </form>
      </div>
    `,
    onMount(body, close) {
      const dialogEl = body.closest('dialog');
      const statusEl = body.querySelector('#scan-status');
      const videoEl = body.querySelector('#scan-video');
      const manualInput = body.querySelector('#scan-manual-in');

      const finishWith = (rawVal) => {
        const cleaned = normalizeScannedCode(rawVal);
        if (!cleaned) {
          showToast('کد معتبری وارد یا اسکن نشد.', 'warn');
          return;
        }
        stopCamera();
        close();
        onDetected?.(cleaned, rawVal);
      };

      dialogEl?.addEventListener('close', stopCamera, { once: true });

      body.querySelector('#scan-manual-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        finishWith(manualInput?.value || '');
      });

      if (manualInput) {
        setTimeout(() => manualInput.focus(), 60);
      }

      if (supported && videoEl) {
        (async () => {
          try {
            let detector;
            try {
              detector = new window.BarcodeDetector({
                formats: ['code_128', 'ean_13', 'qr_code', 'code_39', 'itf'],
              });
            } catch {
              detector = new window.BarcodeDetector();
            }

            stream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: 'environment' } },
              audio: false,
            });
            if (stopped) {
              stopCamera();
              return;
            }
            videoEl.srcObject = stream;
            await videoEl.play();
            if (statusEl) statusEl.textContent = 'دوربین فعال است — بارکد یا QR را در کادر قرار دهید...';

            let lastCheck = 0;
            const tick = async (ts) => {
              if (stopped) return;
              if (ts - lastCheck >= 160 && videoEl.readyState >= 2) {
                lastCheck = ts;
                try {
                  const codes = await detector.detect(videoEl);
                  if (!stopped && codes && codes.length > 0) {
                    const rawValue = codes[0].rawValue || '';
                    if (rawValue) {
                      finishWith(rawValue);
                      return;
                    }
                  }
                } catch {
                  // خطای موقت فریم را نادیده بگیر
                }
              }
              if (!stopped) rafId = requestAnimationFrame(tick);
            };
            rafId = requestAnimationFrame(tick);
          } catch (err) {
            if (statusEl) {
              statusEl.textContent = `دسترسی دوربین برقرار نشد (${err?.message || 'عدم مجوز'}). از کادر بارکدخوان USB یا ورود دستی استفاده کنید.`;
            }
          }
        })();
      }
    },
  });
}

export {
  isBarcodeDetectorSupported,
  normalizeScannedCode,
  openCameraBarcodeScannerModal,
};
