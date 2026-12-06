/**
 * مولد کد QR خالص جاوااسکریپت (بدون کتابخانه خارجی، سازگار با CSP سخت‌گیرانه)
 * استاندارد ISO/IEC 18004 — حالت Byte، سطح تصحیح خطای M، نسخه‌های ۱ تا ۹ (تا ۱۸۰ بایت UTF-8)
 *
 * کاربردها:
 * - ساخت SVG تمیز بدون هیچ inline style برای برچسب پستی و کارت جزئیات سفارش
 * - لینک مستقیم رهگیری اداره پست: https://tracking.post.ir/?id={barcode}
 */

import { esc } from '../core/security.js';
import { faNumber, displayJalali } from '../core/jalali.js';
import { openDialog } from '../ui/feedback.js';

// جدول نسخه‌های ۱ تا ۹ در سطح تصحیح خطای M (ISO/IEC 18004 Table 9)
// [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
const VERSION_SPECS_M = [
  [1, 26, 10, 1, 16, 0, 0],
  [2, 44, 16, 1, 28, 0, 0],
  [3, 70, 26, 1, 44, 0, 0],
  [4, 100, 18, 2, 32, 0, 0],
  [5, 134, 24, 2, 43, 0, 0],
  [6, 172, 16, 4, 27, 0, 0],
  [7, 196, 18, 4, 31, 0, 0],
  [8, 242, 22, 2, 38, 2, 39],
  [9, 292, 22, 3, 36, 2, 37],
];

const ALIGN_CENTERS = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
};

const VERSION_INFO_BITS = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
};

// میدان گالوا GF(256) با چندجمله‌ای 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(String(str || ''));
  }
  const s = unescape(encodeURIComponent(String(str || '')));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

function buildDataCodewords(bytes, totalDataBytes) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };
  // Mode: Byte (0100), Count: 8 bits (for V1-V9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }
  const capacityBits = totalDataBytes * 8;
  const term = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < term; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalDataBytes);
  let idx = 0;
  for (let i = 0; i < bits.length && idx < totalDataBytes; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
    out[idx++] = b;
  }
  const pads = [0xec, 0x11];
  let p = 0;
  while (idx < totalDataBytes) {
    out[idx++] = pads[p % 2];
    p += 1;
  }
  return out;
}

function interleaveBlocks(dataCodewords, spec) {
  const [, , ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1Blocks; i += 1) {
    const blk = dataCodewords.slice(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i += 1) {
    const blk = dataCodewords.slice(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
  }

  const maxDataLen = Math.max(g1Data, g2Data);
  const result = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      result.push(ec[i]);
    }
  }
  return new Uint8Array(result);
}

function formatInfoBitsM(mask) {
  // سطح M => 00
  const data = (0b00 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(mat, size) {
  let penalty = 0;
  // Rule 1: runs of 5+ same color
  for (let r = 0; r < size; r += 1) {
    let runColor = mat[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (mat[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = mat[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (mat[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (mat[r][c]) dark += 1;
    }
  }
  const pct = (dark * 100) / (size * size);
  const dev = Math.floor(Math.abs(pct - 50) / 5);
  penalty += dev * 10;
  return penalty;
}

function writeFormatBits(mat, size, mask) {
  const bits = formatInfoBitsM(mask);
  const coords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const coords2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i += 1) {
    const bit = (bits >>> (14 - i)) & 1;
    const [r1, c1] = coords1[i];
    const [r2, c2] = coords2[i];
    mat[r1][c1] = bit;
    mat[r2][c2] = bit;
  }
}

/**
 * رمزگذاری متن به ماتریس QR (سطح M، نسخه‌های ۱ تا ۹)
 */
function encodeQrMatrix(text) {
  const bytes = utf8Bytes(text);
  const spec = VERSION_SPECS_M.find((s) => {
    const dataBytes = s[3] * s[4] + s[5] * s[6];
    return bytes.length <= dataBytes - 2;
  });
  if (!spec) {
    throw new Error('متن برای کد QR بیش از حد طولانی است (حداکثر ۱۸۰ بایت).');
  }
  const version = spec[0];
  const totalDataBytes = spec[3] * spec[4] + spec[5] * spec[6];
  const size = version * 4 + 17;

  const dataCw = buildDataCodewords(bytes, totalDataBytes);
  const fullCw = interleaveBlocks(dataCw, spec);

  const base = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r][c] = val ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inside &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = ALIGN_CENTERS[version] || [];
  for (const cr of centers) {
    for (const cc of centers) {
      if (isFunc[cr][cc]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(cr + dr, cc + dc, dark ? 1 : 0);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0 ? 1 : 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Dark module
  setFunc(size - 8, 8, 1);

  // Reserve format info cells
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }

  // Version info (V7-V9)
  if (version >= 7 && VERSION_INFO_BITS[version]) {
    const vBits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i += 1) {
      const bit = (vBits >>> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFunc(r, c, bit);
      setFunc(c, r, bit);
    }
  }

  // Data placement (zigzag upward/downward)
  let bitIdx = 0;
  const totalBits = fullCw.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (fullCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        base[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Pick optimal mask (0..7)
  let bestMask = 0;
  let bestScore = Infinity;
  let bestMat = null;

  for (let m = 0; m < 8; m += 1) {
    const cand = base.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && maskBit(m, r, c)) {
          cand[r][c] ^= 1;
        }
      }
    }
    writeFormatBits(cand, size, m);
    const score = evaluatePenalty(cand, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = m;
      bestMat = cand;
    }
  }

  return { version, size, mask: bestMask, modules: bestMat };
}

/**
 * خروجی SVG استاندارد با حاشیه آرام ۴ ماژول (بدون هیچ inline style)
 */
function renderQrSvg(text, { label = 'کد QR رهگیری پستی', className = 'qr-svg' } = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const quiet = 4;
  const full = size + quiet * 2;
  const cmds = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        cmds.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg class="${esc(className)}" viewBox="0 0 ${full} ${full}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#ffffff"/><path d="${cmds.join('')}" fill="#111111"/></svg>`;
}

/**
 * ساخت لینک رهگیری اداره پست برای سفارش/بارکد
 */
function buildTrackingQrPayload(order) {
  const bc = String(order?.parcel?.barcode || order?.barcode || '').trim();
  if (bc) return `https://tracking.post.ir/?id=${encodeURIComponent(bc)}`;
  return `EL-ORDER-${order?.oc || order?.code || order?.id || ''}`;
}

/**
 * دیالوگ قابل چاپ برچسب پستی + کد QR رهگیری برای یک سفارش
 */
function openShippingLabelQrModal(order) {
  if (!order) return;
  const barcode = String(order.parcel?.barcode || order.barcode || '').trim();
  const payload = buildTrackingQrPayload(order);
  const qrSvg = renderQrSvg(payload, { label: `کد QR رهگیری سفارش #${order.oc || order.code}` });

  openDialog({
    title: `🏷️ برچسب پستی و کد QR · سفارش #${faNumber(order.oc || order.code)}`,
    html: `
      <div class="stack">
        <div class="toolbar justify-between no-print">
          <span class="small muted">${barcode ? 'با اسکن کد QR مستقیماً صفحه رهگیری اداره پست باز می‌شود.' : 'بارکد پستی ثبت نشده؛ کد QR حاوی شناسه سفارش است.'}</span>
          <button type="button" class="btn btn-primary btn-sm" id="qr-print-btn">🖨️ چاپ برچسب</button>
        </div>
        <article class="postal-label-card qr-label-card">
          <div class="postal-label-head">
            <strong>امپراطور چرم</strong>
            <span class="mono small">#${faNumber(order.oc || order.code)}</span>
          </div>
          <div class="qr-label-grid">
            <div class="stack gap-sm">
              <div class="postal-label-sec">
                <div><strong>گیرنده:</strong> ${esc(order.customerName || '—')}</div>
                <div><strong>موبایل:</strong> <span class="ltr mono">${esc(order.displayPhone || order.phone || '—')}</span></div>
                <div><strong>شهر:</strong> ${esc(order.city || 'نامشخص')}</div>
                <div><strong>آدرس:</strong> ${esc(order.address || 'ثبت نشده')}</div>
                ${order.postal_code ? `<div><strong>کدپستی:</strong> <span class="ltr mono">${esc(order.postal_code)}</span></div>` : ''}
              </div>
              <div class="postal-label-sec small">
                <div><strong>محصول:</strong> ${esc(order.product || '—')} (${esc(order.color || '—')} / ${esc(order.size || '—')})</div>
                <div><strong>تاریخ:</strong> ${displayJalali(order.parcel?.date || order.date)}</div>
                ${barcode ? `<div><strong>بارکد پستی:</strong> <span class="ltr mono fw-bold">${esc(barcode)}</span></div>` : ''}
              </div>
            </div>
            <div class="qr-box">
              ${qrSvg}
              <span class="small muted">${barcode ? 'اسکن رهگیری پست' : 'کد سفارش'}</span>
            </div>
          </div>
          <div class="postal-label-foot">
            <span>فرستنده: گالری امپراطور چرم</span>
            <span>با تشکر از خرید شما 🌹</span>
          </div>
        </article>
      </div>
    `,
    onMount(body) {
      body.querySelector('#qr-print-btn')?.addEventListener('click', () => window.print());
    },
  });
}

export {
  encodeQrMatrix,
  renderQrSvg,
  buildTrackingQrPayload,
  openShippingLabelQrModal,
};
