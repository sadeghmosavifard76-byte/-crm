/**
 * ماژول «دستیار هوشمند، مشاوره کیف و کفش، چت صوتی، آموزش صوتی و دکمه‌های شیشه‌ای»
 *
 * زیربخش‌ها:
 * 1. گفتگوی خودکار و چت صوتی مشتری (پاسخ خودکار متنی + ویس کوتاه + دکمه‌های شیشه‌ای + سهمیه)
 * 2. کنترل بخش‌های هوش مصنوعی و سهمیه روزانه (فعال/غیرفعال‌سازی مجزای هر قابلیت)
 * 3. تنظیمات و پیش‌نمایش زنده دکمه‌های شیشه‌ای ربات (همراه با خروجی JSON ربات)
 * 4. آموزش صوتی و متنی مدیر + کاتالوگ کیف و کفش
 */

import { esc, cleanText, safeUrl, uid } from '../core/security.js';
import { faNumber, formatToman, normalizePhone } from '../core/jalali.js';
import { createDefaultGlassButtons } from '../core/store.js';
import {
  getCustomerQuotaKey,
  getQuotaSnapshot,
  formatQuotaNotice,
  resetTodayQuota,
  requestAiCustomerReply,
  transcribeCustomerAudio,
  trainAiFromVoice,
  synthesizeReplyVoice,
  createVoiceRecorder,
  buildTelegramInlineKeyboardJson,
} from '../services/aiAssistantService.js';
import { copyToClipboard } from '../services/messaging.js';
import { openDialog, showToast } from '../ui/feedback.js';

let activeSubTab = 'chat';
let activeThreadId = '';
let isAiBusy = false;
let busyStatusText = '';

// حافظه موقت فایل‌های صوتی WAV در رم مرورگر (برای پر نشدن localStorage)
const voiceAudioCache = new Map();

// وضعیت ضبط صوتی مشتری و ضبط آموزش صوتی مدیر
const customerRecorder = createVoiceRecorder();
const trainRecorder = createVoiceRecorder();
let customerRecTimer = null;
let trainRecTimer = null;
let customerRecSeconds = 0;
let trainRecSeconds = 0;
let lastRenderedRoot = null;
let lastRenderedCtx = null;

const MODULE_SWITCHES = Object.freeze([
  {
    key: 'bagShoeAdvisor',
    title: 'مشاوره هوشمند خرید کیف و کفش چرمی',
    desc: 'راهنمایی انتخاب مدل، نوع چرم (گاوی، فلوتر، هورس، بزی) و ست کردن رنگ کیف و کفش',
  },
  {
    key: 'smartRecommendations',
    title: 'پیشنهاد هوشمند محصولات از کاتالوگ',
    desc: 'نمایش کارت محصولات موجود متناسب با نیاز، سلیقه، سایز و بودجه مشتری',
  },
  {
    key: 'sizeGuide',
    title: 'راهنمای هوشمند سایزبندی کفش',
    desc: 'تبدیل دقیق طول کف پا به سانتی‌متر به سایز قالب چرم طبیعی و اعلام شرایط تعویض',
  },
  {
    key: 'careGuide',
    title: 'مشاوره نگهداری، واکس و طول عمر چرم',
    desc: 'آموزش مراقبت، واکس بی‌رنگ، دوری از حرارت و نگهداری اصولی محصولات چرمی',
  },
  {
    key: 'orderTracking',
    title: 'استعلام خودکار وضعیت سفارش و کد رهگیری',
    desc: 'بررسی خودکار سفارش‌های ثبت‌شده مشتری و اعلام وضعیت ارسال یا بارکد ۲۴ رقمی',
  },
  {
    key: 'supportAutoReply',
    title: 'پاسخ‌گویی خودکار در پنجره میز پشتیبانی',
    desc: 'هر پیام جدیدی که در میز پشتیبانی ثبت شود به‌صورت خودکار توسط هوش مصنوعی پاسخ داده شود',
  },
  {
    key: 'showQuotaToCustomer',
    title: 'اعلام سهمیه کل و باقی‌مانده به مشتری',
    desc: 'نمایش تعداد سهمیه روزانه (مثلاً ۱۰۰ پیام) و تعداد پیام باقی‌مانده در ربات برای مشتری',
  },
  {
    key: 'glassButtonsEnabled',
    title: 'نمایش دکمه‌های شیشه‌ای در ربات',
    desc: 'چیدمان دکمه‌های شیشه‌ای ردیفی زیر پیام ربات برای دسترسی تک‌کلیکی مشتری',
  },
  {
    key: 'customerVoiceInput',
    title: 'چت صوتی مشتری (ارسال ویس)',
    desc: 'امکان ارسال پیام صوتی توسط مشتری و تبدیل خودکار ویس فارسی به متن و پاسخ هوشمند',
  },
  {
    key: 'voiceReplyEnabled',
    title: 'پاسخ صوتی کوتاه خودکار هوش مصنوعی',
    desc: 'تولید یک ویس کوتاه و طبیعی در کنار پاسخ متنی برای هر جواب خودکار ربات',
  },
  {
    key: 'voiceAutoPlay',
    title: 'پخش خودکار ویس پاسخ هوش مصنوعی',
    desc: 'پخش خودکار پاسخ صوتی کوتاه بلافاصله پس از آماده شدن در صفحه گفتگو',
  },
]);

const ACTION_TYPE_LABELS = Object.freeze({
  ai_prompt: 'مشاوره هوشمند AI',
  order_track: 'پیگیری خودکار سفارش',
  static_reply: 'پاسخ آماده (بدون مصرف سهمیه)',
  url: 'لینک مستقیم خارجی',
});

const GLASS_STYLE_LABELS = Object.freeze({
  'glass-gold': 'شیشه‌ای طلایی',
  'glass-brand': 'شیشه‌ای چرمی',
  'glass-ok': 'شیشه‌ای زمردی',
  'glass-neutral': 'شیشه‌ای کلاسیک',
});

const VOICE_OPTIONS = Object.freeze([
  { value: 'Kore', label: 'Kore — صدای گرم و صمیمی (پیشنهادی)' },
  { value: 'Zephyr', label: 'Zephyr — صدای شفاف و آرام' },
  { value: 'Puck', label: 'Puck — صدای پرانرژی و سریع' },
  { value: 'Charon', label: 'Charon — صدای رسمی و موقر' },
  { value: 'Fenrir', label: 'Fenrir — صدای عمیق و محکم' },
]);

function setAiInitialTab(tab) {
  if (['chat', 'controls', 'glass', 'training'].includes(tab)) {
    activeSubTab = tab;
  }
}

function getVoiceAudioForMessage(msgId) {
  return voiceAudioCache.get(msgId) || '';
}

function setVoiceAudioForMessage(msgId, dataUrl) {
  if (!msgId || !dataUrl) return;
  voiceAudioCache.set(msgId, dataUrl);
  if (voiceAudioCache.size > 40) {
    const firstKey = voiceAudioCache.keys().next().value;
    if (firstKey) voiceAudioCache.delete(firstKey);
  }
}

function renderGlassKeyboardHtml(glassButtons, attrPrefix = 'data-gbtn') {
  const active = (glassButtons || []).filter((b) => b && b.enabled !== false);
  if (!active.length) return '';

  const rowsMap = new Map();
  active.forEach((btn) => {
    const r = Math.max(1, Number(btn.row) || 1);
    if (!rowsMap.has(r)) rowsMap.set(r, []);
    rowsMap.get(r).push(btn);
  });

  const sortedRows = Array.from(rowsMap.entries()).sort((a, b) => a[0] - b[0]);

  return `
    <div class="glass-kb" role="group" aria-label="دکمه‌های شیشه‌ای ربات">
      ${sortedRows
        .map(
          ([, btns]) => `
        <div class="glass-kb-row">
          ${btns
            .map((btn) => {
              const styleCls = GLASS_STYLE_LABELS[btn.style] ? btn.style : 'glass-neutral';
              if (btn.actionType === 'url') {
                const href = safeUrl(btn.payload || '');
                return `<a class="glass-btn ${esc(styleCls)}" href="${esc(href)}" target="_blank" rel="noopener noreferrer">
                  <span class="glass-btn-ic" aria-hidden="true">${esc(btn.icon || '🔗')}</span>
                  <span class="glass-btn-lbl">${esc(btn.label)}</span>
                  <span class="glass-btn-ext" aria-hidden="true">↗</span>
                </a>`;
              }
              return `<button type="button" class="glass-btn ${esc(styleCls)}" ${attrPrefix}="${esc(btn.id)}">
                <span class="glass-btn-ic" aria-hidden="true">${esc(btn.icon || '✦')}</span>
                <span class="glass-btn-lbl">${esc(btn.label)}</span>
              </button>`;
            })
            .join('')}
        </div>`
        )
        .join('')}
    </div>
  `;
}

function rerenderIfMounted() {
  if (lastRenderedRoot && lastRenderedCtx) {
    renderAiAssistantView(lastRenderedRoot, lastRenderedCtx);
  }
}

function tryAutoPlayAudio(dataUrl) {
  if (!dataUrl || typeof Audio === 'undefined') return;
  try {
    const audio = new Audio(dataUrl);
    audio.play().catch(() => {});
  } catch {
    // Autoplay may be blocked by browser policy
  }
}

async function runAutoReplyForThread(ctx, threadId, customerText, opts = {}) {
  const state = ctx.store.getState();
  const thread = (state.supportChat?.threads || []).find((t) => t.id === threadId);
  if (!thread) return;

  isAiBusy = true;
  busyStatusText = state.aiBot?.modules?.voiceReplyEnabled !== false
    ? 'مشاور هوشمند در حال تحلیل و آماده‌سازی پاسخ متنی و صوتی است...'
    : 'مشاور هوشمند در حال نوشتن پاسخ خودکار است...';
  rerenderIfMounted();

  try {
    const res = await requestAiCustomerReply({
      thread,
      customerText,
      fromVoice: Boolean(opts.fromVoice),
      forceVoiceReply: Boolean(opts.forceVoiceReply),
    });

    if (res.disabled) {
      showToast('پاسخ‌گویی خودکار هوش مصنوعی در حال حاضر غیرفعال است.', 'warn');
      return;
    }

    const msgId = uid('ai');
    if (res.quotaExceeded) {
      ctx.store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === threadId);
        if (t) {
          t.messages.push({
            id: msgId,
            from: 'ai',
            sender: 'دستیار هوشمند امپراطور چرم',
            text: res.reply,
            quotaText: res.quotaText,
            quotaExceeded: true,
            at: Date.now(),
          });
          t.updatedAt = Date.now();
        }
      });
      showToast('سهمیه روزانه پیام هوشمند به پایان رسیده است.', 'warn');
      return;
    }

    if (res.audioDataUrl) {
      setVoiceAudioForMessage(msgId, res.audioDataUrl);
    }

    ctx.store.update((s) => {
      const t = s.supportChat.threads.find((x) => x.id === threadId);
      if (t) {
        t.messages.push({
          id: msgId,
          from: 'ai',
          sender: 'مشاور هوشمند امپراطور چرم',
          text: res.reply,
          voiceSummary: res.voiceSummary || '',
          hasVoice: Boolean(res.audioDataUrl),
          suggestedProducts: (res.suggestedProducts || []).map((p) => ({
            id: p.id,
            name: p.name,
            category: p.category,
            leatherType: p.leatherType,
            price: p.price,
            colors: p.colors || [],
            sizes: p.sizes || [],
          })),
          intent: res.intent || '',
          quotaText: res.quotaText || '',
          at: Date.now(),
        });
        t.updatedAt = Date.now();
      }
    });

    if (res.ttsWarning) {
      showToast(`پاسخ متنی ارسال شد (نکته صوتی: ${res.ttsWarning})`, 'warn');
    }

    const latestBot = ctx.store.getState().aiBot;
    if (res.audioDataUrl && latestBot?.modules?.voiceAutoPlay) {
      tryAutoPlayAudio(res.audioDataUrl);
    }
  } catch (err) {
    showToast(err.message || 'خطا در دریافت پاسخ هوش مصنوعی.', 'bad');
  } finally {
    isAiBusy = false;
    busyStatusText = '';
    rerenderIfMounted();
  }
}

async function handleCustomerMessageSubmit(ctx, threadId, text, fromVoice = false) {
  const clean = cleanText(text, 1000);
  if (!clean || !threadId) return;

  ctx.store.update((s) => {
    const t = s.supportChat.threads.find((x) => x.id === threadId);
    if (t) {
      t.messages.push({
        id: uid('cm'),
        from: 'customer',
        text: clean,
        fromVoice: Boolean(fromVoice),
        at: Date.now(),
      });
      t.resolved = false;
      t.updatedAt = Date.now();
    }
  });

  const bot = ctx.store.getState().aiBot;
  if (bot?.enabled) {
    await runAutoReplyForThread(ctx, threadId, clean, { fromVoice });
  } else {
    showToast('پیام مشتری ثبت شد (پاسخ خودکار AI غیرفعال است).', 'warn');
  }
}

async function executeGlassButton(ctx, threadId, buttonId) {
  const state = ctx.store.getState();
  const bot = state.aiBot;
  const btn = (bot.glassButtons || []).find((b) => b.id === buttonId);
  if (!btn || !threadId) return;

  if (btn.actionType === 'url') {
    return;
  }

  if (btn.actionType === 'static_reply') {
    const msgId = uid('ai');
    const customerKey = getCustomerQuotaKey((state.supportChat?.threads || []).find((t) => t.id === threadId));
    const qSnap = getQuotaSnapshot(state, customerKey);
    const quotaText = formatQuotaNotice(qSnap, bot.modules?.showQuotaToCustomer !== false);
    ctx.store.update((s) => {
      const t = s.supportChat.threads.find((x) => x.id === threadId);
      if (t) {
        t.messages.push({
          id: uid('cm'),
          from: 'customer',
          text: `${btn.icon ? `${btn.icon} ` : ''}${btn.label}`,
          fromGlassButton: true,
          at: Date.now(),
        });
        t.messages.push({
          id: msgId,
          from: 'ai',
          sender: 'دستیار هوشمند امپراطور چرم',
          text: btn.payload || 'پاسخ آماده ثبت نشده است.',
          voiceSummary: cleanText(btn.payload || '', 220),
          quotaText: quotaText ? `${quotaText} (پاسخ آماده بدون کسر سهمیه)` : '',
          at: Date.now() + 1,
        });
        t.updatedAt = Date.now();
      }
    });
    return;
  }

  // ai_prompt or order_track -> sends prompt automatically to AI!
  const promptText = cleanText(btn.payload || btn.label, 600);
  await handleCustomerMessageSubmit(ctx, threadId, promptText, false);
}

function renderChatTab(state, ctx) {
  const bot = state.aiBot;
  const mods = bot.modules || {};
  const threads = state.supportChat?.threads || [];
  if (!activeThreadId && threads.length) activeThreadId = threads[0].id;
  const current = threads.find((t) => t.id === activeThreadId) || null;
  const customerKey = current ? getCustomerQuotaKey(current) : '';
  const qSnap = getQuotaSnapshot(state, customerKey);
  const quotaPct = Math.min(100, Math.round((qSnap.usedToday / Math.max(1, qSnap.dailyLimit)) * 100));
  const isRec = customerRecorder.isRecording();

  return `
    <div class="ai-workspace-grid">
      <!-- Sidebar: Threads & Quick Status -->
      <aside class="panel ai-threads-panel">
        <div class="panel-header">
          <h3>گفتگوهای مشتریان</h3>
          <button type="button" class="btn btn-sm btn-primary" id="ai-new-thread-btn">＋ مشتری جدید</button>
        </div>

        <div class="ai-quota-box">
          <div class="toolbar justify-between">
            <span class="small fw-bold">سهمیه روزانه ربات</span>
            <span class="mono small fw-bold">${faNumber(qSnap.remainingToday)} / ${faNumber(qSnap.dailyLimit)}</span>
          </div>
          <progress class="bar-progress ${qSnap.remainingToday <= 10 ? 'bad' : 'ok'}" value="${qSnap.usedToday}" max="${qSnap.dailyLimit}"></progress>
          <div class="small muted">مصرف امروز: ${faNumber(qSnap.usedToday)} پیام (${faNumber(quotaPct)}٪)</div>
        </div>

        <div class="ai-thread-list">
          ${
            threads.length
              ? threads
                  .map((t) => {
                    const lastMsg = (t.messages || [])[t.messages.length - 1];
                    const isAct = t.id === activeThreadId;
                    return `
                  <button type="button" class="ai-thread-item ${isAct ? 'active' : ''}" data-ai-thread="${esc(t.id)}">
                    <div class="toolbar justify-between">
                      <strong>${esc(t.customerName)}</strong>
                      <span class="small muted">${faNumber((t.messages || []).length)} پیام</span>
                    </div>
                    <div class="small muted ai-thread-preview">${esc(lastMsg ? cleanText(lastMsg.text, 48) : 'گفتگوی جدید آماده پاسخ خودکار')}</div>
                  </button>`;
                  })
                  .join('')
              : '<p class="small muted">گفتگویی ثبت نشده است.</p>'
          }
        </div>
      </aside>

      <!-- Main Live Auto-Responder & Voice Chat Stage -->
      <section class="panel ai-stage-panel">
        ${
          current
            ? `
          <div class="ai-stage-header">
            <div>
              <h3>${esc(current.customerName)}</h3>
              <div class="meta-line">
                <span class="mono">${esc(current.phone || 'بدون شماره موبایل')}</span>
                <span>·</span>
                <span>سهمیه این مشتری امروز: ${faNumber(qSnap.customerRemaining)} از ${faNumber(qSnap.perCustomerLimit)} پیام</span>
              </div>
            </div>
            <div class="action-group">
              <button type="button" class="btn btn-sm ${bot.enabled ? 'btn-ok-soft' : 'btn-danger'}" id="ai-quick-master-toggle">
                ${bot.enabled ? 'پاسخ خودکار: فعال' : 'پاسخ خودکار: متوقف'}
              </button>
              <button type="button" class="btn btn-sm" id="ai-clear-chat-btn">پاک‌سازی گفتگو</button>
            </div>
          </div>

          ${
            mods.showQuotaToCustomer !== false
              ? `<div class="ai-customer-quota-strip">
                  <span>سهمیه پاسخ‌گویی هوشمند امروز: <strong>${faNumber(qSnap.remainingToday)}</strong> از <strong>${faNumber(qSnap.dailyLimit)}</strong> پیام باقی‌مانده</span>
                  <span>سهمیه شما: <strong>${faNumber(qSnap.customerRemaining)}</strong> از <strong>${faNumber(qSnap.perCustomerLimit)}</strong></span>
                </div>`
              : ''
          }

          <div class="ai-chat-feed" id="ai-chat-feed">
            <!-- Greeting Message from Bot -->
            <div class="ai-bubble bot">
              <div class="ai-bubble-head">
                <strong>مشاور هوشمند ${esc(bot.storeName || 'امپراطور چرم')}</strong>
                <span class="small muted">خوش‌آمدگویی خودکار</span>
              </div>
              <p class="ai-bubble-text">${esc(bot.customGreeting || '')}</p>
            </div>

            ${(current.messages || [])
              .map((m) => {
                const isBot = m.from === 'ai' || m.from === 'agent';
                const cachedAudio = getVoiceAudioForMessage(m.id);
                const recs = Array.isArray(m.suggestedProducts) ? m.suggestedProducts : [];
                return `
              <div class="ai-bubble ${isBot ? 'bot' : 'customer'}">
                <div class="ai-bubble-head">
                  <strong>${isBot ? esc(m.sender || 'مشاور هوشمند') : esc(current.customerName)}</strong>
                  <span class="small muted">
                    ${m.fromVoice ? 'پیام صوتی · ' : ''}
                    ${m.intent ? `${esc(m.intent)} · ` : ''}
                    ${new Date(m.at).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div class="ai-bubble-text">${esc(m.text).replace(/\n/g, '<br />')}</div>

                ${
                  isBot && cachedAudio
                    ? `<div class="ai-voice-box">
                        <span class="small fw-bold">🔊 پاسخ صوتی کوتاه:</span>
                        <audio class="ai-audio-player" controls src="${esc(cachedAudio)}"></audio>
                      </div>`
                    : isBot && mods.voiceReplyEnabled !== false
                      ? `<div class="ai-voice-actions">
                          <button type="button" class="btn btn-sm btn-ghost" data-ai-speak-msg="${esc(m.id)}">🔊 پخش پاسخ صوتی کوتاه</button>
                        </div>`
                      : ''
                }

                ${
                  recs.length
                    ? `<div class="ai-rec-grid">
                        ${recs
                          .map(
                            (p) => `
                          <div class="ai-rec-card">
                            <div class="ai-rec-top">
                              <strong>${esc(p.name)}</strong>
                              <span class="ai-rec-price mono">${formatToman(p.price)}</span>
                            </div>
                            <div class="small muted">${esc(p.category)} · ${esc(p.leatherType || 'چرم طبیعی')}</div>
                            <div class="small muted">رنگ‌ها: ${esc((p.colors || []).join('، '))}</div>
                            <div class="ai-rec-foot">
                              <span class="small muted">سایز: ${esc((p.sizes || []).slice(0, 4).join('، '))}</span>
                              <button type="button" class="btn btn-sm btn-gold" data-ai-order-prod="${esc(p.id)}">＋ ثبت سفارش</button>
                            </div>
                          </div>`
                          )
                          .join('')}
                      </div>`
                    : ''
                }

                ${m.quotaText ? `<div class="ai-bubble-quota">${esc(m.quotaText)}</div>` : ''}
              </div>`;
              })
              .join('')}

            ${
              isAiBusy
                ? `<div class="ai-bubble bot ai-thinking">
                    <strong>مشاور هوشمند امپراطور چرم</strong>
                    <div class="small">${esc(busyStatusText || 'در حال آماده‌سازی پاسخ...')}</div>
                  </div>`
                : ''
            }
          </div>

          ${
            mods.glassButtonsEnabled !== false
              ? `<div class="ai-glass-dock">
                  <div class="ai-glass-dock-head">
                    <span class="small muted">دکمه‌های شیشه‌ای فعال ربات (لمس کنید تا خودکار پاسخ بدهد)</span>
                    <button type="button" class="btn-link small" id="ai-goto-glass-cfg">ویرایش دکمه‌های شیشه‌ای ←</button>
                  </div>
                  ${renderGlassKeyboardHtml(bot.glassButtons, 'data-ai-gbtn')}
                </div>`
              : `<div class="ai-glass-off small muted">نمایش دکمه‌های شیشه‌ای از پنل تنظیمات غیرفعال شده است.</div>`
          }

          <form id="ai-chat-form" class="ai-composer">
            ${
              mods.customerVoiceInput !== false
                ? `<button type="button" class="btn ${isRec ? 'btn-danger ai-rec-active' : 'btn-gold'}" id="ai-voice-rec-btn" ${isAiBusy ? 'disabled' : ''}>
                    ${isRec ? `⏹ توقف و ارسال ویس (${faNumber(customerRecSeconds)} ثانیه)` : '🎙️ چت صوتی مشتری'}
                  </button>`
                : ''
            }
            <input
              type="text"
              class="input flex-1"
              id="ai-chat-input"
              placeholder="پیام مشتری را بنویسید (مثلاً: کفش رسمی چرم سایز ۴۲ چی پیشنهاد می‌دید؟)..."
              ${isAiBusy || isRec ? 'disabled' : ''}
            />
            <button type="submit" class="btn btn-primary" ${isAiBusy || isRec ? 'disabled' : ''}>ارسال خودکار</button>
          </form>
        `
            : `<div class="empty-state">
                <strong>گفتگویی انتخاب نشده است</strong>
                <span>برای شروع مشاوره هوشمند و تست چت صوتی، روی «مشتری جدید» کلیک کنید.</span>
                <button type="button" class="btn btn-primary" id="ai-empty-new-thread">＋ شروع گفتگوی جدید</button>
              </div>`
        }
      </section>
    </div>
  `;
}

function renderControlsTab(state) {
  const bot = state.aiBot;
  const mods = bot.modules || {};
  const qSnap = getQuotaSnapshot(state);
  const byCustomerEntries = Object.entries(qSnap.byCustomer || {}).sort((a, b) => (b[1]?.used || 0) - (a[1]?.used || 0));

  return `
    <div class="stack">
      <!-- Master Control Card -->
      <section class="panel ai-master-panel">
        <div class="toolbar justify-between">
          <div>
            <h3>وضعیت کل سیستم پاسخ‌گویی خودکار هوش مصنوعی</h3>
            <p class="small muted mt-1">با خاموش کردن این کلید، پاسخ‌گویی خودکار هوش مصنوعی به‌طور کامل متوقف می‌شود اما تنظیمات، کاتالوگ و دکمه‌های شیشه‌ای شما حفظ می‌گردد.</p>
          </div>
          <label class="toggle-switch toggle-lg">
            <input type="checkbox" id="ai-master-enabled" ${bot.enabled ? 'checked' : ''} />
            <span class="toggle-track"></span>
            <span class="toggle-label">${bot.enabled ? 'روشن و خودکار' : 'خاموش'}</span>
          </label>
        </div>
      </section>

      <!-- Granular Module Toggles -->
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>فعال یا غیرفعال‌سازی مجزای بخش‌های هوش مصنوعی</h3>
            <p class="small muted">هر بخشی را که نخواهید می‌توانید به صورت مستقل خاموش کنید؛ تغییرات بلافاصله ذخیره و اعمال می‌شوند.</p>
          </div>
        </div>
        <div class="switch-grid">
          ${MODULE_SWITCHES.map(
            (sw) => `
            <label class="switch-card ${mods[sw.key] !== false ? 'is-on' : 'is-off'}">
              <div class="switch-card-copy">
                <strong>${esc(sw.title)}</strong>
                <span class="small muted">${esc(sw.desc)}</span>
              </div>
              <span class="toggle-switch">
                <input type="checkbox" data-ai-mod="${esc(sw.key)}" ${mods[sw.key] !== false ? 'checked' : ''} />
                <span class="toggle-track"></span>
              </span>
            </label>`
          ).join('')}
        </div>
      </section>

      <!-- Quota & Voice Persona -->
      <div class="two-col">
        <section class="panel">
          <div class="panel-header">
            <h3>مدیریت سهمیه روزانه پاسخ‌گویی</h3>
            <button type="button" class="btn btn-sm btn-danger" id="ai-reset-quota-btn">↺ بازنشانی سهمیه امروز</button>
          </div>

          <div class="ai-quota-box">
            <div class="toolbar justify-between">
              <span class="fw-bold">باقیمانده سهمیه امروز (${esc(qSnap.date)})</span>
              <strong class="mono">${faNumber(qSnap.remainingToday)} از ${faNumber(qSnap.dailyLimit)} پیام</strong>
            </div>
            <progress class="bar-progress ${qSnap.remainingToday <= 10 ? 'bad' : 'ok'}" value="${qSnap.usedToday}" max="${qSnap.dailyLimit}"></progress>
          </div>

          <form id="ai-quota-form" class="stack">
            <div class="form-grid-2">
              <div class="field">
                <label for="ai-daily-limit">سقف کل پیام هوش مصنوعی در روز</label>
                <input type="number" min="1" max="10000" class="input mono" id="ai-daily-limit" value="${esc(qSnap.dailyLimit)}" />
              </div>
              <div class="field">
                <label for="ai-per-cust-limit">سقف روزانه برای هر مشتری</label>
                <input type="number" min="1" max="500" class="input mono" id="ai-per-cust-limit" value="${esc(qSnap.perCustomerLimit)}" />
              </div>
            </div>
            <div class="field">
              <label for="ai-quota-msg">پیام خودکار پس از تکمیل سهمیه روزانه</label>
              <textarea class="textarea" id="ai-quota-msg" rows="2">${esc(bot.quotaExceededMessage || '')}</textarea>
            </div>
            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">ذخیره تنظیمات سهمیه</button>
            </div>
          </form>

          ${
            byCustomerEntries.length
              ? `<div class="table-wrap mt-2">
                  <table class="data-table">
                    <thead><tr><th>مشتری</th><th>پیام امروز</th><th>باقی‌مانده</th></tr></thead>
                    <tbody>
                      ${byCustomerEntries
                        .slice(0, 8)
                        .map(
                          ([, rec]) => `
                        <tr>
                          <td>${esc(rec.name || 'مشتری')}</td>
                          <td class="mono">${faNumber(rec.used || 0)}</td>
                          <td class="mono">${faNumber(Math.max(0, qSnap.perCustomerLimit - (rec.used || 0)))}</td>
                        </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>`
              : '<p class="small muted">امروز هنوز پیامی از سهمیه مصرف نشده است.</p>'
          }
        </section>

        <section class="panel">
          <h3>لحن پاسخ‌گویی، صدای مشاور و پیام خوش‌آمدگویی</h3>
          <form id="ai-persona-form" class="stack">
            <div class="form-grid-2">
              <div class="field">
                <label for="ai-store-name">نام برند در پاسخ ربات</label>
                <input class="input" id="ai-store-name" value="${esc(bot.storeName || 'امپراطور چرم')}" />
              </div>
              <div class="field">
                <label for="ai-tone">لحن مشاوره هوش مصنوعی</label>
                <select class="select" id="ai-tone">
                  <option value="friendly" ${bot.tone === 'friendly' ? 'selected' : ''}>صمیمی، گرم و حرفه‌ای</option>
                  <option value="luxury" ${bot.tone === 'luxury' ? 'selected' : ''}>رسمی، لوکس و اشرافی</option>
                  <option value="sales" ${bot.tone === 'sales' ? 'selected' : ''}>فروش‌محور، سریع و خلاصه</option>
                </select>
              </div>
            </div>

            <div class="field">
              <label for="ai-voice-name">صدای پاسخ صوتی خودکار کوتاه</label>
              <div class="toolbar">
                <select class="select flex-1" id="ai-voice-name">
                  ${VOICE_OPTIONS.map(
                    (v) => `<option value="${esc(v.value)}" ${(bot.voice?.voiceName || 'Kore') === v.value ? 'selected' : ''}>${esc(v.label)}</option>`
                  ).join('')}
                </select>
                <button type="button" class="btn btn-sm btn-gold" id="ai-test-voice-btn">🔊 تست صدا</button>
              </div>
            </div>

            <div class="field">
              <label for="ai-greeting">پیام خوش‌آمدگویی ربات به مشتری</label>
              <textarea class="textarea" id="ai-greeting" rows="3">${esc(bot.customGreeting || '')}</textarea>
            </div>

            <div class="toolbar justify-end">
              <button type="submit" class="btn btn-primary btn-sm">ذخیره شخصیت و صدای ربات</button>
            </div>
          </form>
        </section>
      </div>
    </div>
  `;
}

function renderGlassTab(state) {
  const bot = state.aiBot;
  const buttons = bot.glassButtons || [];
  const enabledCount = buttons.filter((b) => b.enabled !== false).length;

  return `
    <div class="two-col">
      <!-- Glass Buttons Manager -->
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>مدیریت دکمه‌های شیشه‌ای ربات (${faNumber(enabledCount)} فعال)</h3>
            <p class="small muted">دکمه‌هایی که شماره ردیف یکسان دارند به‌صورت شیک کنار هم نمایش داده می‌شوند.</p>
          </div>
          <div class="action-group">
            <button type="button" class="btn btn-sm btn-primary" id="gbtn-add-btn">＋ دکمه جدید</button>
            <button type="button" class="btn btn-sm" id="gbtn-copy-json-btn">📋 کپی JSON ربات</button>
            <button type="button" class="btn btn-sm btn-ghost" id="gbtn-reset-btn">↺ پیش‌فرض</button>
          </div>
        </div>

        <label class="switch-card ${bot.modules?.glassButtonsEnabled !== false ? 'is-on' : 'is-off'}">
          <div class="switch-card-copy">
            <strong>نمایش دکمه‌های شیشه‌ای در گفتگوی مشتری</strong>
            <span class="small muted">فعال یا غیرفعال‌سازی کل کیبورد شیشه‌ای در ربات و میز پشتیبانی</span>
          </div>
          <span class="toggle-switch">
            <input type="checkbox" id="gbtn-master-switch" ${bot.modules?.glassButtonsEnabled !== false ? 'checked' : ''} />
            <span class="toggle-track"></span>
          </span>
        </label>

        <div class="stack">
          ${buttons
            .map(
              (b, idx) => `
            <div class="entity-row-card ${b.enabled === false ? 'is-muted' : ''}">
              <div class="toolbar justify-between">
                <div>
                  <strong>${esc(b.icon || '✦')} ${esc(b.label)}</strong>
                  <div class="meta-line">
                    <span>ردیف ${faNumber(b.row || 1)}</span>
                    <span>·</span>
                    <span>${esc(ACTION_TYPE_LABELS[b.actionType] || b.actionType)}</span>
                    <span>·</span>
                    <span>${esc(GLASS_STYLE_LABELS[b.style] || 'شیشه‌ای')}</span>
                  </div>
                </div>
                <div class="action-group">
                  <button type="button" class="btn btn-sm btn-ghost" data-gbtn-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="انتقال به بالا">↑</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-gbtn-down="${idx}" ${idx === buttons.length - 1 ? 'disabled' : ''} aria-label="انتقال به پایین">↓</button>
                  <button type="button" class="btn btn-sm" data-gbtn-toggle="${esc(b.id)}">${b.enabled === false ? 'فعال‌سازی' : 'خاموش'}</button>
                  <button type="button" class="btn btn-sm" data-gbtn-edit="${esc(b.id)}">ویرایش</button>
                  <button type="button" class="btn btn-sm btn-danger" data-gbtn-del="${esc(b.id)}">حذف</button>
                </div>
              </div>
              <p class="small muted mt-1">${esc(cleanText(b.payload || '', 120))}</p>
            </div>`
            )
            .join('')}
        </div>
      </section>

      <!-- Live Interactive Glass Keyboard Showcase -->
      <section class="panel">
        <h3>پیش‌نمایش زنده دکمه‌های شیشه‌ای در گوشی مشتری</h3>
        <p class="small muted">دکمه‌ها دقیقاً با همین ظاهر شیشه‌ای و چیدمان ردیفی زیر پیام ربات به مشتری نشان داده می‌شوند. با کلیک روی هر دکمه می‌توانید آن را در گفتگو تست کنید.</p>

        <div class="glass-phone-mock">
          <div class="glass-phone-top">
            <strong>${esc(bot.storeName || 'امپراطور چرم')}</strong>
            <span class="small">مشاور هوشمند چرم طبیعی</span>
          </div>
          <div class="glass-phone-bubble">
            <p>${esc(bot.customGreeting || 'سلام! چطور می‌توانم راهنمایی‌تان کنم؟')}</p>
            ${
              bot.modules?.showQuotaToCustomer !== false
                ? `<div class="small glass-phone-quota">${esc(formatQuotaNotice(getQuotaSnapshot(state), true))}</div>`
                : ''
            }
          </div>
          ${
            bot.modules?.glassButtonsEnabled !== false
              ? renderGlassKeyboardHtml(buttons, 'data-preview-gbtn')
              : '<div class="small muted">کیبورد شیشه‌ای هم‌اکنون غیرفعال است.</div>'
          }
        </div>
      </section>
    </div>
  `;
}

function renderTrainingTab(state) {
  const bot = state.aiBot;
  const notes = bot.trainingNotes || [];
  const catalog = bot.catalog || [];
  const isTrainRec = trainRecorder.isRecording();

  return `
    <div class="stack">
      <!-- Voice & Text Training Studio -->
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>🎙️ آموزش صوتی و متنی هوش مصنوعی توسط مدیر</h3>
            <p class="small muted">کافیست صوتی صحبت کنید (مثلاً درباره تخفیف جدید، نحوه ارسال، قالب کفش یا قوانین فروش)؛ هوش مصنوعی گفتار شما را به قانون دقیق تبدیل و در حافظه مشاور ذخیره می‌کند.</p>
          </div>
          <div class="action-group">
            <button type="button" class="btn ${isTrainRec ? 'btn-danger ai-rec-active' : 'btn-gold'}" id="ai-train-voice-btn" ${isAiBusy ? 'disabled' : ''}>
              ${isTrainRec ? `⏹ پایان ضبط و آموزش ربات (${faNumber(trainRecSeconds)} ثانیه)` : '🎙️ شروع آموزش صوتی'}
            </button>
            <button type="button" class="btn btn-primary" id="ai-train-text-btn">＋ افزودن آموزش متنی</button>
          </div>
        </div>

        ${
          isAiBusy && busyStatusText
            ? `<div class="ai-customer-quota-strip">${esc(busyStatusText)}</div>`
            : ''
        }

        <div class="stack">
          ${
            notes.length
              ? notes
                  .map(
                    (n) => `
                <div class="entity-row-card ${n.enabled === false ? 'is-muted' : ''}">
                  <div class="toolbar justify-between">
                    <div>
                      <strong>${esc(n.title)}</strong>
                      <div class="meta-line">
                        <span>${esc(n.category || 'عمومی')}</span>
                        <span>·</span>
                        <span>${n.source === 'voice' ? 'آموزش صوتی 🎙️' : 'آموزش متنی'}</span>
                        <span>·</span>
                        <span>${n.enabled === false ? 'غیرفعال' : 'فعال در پاسخ‌ها'}</span>
                      </div>
                    </div>
                    <div class="action-group">
                      <button type="button" class="btn btn-sm" data-trn-toggle="${esc(n.id)}">${n.enabled === false ? 'فعال‌سازی' : 'غیرفعال'}</button>
                      <button type="button" class="btn btn-sm btn-danger" data-trn-del="${esc(n.id)}">حذف</button>
                    </div>
                  </div>
                  <p class="small mt-1">${esc(n.content)}</p>
                </div>`
                  )
                  .join('')
              : '<div class="empty-state"><strong>هنوز نکته آموزشی ثبت نشده است</strong><span>روی «شروع آموزش صوتی» بزنید و اولین دستورالعمل فروش را صوتی به ربات یاد بدهید.</span></div>'
          }
        </div>
      </section>

      <!-- Bag & Shoe Catalog for Smart Recommendations -->
      <section class="panel">
        <div class="panel-header">
          <div>
            <h3>👜 کاتالوگ کیف و کفش (پایگاه پیشنهاد هوشمند)</h3>
            <p class="small muted">مشاور هوشمند فقط از میان محصولات موجود زیر به مشتریان پیشنهاد دقیق می‌دهد.</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="cat-add-btn">＋ افزودن کیف / کفش</button>
        </div>

        <div class="card-grid">
          ${catalog
            .map(
              (p) => `
            <div class="order-card ${p.inStock === false ? 'is-muted' : ''}">
              <div class="order-card-top">
                <div>
                  <strong>${esc(p.name)}</strong>
                  <div class="meta-line">
                    <span>${esc(p.category)}</span>
                    <span>·</span>
                    <span>${esc(p.leatherType || 'چرم طبیعی')}</span>
                  </div>
                </div>
                <strong class="mono">${formatToman(p.price)}</strong>
              </div>
              <div class="small muted">رنگ‌ها: ${esc((p.colors || []).join('، '))}</div>
              <div class="small muted">سایزها: ${esc((p.sizes || []).join('، '))}</div>
              <div class="small muted">مناسب برای: ${esc(p.occasion || 'عمومی')}</div>
              ${p.description ? `<p class="small">${esc(p.description)}</p>` : ''}
              <div class="order-actions">
                <button type="button" class="btn btn-sm ${p.inStock === false ? '' : 'btn-ok-soft'}" data-cat-stock="${esc(p.id)}">
                  ${p.inStock === false ? 'ناموجود' : 'موجود در پیشنهاد AI'}
                </button>
                <button type="button" class="btn btn-sm" data-cat-edit="${esc(p.id)}">ویرایش</button>
                <button type="button" class="btn btn-sm btn-danger" data-cat-del="${esc(p.id)}">حذف</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </section>
    </div>
  `;
}

function openGlassButtonEditor(ctx, existing = null) {
  openDialog({
    title: existing ? 'ویرایش دکمه شیشه‌ای ربات' : 'افزودن دکمه شیشه‌ای جدید',
    html: `
      <form id="gbtn-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="gb-label">عنوان دکمه *</label>
            <input class="input" id="gb-label" required value="${esc(existing?.label || '')}" placeholder="مثلاً: مشاوره ست کیف و کفش" />
          </div>
          <div class="field">
            <label for="gb-icon">آیکون کوتاه</label>
            <input class="input" id="gb-icon" value="${esc(existing?.icon || '👜')}" maxlength="6" />
          </div>
          <div class="field">
            <label for="gb-row">شماره ردیف چیدمان (۱ تا ۶)</label>
            <input type="number" min="1" max="6" class="input mono" id="gb-row" value="${esc(existing?.row || 1)}" />
          </div>
          <div class="field">
            <label for="gb-style">رنگ و سبک شیشه‌ای</label>
            <select class="select" id="gb-style">
              ${Object.entries(GLASS_STYLE_LABELS)
                .map(([val, lbl]) => `<option value="${esc(val)}" ${(existing?.style || 'glass-neutral') === val ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="gb-type">عملکرد دکمه</label>
            <select class="select" id="gb-type">
              ${Object.entries(ACTION_TYPE_LABELS)
                .map(([val, lbl]) => `<option value="${esc(val)}" ${(existing?.actionType || 'ai_prompt') === val ? 'selected' : ''}>${esc(lbl)}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="gb-payload">پرامپت ارسالی به AI / متن پاسخ ثابت / لینک https:// *</label>
          <textarea class="textarea" id="gb-payload" rows="3" required>${esc(existing?.payload || '')}</textarea>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="gb-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره دکمه شیشه‌ای</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#gb-cancel')?.addEventListener('click', close);
      body.querySelector('#gbtn-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const label = cleanText(body.querySelector('#gb-label').value, 50);
        const icon = cleanText(body.querySelector('#gb-icon').value, 6) || '✦';
        const row = Math.min(6, Math.max(1, Number(body.querySelector('#gb-row').value) || 1));
        const style = body.querySelector('#gb-style').value;
        const actionType = body.querySelector('#gb-type').value;
        const payload = cleanText(body.querySelector('#gb-payload').value, 600);
        if (!label || !payload) return;

        ctx.store.update((s) => {
          if (existing) {
            const target = s.aiBot.glassButtons.find((x) => x.id === existing.id);
            if (target) {
              Object.assign(target, { label, icon, row, style, actionType, payload });
            }
          } else {
            s.aiBot.glassButtons.push({
              id: uid('gbtn'),
              label,
              icon,
              row,
              style,
              actionType,
              payload,
              enabled: true,
            });
          }
        }, existing ? `ویرایش دکمه شیشه‌ای: ${label}` : `افزودن دکمه شیشه‌ای: ${label}`);
        close();
        showToast('تنظیمات دکمه شیشه‌ای ذخیره شد.', 'ok');
      });
    },
  });
}

function openCatalogEditor(ctx, existing = null) {
  openDialog({
    title: existing ? 'ویرایش محصول کاتالوگ هوشمند' : 'افزودن کیف یا کفش به کاتالوگ هوشمند',
    html: `
      <form id="cat-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="cf-name">نام محصول *</label>
            <input class="input" id="cf-name" required value="${esc(existing?.name || '')}" placeholder="مثلاً: کفش آکسفورد چرم گاوی" />
          </div>
          <div class="field">
            <label for="cf-cat">دسته‌بندی</label>
            <select class="select" id="cf-cat">
              ${['کفش مردانه', 'کفش زنانه', 'کیف زنانه', 'کیف مردانه', 'ست و اکسسوری']
                .map((c) => `<option value="${esc(c)}" ${(existing?.category || 'کفش مردانه') === c ? 'selected' : ''}>${esc(c)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="cf-leather">جنس چرم</label>
            <input class="input" id="cf-leather" value="${esc(existing?.leatherType || 'چرم گاوی طبیعی')}" />
          </div>
          <div class="field">
            <label for="cf-price">قیمت (تومان) *</label>
            <input type="number" min="0" class="input mono" id="cf-price" required value="${esc(existing?.price || 3900000)}" />
          </div>
          <div class="field">
            <label for="cf-colors">رنگ‌های موجود (با ویرگول جدا کنید)</label>
            <input class="input" id="cf-colors" value="${esc((existing?.colors || ['مشکی', 'عسلی']).join('، '))}" />
          </div>
          <div class="field">
            <label for="cf-sizes">سایزهای موجود (با ویرگول جدا کنید)</label>
            <input class="input" id="cf-sizes" value="${esc((existing?.sizes || ['40', '41', '42', '43']).join('، '))}" />
          </div>
        </div>
        <div class="field">
          <label for="cf-occ">مناسب چه استایل و موقعیتی است؟</label>
          <input class="input" id="cf-occ" value="${esc(existing?.occasion || 'رسمی و روزمره')}" />
        </div>
        <div class="field">
          <label for="cf-desc">ویژگی‌های مهم (برای توضیح هوشمند به مشتری)</label>
          <textarea class="textarea" id="cf-desc" rows="2">${esc(existing?.description || '')}</textarea>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="cf-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ذخیره محصول</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#cf-cancel')?.addEventListener('click', close);
      body.querySelector('#cat-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const splitCsv = (v) => String(v || '').split(/[،,]+/).map((s) => cleanText(s, 30)).filter(Boolean);
        const name = cleanText(body.querySelector('#cf-name').value, 90);
        const price = Math.max(0, Number(body.querySelector('#cf-price').value) || 0);
        if (!name) return;
        const data = {
          name,
          category: body.querySelector('#cf-cat').value,
          leatherType: cleanText(body.querySelector('#cf-leather').value, 60) || 'چرم طبیعی',
          price,
          colors: splitCsv(body.querySelector('#cf-colors').value),
          sizes: splitCsv(body.querySelector('#cf-sizes').value),
          occasion: cleanText(body.querySelector('#cf-occ').value, 100),
          description: cleanText(body.querySelector('#cf-desc').value, 240),
        };
        ctx.store.update((s) => {
          if (existing) {
            const item = s.aiBot.catalog.find((x) => x.id === existing.id);
            if (item) Object.assign(item, data);
          } else {
            s.aiBot.catalog.unshift({ id: uid('cat'), ...data, inStock: true });
          }
        }, existing ? `ویرایش محصول کاتالوگ AI: ${name}` : `افزودن محصول کاتالوگ AI: ${name}`);
        close();
        showToast('کاتالوگ هوشمند به‌روزرسانی شد.', 'ok');
      });
    },
  });
}

function openNewCustomerThreadDialog(ctx) {
  openDialog({
    title: 'شروع گفتگوی خودکار جدید با مشتری',
    html: `
      <form id="ai-new-th-form" class="stack">
        <div class="form-grid-2">
          <div class="field">
            <label for="anth-name">نام مشتری *</label>
            <input class="input" id="anth-name" required placeholder="مثلاً: سارا محمدی" />
          </div>
          <div class="field">
            <label for="anth-phone">موبایل (برای استعلام خودکار سفارش)</label>
            <input class="input mono" id="anth-phone" placeholder="0912..." />
          </div>
        </div>
        <div class="field">
          <label for="anth-msg">پیام اولیه مشتری (اختیاری — بلافاصله خودکار پاسخ می‌گیرد)</label>
          <textarea class="textarea" id="anth-msg" rows="2" placeholder="مثلاً: سلام، یک کیف عسلی می‌خواستم که با کفش قهوه‌ای ست بشه..."></textarea>
        </div>
        <div class="toolbar justify-end">
          <button type="button" class="btn" id="anth-cancel">انصراف</button>
          <button type="submit" class="btn btn-primary">ایجاد گفتگو</button>
        </div>
      </form>
    `,
    onMount(body, close) {
      body.querySelector('#anth-cancel')?.addEventListener('click', close);
      body.querySelector('#ai-new-th-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = cleanText(body.querySelector('#anth-name').value, 80);
        const phone = normalizePhone(body.querySelector('#anth-phone').value);
        const firstMsg = cleanText(body.querySelector('#anth-msg').value, 600);
        if (!name) return;
        const id = uid('sup');
        ctx.store.update((s) => {
          s.supportChat.threads.unshift({
            id,
            customerName: name,
            phone,
            resolved: false,
            updatedAt: Date.now(),
            messages: [],
          });
        }, `ایجاد گفتگوی هوشمند برای ${name}`);
        activeThreadId = id;
        close();
        if (firstMsg) {
          await handleCustomerMessageSubmit(ctx, id, firstMsg, false);
        }
      });
    },
  });
}

function renderAiAssistantView(root, ctx) {
  lastRenderedRoot = root;
  lastRenderedCtx = ctx;
  const state = ctx.store.getState();
  const bot = state.aiBot;
  const qSnap = getQuotaSnapshot(state);
  const enabledModsCount = MODULE_SWITCHES.filter((m) => bot.modules?.[m.key] !== false).length;

  root.innerHTML = `
    <section class="panel ai-top-header">
      <div class="panel-header">
        <div>
          <h2>دستیار هوشمند، چت صوتی و ربات شیشه‌ای امپراطور چرم</h2>
          <p class="small muted mt-1">
            پاسخ‌گویی خودکار هوشمند، مشاوره خرید کیف و کفش چرمی، چت صوتی دوطرفه و آموزش صوتی مدیر ·
            <strong>${faNumber(qSnap.remainingToday)}</strong> از <strong>${faNumber(qSnap.dailyLimit)}</strong> پیام روزانه باقی‌مانده
          </p>
        </div>
        <div class="meta-line">
          <span class="status-tag ${bot.enabled ? 'ok' : 'bad'}">${bot.enabled ? 'پاسخ خودکار فعال' : 'پاسخ خودکار متوقف'}</span>
          <span>·</span>
          <span>${faNumber(enabledModsCount)} از ${faNumber(MODULE_SWITCHES.length)} بخش فعال</span>
        </div>
      </div>

      <div class="subtabs" role="tablist" aria-label="بخش‌های دستیار هوشمند">
        <button type="button" class="subtab-btn ${activeSubTab === 'chat' ? 'active' : ''}" data-ai-tab="chat">💬 گفتگوی خودکار و چت صوتی</button>
        <button type="button" class="subtab-btn ${activeSubTab === 'controls' ? 'active' : ''}" data-ai-tab="controls">🎛️ کنترل بخش‌های AI و سهمیه</button>
        <button type="button" class="subtab-btn ${activeSubTab === 'glass' ? 'active' : ''}" data-ai-tab="glass">🪟 دکمه‌های شیشه‌ای ربات</button>
        <button type="button" class="subtab-btn ${activeSubTab === 'training' ? 'active' : ''}" data-ai-tab="training">🎙️ آموزش صوتی و کاتالوگ</button>
      </div>
    </section>

    ${
      activeSubTab === 'chat'
        ? renderChatTab(state, ctx)
        : activeSubTab === 'controls'
          ? renderControlsTab(state)
          : activeSubTab === 'glass'
            ? renderGlassTab(state)
            : renderTrainingTab(state)
    }
  `;

  // Sub-tab navigation
  root.querySelectorAll('[data-ai-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSubTab = btn.dataset.aiTab;
      renderAiAssistantView(root, ctx);
    });
  });

  // ===== CHAT TAB HANDLERS =====
  const feedEl = root.querySelector('#ai-chat-feed');
  if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

  root.querySelectorAll('[data-ai-thread]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeThreadId = btn.dataset.aiThread;
      renderAiAssistantView(root, ctx);
    });
  });

  root.querySelector('#ai-new-thread-btn')?.addEventListener('click', () => openNewCustomerThreadDialog(ctx));
  root.querySelector('#ai-empty-new-thread')?.addEventListener('click', () => openNewCustomerThreadDialog(ctx));
  root.querySelector('#ai-goto-glass-cfg')?.addEventListener('click', () => {
    activeSubTab = 'glass';
    renderAiAssistantView(root, ctx);
  });

  root.querySelector('#ai-quick-master-toggle')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.aiBot.enabled = !s.aiBot.enabled;
    }, 'تغییر وضعیت کلی پاسخ‌گویی خودکار هوش مصنوعی');
    showToast(ctx.store.getState().aiBot.enabled ? 'پاسخ‌گویی خودکار هوش مصنوعی فعال شد.' : 'پاسخ‌گویی خودکار هوش مصنوعی متوقف شد.', 'ok');
  });

  root.querySelector('#ai-clear-chat-btn')?.addEventListener('click', () => {
    if (!activeThreadId) return;
    ctx.store.update((s) => {
      const t = s.supportChat.threads.find((x) => x.id === activeThreadId);
      if (t) t.messages = [];
    }, 'پاک‌سازی پیام‌های گفتگوی تست هوش مصنوعی');
    showToast('پیام‌های این گفتگو پاک شد.', 'ok');
  });

  root.querySelector('#ai-chat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = root.querySelector('#ai-chat-input');
    const text = cleanText(input?.value, 1000);
    if (!text || !activeThreadId) return;
    input.value = '';
    await handleCustomerMessageSubmit(ctx, activeThreadId, text, false);
  });

  // Customer Voice Recording -> Transcribe -> Automatic AI Reply (+ Short Voice Reply)
  root.querySelector('#ai-voice-rec-btn')?.addEventListener('click', async () => {
    if (!activeThreadId) return;
    if (customerRecorder.isRecording()) {
      clearInterval(customerRecTimer);
      customerRecTimer = null;
      try {
        const { blob } = await customerRecorder.stop();
        isAiBusy = true;
        busyStatusText = 'در حال تبدیل پیام صوتی مشتری به متن فارسی...';
        rerenderIfMounted();
        const transcript = await transcribeCustomerAudio(blob);
        isAiBusy = false;
        busyStatusText = '';
        await handleCustomerMessageSubmit(ctx, activeThreadId, transcript, true);
      } catch (err) {
        isAiBusy = false;
        busyStatusText = '';
        showToast(err.message || 'خطا در پردازش ویس مشتری.', 'bad');
        rerenderIfMounted();
      }
      return;
    }

    try {
      await customerRecorder.start();
      customerRecSeconds = 0;
      customerRecTimer = setInterval(() => {
        customerRecSeconds += 1;
        const btn = root.querySelector('#ai-voice-rec-btn');
        if (btn) btn.textContent = `⏹ توقف و ارسال ویس (${faNumber(customerRecSeconds)} ثانیه)`;
      }, 1000);
      renderAiAssistantView(root, ctx);
    } catch (err) {
      showToast(err.message || 'ضبط صدا آغاز نشد.', 'bad');
    }
  });

  // On-demand TTS playback for any bot message
  root.querySelectorAll('[data-ai-speak-msg]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const msgId = btn.dataset.aiSpeakMsg;
      const curState = ctx.store.getState();
      const thread = (curState.supportChat?.threads || []).find((t) => t.id === activeThreadId);
      const msg = (thread?.messages || []).find((m) => m.id === msgId);
      if (!msg) return;
      btn.disabled = true;
      btn.textContent = '⏳ در حال تولید ویس کوتاه...';
      try {
        const tts = await synthesizeReplyVoice(
          msg.voiceSummary || cleanText(msg.text, 240),
          curState.aiBot?.voice?.voiceName || 'Kore',
          curState.aiBot?.tone || 'friendly'
        );
        if (!tts.ok) throw new Error(tts.error);
        setVoiceAudioForMessage(msgId, tts.audioDataUrl);
        tryAutoPlayAudio(tts.audioDataUrl);
        renderAiAssistantView(root, ctx);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '🔊 پخش پاسخ صوتی کوتاه';
        showToast(err.message || 'خطا در تولید صدا.', 'bad');
      }
    });
  });

  // Glass buttons inside live chat
  root.querySelectorAll('[data-ai-gbtn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (isAiBusy || !activeThreadId) return;
      await executeGlassButton(ctx, activeThreadId, btn.dataset.aiGbtn);
    });
  });

  // One-click create order from AI recommended leather bag/shoe
  root.querySelectorAll('[data-ai-order-prod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prod = (ctx.store.getState().aiBot.catalog || []).find((p) => p.id === btn.dataset.aiOrderProd);
      const thread = (ctx.store.getState().supportChat?.threads || []).find((t) => t.id === activeThreadId);
      if (!prod) return;
      ctx.actions.openOrderForm?.(null, {
        customerName: thread?.customerName || '',
        phone: thread?.phone || '',
        product: prod.name,
        color: (prod.colors || [])[0] || '',
        size: (prod.sizes || [])[0] || '',
        amount: prod.price || 0,
      });
    });
  });

  // ===== CONTROLS TAB HANDLERS =====
  root.querySelector('#ai-master-enabled')?.addEventListener('change', (e) => {
    const checked = Boolean(e.target.checked);
    ctx.store.update((s) => {
      s.aiBot.enabled = checked;
    }, checked ? 'فعال‌سازی سیستم پاسخ‌گویی خودکار هوش مصنوعی' : 'غیرفعال‌سازی سیستم پاسخ‌گویی خودکار هوش مصنوعی');
    showToast(checked ? 'پاسخ‌گویی خودکار هوش مصنوعی روشن شد.' : 'پاسخ‌گویی خودکار هوش مصنوعی خاموش شد.', 'ok');
  });

  root.querySelectorAll('[data-ai-mod]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const key = cb.dataset.aiMod;
      const checked = Boolean(cb.checked);
      ctx.store.update((s) => {
        s.aiBot.modules[key] = checked;
      }, `تغییر وضعیت ماژول هوش مصنوعی (${key}): ${checked ? 'فعال' : 'غیرفعال'}`);
      showToast(checked ? 'این بخش هوش مصنوعی فعال شد.' : 'این بخش هوش مصنوعی غیرفعال شد.', 'ok');
    });
  });

  root.querySelector('#ai-reset-quota-btn')?.addEventListener('click', () => {
    resetTodayQuota();
    showToast('سهمیه پاسخ‌گویی امروز بازنشانی شد.', 'ok');
  });

  root.querySelector('#ai-quota-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const dailyLimit = Math.min(10000, Math.max(1, Number(root.querySelector('#ai-daily-limit').value) || 100));
    const perCustomerDailyLimit = Math.min(500, Math.max(1, Number(root.querySelector('#ai-per-cust-limit').value) || 15));
    const quotaExceededMessage = cleanText(root.querySelector('#ai-quota-msg').value, 500);
    ctx.store.update((s) => {
      s.aiBot.quota.dailyLimit = dailyLimit;
      s.aiBot.quota.perCustomerDailyLimit = perCustomerDailyLimit;
      if (quotaExceededMessage) s.aiBot.quotaExceededMessage = quotaExceededMessage;
    }, `تنظیم سهمیه روزانه ربات روی ${dailyLimit} پیام`);
    showToast('تنظیمات سهمیه روزانه ذخیره شد.', 'ok');
  });

  root.querySelector('#ai-persona-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const storeName = cleanText(root.querySelector('#ai-store-name').value, 80) || 'امپراطور چرم';
    const tone = root.querySelector('#ai-tone').value;
    const voiceName = root.querySelector('#ai-voice-name').value;
    const customGreeting = cleanText(root.querySelector('#ai-greeting').value, 500);
    ctx.store.update((s) => {
      s.aiBot.storeName = storeName;
      s.aiBot.tone = tone;
      s.aiBot.voice.voiceName = voiceName;
      s.aiBot.customGreeting = customGreeting;
    }, 'به‌روزرسانی لحن، صدا و پیام خوش‌آمدگویی دستیار هوشمند');
    showToast('شخصیت و صدای مشاور هوشمند ذخیره شد.', 'ok');
  });

  root.querySelector('#ai-test-voice-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const voiceName = root.querySelector('#ai-voice-name')?.value || 'Kore';
    const tone = root.querySelector('#ai-tone')?.value || 'friendly';
    btn.disabled = true;
    btn.textContent = '⏳ در حال ساخت نمونه...';
    try {
      const tts = await synthesizeReplyVoice(
        'سلام و خوش آمدید به امپراطور چرم! برای انتخاب کیف و کفش چرم طبیعی باکیفیت، با کمال میل راهنمایی‌تان می‌کنم.',
        voiceName,
        tone
      );
      if (!tts.ok) throw new Error(tts.error);
      tryAutoPlayAudio(tts.audioDataUrl);
      showToast('نمونه صدای انتخاب‌شده پخش شد.', 'ok');
    } catch (err) {
      showToast(err.message || 'تست صدا ناموفق بود.', 'bad');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔊 تست صدا';
    }
  });

  // ===== GLASS BUTTONS TAB HANDLERS =====
  root.querySelector('#gbtn-master-switch')?.addEventListener('change', (e) => {
    ctx.store.update((s) => {
      s.aiBot.modules.glassButtonsEnabled = Boolean(e.target.checked);
    }, 'تغییر وضعیت نمایش دکمه‌های شیشه‌ای ربات');
  });

  root.querySelector('#gbtn-add-btn')?.addEventListener('click', () => openGlassButtonEditor(ctx, null));

  root.querySelector('#gbtn-copy-json-btn')?.addEventListener('click', async () => {
    const json = buildTelegramInlineKeyboardJson(ctx.store.getState().aiBot.glassButtons);
    await copyToClipboard(json);
    showToast('کد JSON دکمه‌های شیشه‌ای (قابل استفاده در ربات تلگرام/بله) کپی شد.', 'ok');
  });

  root.querySelector('#gbtn-reset-btn')?.addEventListener('click', () => {
    ctx.store.update((s) => {
      s.aiBot.glassButtons = createDefaultGlassButtons();
    }, 'بازگردانی دکمه‌های شیشه‌ای پیش‌فرض');
    showToast('دکمه‌های شیشه‌ای پیش‌فرض بازگردانی شدند.', 'ok');
  });

  root.querySelectorAll('[data-gbtn-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.gbtnToggle;
      ctx.store.update((s) => {
        const item = s.aiBot.glassButtons.find((x) => x.id === id);
        if (item) item.enabled = item.enabled === false;
      });
    });
  });

  root.querySelectorAll('[data-gbtn-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = (ctx.store.getState().aiBot.glassButtons || []).find((x) => x.id === btn.dataset.gbtnEdit);
      if (item) openGlassButtonEditor(ctx, item);
    });
  });

  root.querySelectorAll('[data-gbtn-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.gbtnDel;
      ctx.store.update((s) => {
        s.aiBot.glassButtons = s.aiBot.glassButtons.filter((x) => x.id !== id);
      }, 'حذف یک دکمه شیشه‌ای ربات');
      showToast('دکمه شیشه‌ای حذف شد.', 'ok');
    });
  });

  root.querySelectorAll('[data-gbtn-up]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.gbtnUp);
      if (idx <= 0) return;
      ctx.store.update((s) => {
        const arr = s.aiBot.glassButtons;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      });
    });
  });

  root.querySelectorAll('[data-gbtn-down]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.gbtnDown);
      ctx.store.update((s) => {
        const arr = s.aiBot.glassButtons;
        if (idx >= 0 && idx < arr.length - 1) {
          [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
        }
      });
    });
  });

  root.querySelectorAll('[data-preview-gbtn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const btnId = btn.dataset.previewGbtn;
      activeSubTab = 'chat';
      renderAiAssistantView(root, ctx);
      const firstThread = ctx.store.getState().supportChat?.threads?.[0];
      if (!activeThreadId && firstThread) activeThreadId = firstThread.id;
      if (activeThreadId) {
        await executeGlassButton(ctx, activeThreadId, btnId);
      }
    });
  });

  // ===== TRAINING & CATALOG TAB HANDLERS =====
  root.querySelector('#ai-train-voice-btn')?.addEventListener('click', async () => {
    if (trainRecorder.isRecording()) {
      clearInterval(trainRecTimer);
      trainRecTimer = null;
      try {
        const { blob } = await trainRecorder.stop();
        isAiBusy = true;
        busyStatusText = 'در حال تبدیل ویس آموزشی شما به قانون هوشمند در حافظه ربات...';
        rerenderIfMounted();
        const learned = await trainAiFromVoice(blob);
        ctx.store.update((s) => {
          s.aiBot.trainingNotes.unshift({
            id: uid('trn'),
            title: learned.title,
            category: learned.category,
            content: learned.instruction,
            transcript: learned.transcript,
            source: 'voice',
            enabled: true,
            createdAt: Date.now(),
          });
        }, `آموزش صوتی جدید به هوش مصنوعی: ${learned.title}`);
        showToast(`آموزش صوتی «${learned.title}» با موفقیت به حافظه ربات اضافه شد!`, 'ok');
      } catch (err) {
        showToast(err.message || 'پردازش آموزش صوتی ناموفق بود.', 'bad');
      } finally {
        isAiBusy = false;
        busyStatusText = '';
        rerenderIfMounted();
      }
      return;
    }

    try {
      await trainRecorder.start();
      trainRecSeconds = 0;
      trainRecTimer = setInterval(() => {
        trainRecSeconds += 1;
        const btn = root.querySelector('#ai-train-voice-btn');
        if (btn) btn.textContent = `⏹ پایان ضبط و آموزش ربات (${faNumber(trainRecSeconds)} ثانیه)`;
      }, 1000);
      renderAiAssistantView(root, ctx);
    } catch (err) {
      showToast(err.message || 'ضبط آموزش صوتی آغاز نشد.', 'bad');
    }
  });

  root.querySelector('#ai-train-text-btn')?.addEventListener('click', () => {
    openDialog({
      title: 'افزودن نکته آموزشی متنی برای هوش مصنوعی',
      html: `
        <form id="trn-form" class="stack">
          <div class="form-grid-2">
            <div class="field">
              <label for="tr-title">عنوان قانون / آموزش *</label>
              <input class="input" id="tr-title" required placeholder="مثلاً: تخفیف ۱۵٪ کیف‌های عسلی" />
            </div>
            <div class="field">
              <label for="tr-cat">دسته‌بندی</label>
              <select class="select" id="tr-cat">
                <option value="فروش و تخفیف">فروش و تخفیف</option>
                <option value="راهنمای کیف و کفش">راهنمای کیف و کفش</option>
                <option value="ارسال و پست">ارسال و پست</option>
                <option value="لحن و پاسخ‌گویی">لحن و پاسخ‌گویی</option>
                <option value="قوانین تعویض">قوانین تعویض</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label for="tr-content">دستورالعمل دقیق برای هوش مصنوعی *</label>
            <textarea class="textarea" id="tr-content" rows="4" required placeholder="توضیح بدهید ربات در این موضوع دقیقاً چطور به مشتری پاسخ بدهد..."></textarea>
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="tr-cancel">انصراف</button>
            <button type="submit" class="btn btn-primary">ذخیره آموزش</button>
          </div>
        </form>
      `,
      onMount(body, close) {
        body.querySelector('#tr-cancel')?.addEventListener('click', close);
        body.querySelector('#trn-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#tr-title').value, 80);
          const category = body.querySelector('#tr-cat').value;
          const content = cleanText(body.querySelector('#tr-content').value, 800);
          if (!title || !content) return;
          ctx.store.update((s) => {
            s.aiBot.trainingNotes.unshift({
              id: uid('trn'),
              title,
              category,
              content,
              source: 'text',
              enabled: true,
              createdAt: Date.now(),
            });
          }, `افزودن آموزش متنی به هوش مصنوعی: ${title}`);
          close();
          showToast('آموزش جدید در حافظه هوش مصنوعی ثبت شد.', 'ok');
        });
      },
    });
  });

  root.querySelectorAll('[data-trn-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.trnToggle;
      ctx.store.update((s) => {
        const n = s.aiBot.trainingNotes.find((x) => x.id === id);
        if (n) n.enabled = n.enabled === false;
      });
    });
  });

  root.querySelectorAll('[data-trn-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.trnDel;
      ctx.store.update((s) => {
        s.aiBot.trainingNotes = s.aiBot.trainingNotes.filter((x) => x.id !== id);
      }, 'حذف یک نکته آموزشی هوش مصنوعی');
      showToast('نکته آموزشی حذف شد.', 'ok');
    });
  });

  root.querySelector('#cat-add-btn')?.addEventListener('click', () => openCatalogEditor(ctx, null));

  root.querySelectorAll('[data-cat-stock]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.catStock;
      ctx.store.update((s) => {
        const p = s.aiBot.catalog.find((x) => x.id === id);
        if (p) p.inStock = p.inStock === false;
      });
    });
  });

  root.querySelectorAll('[data-cat-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = (ctx.store.getState().aiBot.catalog || []).find((x) => x.id === btn.dataset.catEdit);
      if (p) openCatalogEditor(ctx, p);
    });
  });

  root.querySelectorAll('[data-cat-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.catDel;
      ctx.store.update((s) => {
        s.aiBot.catalog = s.aiBot.catalog.filter((x) => x.id !== id);
      }, 'حذف محصول از کاتالوگ هوش مصنوعی');
      showToast('محصول از کاتالوگ حذف شد.', 'ok');
    });
  });
}

export {
  renderAiAssistantView,
  setAiInitialTab,
  renderGlassKeyboardHtml,
  getVoiceAudioForMessage,
  setVoiceAudioForMessage,
};
