/**
 * تقویم شمسی تعاملی (Jalali Date Picker)، جداکننده ۳ رقمی تومان و صدای اعلان ملایم
 */

import { esc } from '../core/security.js';
import { faNumber, toJalaliISO, toLatinDigits } from '../core/jalali.js';

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

function isJalaliLeap(year) {
  const rem = ((year - 474) % 2820 + 2820) % 2820 + 474;
  return (((rem + 38) * 682) % 2816) < 682;
}

function daysInJalaliMonth(year, month) {
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  return isJalaliLeap(year) ? 30 : 29;
}

function parseJalaliParts(iso) {
  const clean = toLatinDigits(iso || toJalaliISO()).replace(/-/g, '/');
  const m = clean.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return parseJalaliParts(toJalaliISO());
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

/**
 * باز کردن پنجره انتخاب تاریخ شمسی روی یک فیلد ورودی
 */
function openJalaliDatePicker(initialValue, onSelect) {
  const cur = parseJalaliParts(initialValue);
  let viewYear = cur.y;
  let viewMonth = cur.m;

  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog picker-dialog';

  const render = () => {
    const totalDays = daysInJalaliMonth(viewYear, viewMonth);
    const today = parseJalaliParts(toJalaliISO());
    let daysHtml = '';
    for (let d = 1; d <= totalDays; d += 1) {
      const isSelected = viewYear === cur.y && viewMonth === cur.m && d === cur.d;
      const isToday = viewYear === today.y && viewMonth === today.m && d === today.d;
      daysHtml += `<button type="button" class="cal-day ${isSelected ? 'selected' : ''} ${isToday ? 'today' : ''}" data-day="${d}">${faNumber(d)}</button>`;
    }

    dialog.innerHTML = `
      <div class="dialog-header">
        <h2>📅 انتخاب تاریخ شمسی</h2>
        <button type="button" class="icon-btn" data-cal-close aria-label="بستن">✕</button>
      </div>
      <div class="dialog-body">
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm" data-cal-nav="-1">‹ ماه قبل</button>
          <strong>${esc(PERSIAN_MONTHS[viewMonth - 1])} ${faNumber(viewYear)}</strong>
          <button type="button" class="btn btn-sm" data-cal-nav="1">ماه بعد ›</button>
        </div>
        <div class="cal-grid">${daysHtml}</div>
        <div class="toolbar justify-between">
          <button type="button" class="btn btn-sm btn-gold" data-cal-today>امروز</button>
          <button type="button" class="btn btn-sm" data-cal-clear>پاک کردن تاریخ</button>
        </div>
      </div>
    `;

    dialog.querySelector('[data-cal-close]')?.addEventListener('click', () => dialog.close());
    dialog.querySelectorAll('[data-cal-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.calNav);
        viewMonth += delta;
        if (viewMonth < 1) {
          viewMonth = 12;
          viewYear -= 1;
        } else if (viewMonth > 12) {
          viewMonth = 1;
          viewYear += 1;
        }
        render();
      });
    });

    dialog.querySelector('[data-cal-today]')?.addEventListener('click', () => {
      onSelect(toJalaliISO());
      dialog.close();
    });

    dialog.querySelector('[data-cal-clear]')?.addEventListener('click', () => {
      onSelect('');
      dialog.close();
    });

    dialog.querySelectorAll('[data-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = String(btn.dataset.day).padStart(2, '0');
        const m = String(viewMonth).padStart(2, '0');
        onSelect(`${viewYear}/${m}/${d}`);
        dialog.close();
      });
    });
  };

  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  document.body.appendChild(dialog);
  render();
  dialog.showModal();
}

/**
 * فعال‌سازی فرمت زنده ۳ رقم ۳ رقم (تومان) روی فیلدهای عددی مبلغ
 */
function attachTomanFormatter(container) {
  container.querySelectorAll('[data-toman-input]').forEach((input) => {
    const formatCurrent = () => {
      const digits = toLatinDigits(input.value).replace(/\D/g, '');
      input.value = digits ? Number(digits).toLocaleString('en-US') : '';
    };
    formatCurrent();
    input.addEventListener('input', formatCurrent);
  });
}

/**
 * فعال‌سازی دکمه انتخاب تقویم شمسی کنار فیلدهای تاریخ
 */
function attachJalaliPickers(container) {
  container.querySelectorAll('[data-jalali-trigger]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.jalaliTrigger;
      const input = container.querySelector(`#${targetId}`) || document.getElementById(targetId);
      if (!input) return;
      openJalaliDatePicker(input.value, (picked) => {
        input.value = picked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
  });
}

/**
 * صدای اعلان ملایم بدون نیاز به فایل صوتی خارجی (Web Audio API)
 * @param {'chat'|'order'} kind
 */
function playNotificationChime(kind = 'chat') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = kind === 'order' ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.11;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.2);
    });
  } catch {
    // ignore autoplay restriction
  }
}

export {
  openJalaliDatePicker,
  attachTomanFormatter,
  attachJalaliPickers,
  playNotificationChime,
};
