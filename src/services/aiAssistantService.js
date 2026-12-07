/**
 * سرویس کلاینت دستیار هوشمند، مشاوره کیف و کفش، چت صوتی، آموزش صوتی و مدیریت سهمیه
 *
 * ارتباط امن با API سمت سرور:
 * - POST /api/ai/reply        پاسخ خودکار هوشمند + پیشنهاد محصول + خلاصه کوتاه صوتی
 * - POST /api/ai/transcribe   تبدیل پیام صوتی مشتری به متن فارسی
 * - POST /api/ai/train-voice  آموزش صوتی مدیر و تبدیل خودکار به قانون آموزشی
 * - POST /api/ai/tts          تولید پاسخ صوتی کوتاه خودکار (WAV)
 */

import { store, ORDER_STATUSES } from '../core/store.js';
import { toJalaliISO, normalizePhone, faNumber } from '../core/jalali.js';
import { cleanText } from '../core/security.js';

function resolveAiEndpoint(pathSuffix) {
  try {
    const state = store.getState();
    const host = window.location?.hostname || '';
    const proto = window.location?.protocol || '';
    if (proto === 'file:' || host.endsWith('.github.io')) {
      const restUrl = String(state.settings?.domesticBaseUrl || '').trim();
      if (/^https?:\/\//i.test(restUrl)) {
        const origin = new URL(restUrl).origin;
        return `${origin}${pathSuffix}`;
      }
    }
  } catch {
    // Fallback to relative same-origin path
  }
  return pathSuffix;
}

function getCustomerQuotaKey(threadOrPhone, fallbackName = 'guest') {
  const phone = normalizePhone(typeof threadOrPhone === 'string' ? threadOrPhone : threadOrPhone?.phone || '');
  if (phone) return phone;
  const name = cleanText(typeof threadOrPhone === 'object' ? threadOrPhone?.customerName : fallbackName, 40);
  return `guest_${name || 'visitor'}`;
}

function getQuotaSnapshot(state, customerKey = '') {
  const today = toJalaliISO();
  const bot = state.aiBot || {};
  const q = bot.quota || {};
  const isSameDay = q.date === today;

  const dailyLimit = Math.max(1, Number(q.dailyLimit) || 100);
  const perCustomerLimit = Math.max(1, Number(q.perCustomerDailyLimit) || 15);
  const usedToday = isSameDay ? Math.max(0, Number(q.usedToday) || 0) : 0;
  const remainingToday = Math.max(0, dailyLimit - usedToday);

  const byCustomer = isSameDay && q.byCustomer && typeof q.byCustomer === 'object' ? q.byCustomer : {};
  const custRec = customerKey ? byCustomer[customerKey] : null;
  const customerUsed = custRec ? Math.max(0, Number(custRec.used) || 0) : 0;
  const customerRemaining = Math.max(0, perCustomerLimit - customerUsed);

  let allowed = true;
  let reason = '';
  if (remainingToday <= 0) {
    allowed = false;
    reason = 'daily_total';
  } else if (customerKey && customerRemaining <= 0) {
    allowed = false;
    reason = 'customer_daily';
  }

  return {
    date: today,
    dailyLimit,
    perCustomerLimit,
    usedToday,
    remainingToday,
    customerUsed,
    customerRemaining,
    byCustomer,
    allowed,
    reason,
  };
}

function formatQuotaNotice(snap, showToCustomer = true) {
  if (!showToCustomer || !snap) return '';
  return `سهمیه پاسخ‌گویی هوشمند امروز: ${faNumber(snap.remainingToday)} از ${faNumber(snap.dailyLimit)} پیام باقی‌مانده · سهمیه شما: ${faNumber(snap.customerRemaining)} از ${faNumber(snap.perCustomerLimit)} پیام`;
}

function recordQuotaUsage(customerKey, customerName) {
  const today = toJalaliISO();
  store.update((s) => {
    const q = s.aiBot.quota;
    if (q.date !== today) {
      q.date = today;
      q.usedToday = 0;
      q.byCustomer = {};
    }
    q.usedToday = (Number(q.usedToday) || 0) + 1;
    if (customerKey) {
      const prev = q.byCustomer[customerKey] || { name: customerName || 'مشتری', used: 0, lastAt: 0 };
      q.byCustomer[customerKey] = {
        name: customerName || prev.name || 'مشتری',
        used: (Number(prev.used) || 0) + 1,
        lastAt: Date.now(),
      };
    }
  });
}

function resetTodayQuota() {
  const today = toJalaliISO();
  store.update((s) => {
    s.aiBot.quota.date = today;
    s.aiBot.quota.usedToday = 0;
    s.aiBot.quota.byCustomer = {};
  }, 'بازنشانی سهمیه روزانه پاسخ‌گویی هوشمند');
}

async function checkAiServerStatus() {
  try {
    const res = await fetch(resolveAiEndpoint('/api/ai/status'), { cache: 'no-store' });
    if (!res.ok) return { ok: false, available: false };
    const data = await res.json();
    return {
      ok: Boolean(data?.ok),
      available: Boolean(data?.available),
      model: data?.model || '',
    };
  } catch {
    return { ok: false, available: false };
  }
}

async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('خواندن فایل صوتی ناموفق بود.'));
    reader.readAsDataURL(blob);
  });
}

async function synthesizeReplyVoice(text, voiceName, tone) {
  const clean = cleanText(text, 360);
  if (!clean) return { ok: false, error: 'متن پاسخ صوتی خالی است.' };
  const res = await fetch(resolveAiEndpoint('/api/ai/tts'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: clean,
      voiceName: voiceName || 'Kore',
      tone: tone || 'friendly',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.audioBase64) {
    return { ok: false, error: data?.error || 'تولید پاسخ صوتی ناموفق بود.' };
  }
  return {
    ok: true,
    audioBase64: data.audioBase64,
    mimeType: data.mimeType || 'audio/wav',
    audioDataUrl: `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`,
  };
}

async function transcribeCustomerAudio(blob) {
  const audioBase64 = await blobToBase64(blob);
  const res = await fetch(resolveAiEndpoint('/api/ai/transcribe'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      mimeType: blob.type || 'audio/webm',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تبدیل ویس به متن ناموفق بود.');
  }
  return data.text;
}

async function trainAiFromVoice(blob) {
  const audioBase64 = await blobToBase64(blob);
  const res = await fetch(resolveAiEndpoint('/api/ai/train-voice'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      mimeType: blob.type || 'audio/webm',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'پردازش آموزش صوتی ناموفق بود.');
  }
  return {
    transcript: data.transcript || '',
    title: data.title || 'آموزش صوتی مدیر',
    category: data.category || 'فروش و تخفیف',
    instruction: data.instruction || data.transcript || '',
  };
}

async function requestAiCustomerReply({ thread, customerText, fromVoice = false, forceVoiceReply = false }) {
  const state = store.getState();
  const bot = state.aiBot;
  if (!bot?.enabled) {
    return { ok: false, disabled: true, error: 'پاسخ‌گویی خودکار هوش مصنوعی غیرفعال است.' };
  }

  const mods = bot.modules || {};
  const customerKey = getCustomerQuotaKey(thread);
  const beforeQuota = getQuotaSnapshot(state, customerKey);

  if (!beforeQuota.allowed) {
    const quotaText = formatQuotaNotice(beforeQuota, mods.showQuotaToCustomer !== false);
    return {
      ok: false,
      quotaExceeded: true,
      reply: bot.quotaExceededMessage || 'سهمیه پاسخ‌گویی هوشمند امروز تکمیل شده است.',
      quotaText,
      quotaSnapshot: beforeQuota,
    };
  }

  const normPhone = normalizePhone(thread?.phone || '');
  const customerProfile = normPhone
    ? state.customers.find((c) => !c.archived && normalizePhone(c.phone) === normPhone)
    : null;
  const relatedOrders =
    mods.orderTracking !== false && normPhone
      ? state.orders
          .filter((o) => !o.archived && normalizePhone(o.phone) === normPhone)
          .slice(0, 6)
          .map((o) => ({
            code: o.code,
            product: o.product,
            color: o.color,
            size: o.size,
            status: o.status,
            statusLabel: ORDER_STATUSES[o.status]?.label || o.status,
            barcode: o.barcode || '',
            date: o.date || '',
            amount: o.amount || 0,
          }))
      : [];

  const activeCatalog = (bot.catalog || []).filter((p) => p && p.inStock !== false);
  const activeButtons = mods.glassButtonsEnabled !== false
    ? (bot.glassButtons || []).filter((b) => b && b.enabled !== false)
    : [];
  const activeTraining = (bot.trainingNotes || []).filter((n) => n && n.enabled !== false && n.content);

  const history = (thread?.messages || [])
    .slice(-8)
    .map((m) => ({
      from: m.from === 'customer' ? 'customer' : 'agent',
      text: m.text || '',
    }));

  const payload = {
    message: customerText,
    history,
    customer: {
      name: thread?.customerName || customerProfile?.name || 'مشتری گرامی',
      phone: normPhone,
      city: customerProfile?.city || '',
      shoeSize: customerProfile?.shoeSize || '',
      favoriteColor: customerProfile?.favoriteColor || '',
      favoriteStyle: customerProfile?.favoriteStyle || '',
      orders: relatedOrders,
    },
    catalog: activeCatalog,
    glassButtons: activeButtons.map((b) => ({ id: b.id, label: b.label, actionType: b.actionType })),
    trainingNotes: activeTraining.map((n) => ({
      id: n.id,
      title: n.title,
      category: n.category,
      content: n.content,
      enabled: true,
    })),
    config: {
      storeName: bot.storeName || 'امپراطور چرم',
      tone: bot.tone || 'friendly',
      customGreeting: bot.customGreeting || '',
      bagShoeAdvisor: mods.bagShoeAdvisor !== false,
      smartRecommendations: mods.smartRecommendations !== false,
      sizeGuide: mods.sizeGuide !== false,
      careGuide: mods.careGuide !== false,
      orderTracking: mods.orderTracking !== false,
      showQuotaToCustomer: mods.showQuotaToCustomer !== false,
      voiceReplyEnabled: mods.voiceReplyEnabled !== false,
      quotaUsed: beforeQuota.usedToday + 1,
      quotaLimit: beforeQuota.dailyLimit,
      quotaRemaining: Math.max(0, beforeQuota.remainingToday - 1),
      customerQuotaRemaining: Math.max(0, beforeQuota.customerRemaining - 1),
      customerQuotaLimit: beforeQuota.perCustomerLimit,
    },
  };

  let res;
  try {
    res = await fetch(resolveAiEndpoint('/api/ai/reply'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('ارتباط با سرور هوش مصنوعی برقرار نشد. برای پاسخ خودکار AI برنامه را روی سرور اجرا کنید.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'خطا در دریافت پاسخ از هوش مصنوعی.');
  }

  // ثبت مصرف سهمیه پس از پاسخ موفق
  recordQuotaUsage(customerKey, thread?.customerName || 'مشتری');
  const afterQuota = getQuotaSnapshot(store.getState(), customerKey);
  const quotaText = formatQuotaNotice(afterQuota, mods.showQuotaToCustomer !== false);

  const suggestedProducts = (data.suggestedProductIds || [])
    .map((id) => activeCatalog.find((p) => p.id === id))
    .filter(Boolean);

  const suggestedButtons = (data.suggestedButtonIds || [])
    .map((id) => activeButtons.find((b) => b.id === id))
    .filter(Boolean);

  let audioDataUrl = '';
  let ttsWarning = '';
  const shouldSpeak = (mods.voiceReplyEnabled !== false && (fromVoice || forceVoiceReply || mods.voiceReplyEnabled === true));
  if (shouldSpeak && data.voiceSummary) {
    try {
      const tts = await synthesizeReplyVoice(data.voiceSummary, bot.voice?.voiceName || 'Kore', bot.tone || 'friendly');
      if (tts.ok && tts.audioDataUrl) {
        audioDataUrl = tts.audioDataUrl;
      } else if (tts.error) {
        ttsWarning = tts.error;
      }
    } catch {
      ttsWarning = 'تولید فایل صوتی پاسخ با خطا مواجه شد.';
    }
  }

  return {
    ok: true,
    reply: data.reply,
    voiceSummary: data.voiceSummary || '',
    audioDataUrl,
    ttsWarning,
    suggestedProducts,
    suggestedButtons,
    intent: data.intent || '',
    followUpNote: data.followUpNote || '',
    quotaText,
    quotaSnapshot: afterQuota,
  };
}

function pickSupportedAudioMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function createVoiceRecorder() {
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let startedAt = 0;

  const isSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined');

  const cleanup = () => {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    mediaRecorder = null;
    chunks = [];
  };

  const start = async () => {
    if (!isSupported()) {
      throw new Error('مرورگر شما از ضبط صدا پشتیبانی نمی‌کند.');
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      throw new Error('دسترسی میکروفون داده نشد؛ لطفاً مجوز میکروفون مرورگر را فعال کنید.');
    }
    const mimeType = pickSupportedAudioMime();
    chunks = [];
    startedAt = Date.now();
    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    mediaRecorder.start(200);
    return { mimeType: mediaRecorder.mimeType || mimeType || 'audio/webm' };
  };

  const stop = () =>
    new Promise((resolve, reject) => {
      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        cleanup();
        reject(new Error('ضبط فعالی وجود ندارد.'));
        return;
      }
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const mimeType = mediaRecorder.mimeType || 'audio/webm';
      mediaRecorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType });
        cleanup();
        resolve({ blob, durationSec, mimeType });
      };
      mediaRecorder.onerror = () => {
        cleanup();
        reject(new Error('خطا در پایان ضبط صدا.'));
      };
      mediaRecorder.stop();
    });

  const cancel = () => {
    try {
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.onstop = null;
        mediaRecorder.stop();
      }
    } catch {
      // ignore
    }
    cleanup();
  };

  const isRecording = () => Boolean(mediaRecorder && mediaRecorder.state === 'recording');

  return {
    isSupported,
    isRecording,
    start,
    stop,
    cancel,
  };
}

function buildTelegramInlineKeyboardJson(glassButtons) {
  const enabled = (glassButtons || []).filter((b) => b && b.enabled !== false);
  const rowsMap = new Map();
  enabled.forEach((btn) => {
    const r = Math.max(1, Number(btn.row) || 1);
    if (!rowsMap.has(r)) rowsMap.set(r, []);
    const item = { text: `${btn.icon ? `${btn.icon} ` : ''}${btn.label}` };
    if (btn.actionType === 'url' && /^https?:\/\//i.test(btn.payload || '')) {
      item.url = btn.payload;
    } else {
      item.callback_data = `${btn.actionType || 'ai'}:${btn.id}`;
    }
    rowsMap.get(r).push(item);
  });
  const inline_keyboard = Array.from(rowsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, list]) => list);
  return JSON.stringify({ reply_markup: { inline_keyboard } }, null, 2);
}

export {
  getCustomerQuotaKey,
  getQuotaSnapshot,
  formatQuotaNotice,
  resetTodayQuota,
  checkAiServerStatus,
  requestAiCustomerReply,
  transcribeCustomerAudio,
  trainAiFromVoice,
  synthesizeReplyVoice,
  createVoiceRecorder,
  buildTelegramInlineKeyboardJson,
};
