/**
 * میز پشتیبانی، گفتگوی خودکار هوشمند، چت صوتی و دکمه‌های شیشه‌ای
 *
 * امکانات:
 * - پاسخ‌گویی خودکار هوش مصنوعی به محض ثبت پیام متنی یا صوتی مشتری
 * - نمایش سهمیه روزانه و سهمیه مشتری در گفتگو
 * - نمایش و اجرای زنده دکمه‌های شیشه‌ای ربات
 * - پخش پاسخ صوتی کوتاه خودکار هوش مصنوعی
 * - پاسخ‌های آماده کارشناس و درج خودکار کد رهگیری سفارش مشتری
 */

import { store } from '../core/store.js';
import { esc, cleanText, safeUrl, uid } from '../core/security.js';
import { faNumber, normalizePhone, formatToman } from '../core/jalali.js';
import { buildMessengerUrl, copyToClipboard } from '../services/messaging.js';
import {
  getCustomerQuotaKey,
  getQuotaSnapshot,
  requestAiCustomerReply,
  transcribeCustomerAudio,
  synthesizeReplyVoice,
  createVoiceRecorder,
} from '../services/aiAssistantService.js';
import {
  renderGlassKeyboardHtml,
  getVoiceAudioForMessage,
  setVoiceAudioForMessage,
} from './aiAssistant.js';
import { playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';

const SMART_REPLIES = [
  {
    label: '📏 راهنمای سایزبندی',
    text: 'سلام عزیز 🌹 برای انتخاب دقیق سایز، لطفاً طول کف پا از پاشنه تا بلندترین انگشت را به سانتی‌متر اندازه بگیرید و ارسال کنید تا دقیق‌ترین سایز قالب چرم طبیعی را به شما پیشنهاد بدهیم.',
  },
  {
    label: '🧴 نگهداری چرم طبیعی',
    text: 'برای دوام چندساله چرم طبیعی، هر ۲ تا ۳ هفته یک‌بار با دستمال نرم گردگیری کرده و از واکس بی‌رنگ یا کرم تغذیه‌کننده چرم استفاده کنید و از حرارت مستقیم بخاری دور نگه دارید.',
  },
  {
    label: '📮 پیگیری پستی',
    text: 'سفارش شما تحویل پست پیشتاز شده است و معمولاً ظرف ۲ تا ۴ روز کاری به دست شما می‌رسد. کد رهگیری ۲۴ رقمی در سایت tracking.post.ir قابل مشاهده است.',
  },
  {
    label: '🔄 قوانین تعویض سایز',
    text: 'در امپراطور چرم تا ۷ روز پس از تحویل، در صورت پوشیده‌نشدن در فضای بیرونی، امکان تعویض سایز یا مدل بدون دغدغه فراهم است.',
  },
];

function openSupportChatModal(ctx) {
  let activeThreadId = store.getState().supportChat?.threads?.[0]?.id || '';
  let modalBusy = false;
  let modalBusyLabel = '';
  const recorder = createVoiceRecorder();
  let recTimer = null;
  let recSeconds = 0;

  const triggerAutoAiReply = async (bodyEl, threadId, customerText, fromVoice = false) => {
    const state = store.getState();
    const thread = (state.supportChat?.threads || []).find((t) => t.id === threadId);
    if (!thread) return;

    modalBusy = true;
    modalBusyLabel = 'هوش مصنوعی در حال پاسخ‌گویی خودکار است...';
    renderModal(bodyEl);

    try {
      const res = await requestAiCustomerReply({ thread, customerText, fromVoice });
      if (res.disabled) return;
      const msgId = uid('ai');
      if (res.audioDataUrl) {
        setVoiceAudioForMessage(msgId, res.audioDataUrl);
      }
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === threadId);
        if (t) {
          t.messages.push({
            id: msgId,
            from: 'ai',
            sender: 'مشاور هوشمند امپراطور چرم',
            text: res.reply,
            voiceSummary: res.voiceSummary || '',
            hasVoice: Boolean(res.audioDataUrl),
            suggestedProducts: res.suggestedProducts || [],
            quotaText: res.quotaText || '',
            at: Date.now(),
          });
          t.updatedAt = Date.now();
        }
      });
      if (store.getState().settings.alerts?.sound !== false) {
        playNotificationChime('chat');
      }
      if (res.audioDataUrl && store.getState().aiBot?.modules?.voiceAutoPlay) {
        try {
          new Audio(res.audioDataUrl).play().catch(() => {});
        } catch {
          // ignore autoplay block
        }
      }
    } catch (err) {
      showToast(err.message || 'خطا در پاسخ خودکار هوش مصنوعی.', 'bad');
    } finally {
      modalBusy = false;
      modalBusyLabel = '';
      renderModal(bodyEl);
    }
  };

  const renderModal = (bodyEl) => {
    const state = store.getState();
    const bot = state.aiBot || {};
    const mods = bot.modules || {};
    const autoOn = Boolean(bot.enabled && mods.supportAutoReply !== false);
    const threads = state.supportChat?.threads || [];
    if (!activeThreadId && threads.length) activeThreadId = threads[0].id;
    const current = threads.find((t) => t.id === activeThreadId) || null;
    const customerKey = current ? getCustomerQuotaKey(current) : '';
    const qSnap = getQuotaSnapshot(state, customerKey);
    const isRec = recorder.isRecording();

    const relatedOrders = current
      ? state.orders.filter(
          (o) => !o.archived && normalizePhone(o.phone) && normalizePhone(o.phone) === normalizePhone(current.phone)
        )
      : [];

    const waHref = current?.phone
      ? safeUrl(buildMessengerUrl('whatsapp', current.phone, 'سلام از پشتیبانی امپراطور چرم 🌹'))
      : '#';

    bodyEl.innerHTML = `
      <div class="stack">
        <div class="toolbar justify-between">
          <div class="action-group">
            ${threads
              .map(
                (t) => `
              <button type="button" class="btn btn-sm ${t.id === activeThreadId ? 'btn-primary' : ''}" data-sup-thread="${esc(t.id)}">
                ${t.resolved ? '✓' : '●'} ${esc(t.customerName)}
              </button>`
              )
              .join('')}
          </div>
          <div class="action-group">
            <button type="button" class="btn btn-sm ${autoOn ? 'btn-ok-soft' : ''}" id="sup-toggle-ai">
              ${autoOn ? '🤖 پاسخ خودکار AI: روشن' : '🤖 پاسخ خودکار AI: خاموش'}
            </button>
            <button type="button" class="btn btn-sm btn-gold" id="sup-new-thread">＋ گفتگوی جدید</button>
            ${ctx?.actions?.openAiBot ? '<button type="button" class="btn btn-sm btn-ghost" id="sup-open-aibot">تنظیمات ربات</button>' : ''}
          </div>
        </div>

        ${
          mods.showQuotaToCustomer !== false
            ? `<div class="ai-customer-quota-strip">
                <span>سهمیه پاسخ هوشمند امروز: <strong>${faNumber(qSnap.remainingToday)}</strong> از <strong>${faNumber(qSnap.dailyLimit)}</strong> پیام</span>
                ${current ? `<span>سهمیه این مشتری: <strong>${faNumber(qSnap.customerRemaining)}</strong> از <strong>${faNumber(qSnap.perCustomerLimit)}</strong></span>` : ''}
              </div>`
            : ''
        }

        ${
          current
            ? `
          <div class="card">
            <div class="toolbar justify-between">
              <div>
                <strong>${esc(current.customerName)}</strong>
                <span class="muted small mono">${esc(current.phone || 'بدون شماره')}</span>
              </div>
              <div class="action-group">
                <button type="button" class="btn btn-sm btn-gold" id="sup-ai-reply-now" ${modalBusy ? 'disabled' : ''}>🤖 پاسخ هوشمند الان</button>
                <button type="button" class="btn btn-sm" id="sup-toggle-resolved">
                  ${current.resolved ? 'بازگشایی مجدد' : '✓ بستن گفتگو'}
                </button>
              </div>
            </div>

            ${
              relatedOrders.length
                ? `<div class="toolbar mt-2">
                    <span class="small muted">سفارش‌های مشتری:</span>
                    ${relatedOrders
                      .slice(0, 3)
                      .map(
                        (o) => `
                      <button type="button" class="btn btn-sm btn-ghost" data-sup-insert-order="${esc(o.id)}">
                        #${faNumber(o.code)} · ${esc(o.product)} (${formatToman(o.amount)})
                      </button>`
                      )
                      .join('')}
                  </div>`
                : '<p class="muted small mt-1">سفارشی با این شماره هنوز ثبت نشده است.</p>'
            }
          </div>

          <div class="chat-feed" id="sup-feed">
            ${
              (current.messages || []).length
                ? current.messages
                    .map((m) => {
                      const isOutgoing = m.from === 'agent' || m.from === 'ai';
                      const audioUrl = getVoiceAudioForMessage(m.id);
                      return `
                  <div class="chat-bubble ${isOutgoing ? 'self' : ''}">
                    <div class="chat-meta">
                      <strong>${isOutgoing ? esc(m.sender || state.settings.operatorName) : esc(current.customerName)}</strong>
                      <span class="muted small">${m.fromVoice ? 'ویس · ' : ''}${new Date(m.at).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                    <div>${esc(m.text).replace(/\n/g, '<br />')}</div>
                    ${
                      isOutgoing && audioUrl
                        ? `<div class="mt-2"><audio class="ai-audio-player" controls src="${esc(audioUrl)}"></audio></div>`
                        : isOutgoing && m.from === 'ai' && mods.voiceReplyEnabled !== false
                          ? `<button type="button" class="btn btn-sm btn-ghost mt-1" data-sup-speak="${esc(m.id)}">🔊 پخش ویس کوتاه</button>`
                          : ''
                    }
                    ${m.quotaText ? `<div class="small mt-1 muted">${esc(m.quotaText)}</div>` : ''}
                  </div>`;
                    })
                    .join('')
                : '<p class="muted small">هنوز پیامی در این گفتگو ثبت نشده است.</p>'
            }
            ${modalBusy ? `<div class="chat-bubble self"><strong>مشاور هوشمند</strong><div>${esc(modalBusyLabel)}</div></div>` : ''}
          </div>

          ${
            mods.glassButtonsEnabled !== false
              ? renderGlassKeyboardHtml(bot.glassButtons, 'data-sup-gbtn')
              : ''
          }

          <div class="toolbar">
            ${SMART_REPLIES.map(
              (r, idx) => `<button type="button" class="btn btn-sm" data-sup-quick="${idx}">${esc(r.label)}</button>`
            ).join('')}
          </div>

          <form id="sup-send-form" class="stack">
            <textarea id="sup-input" rows="2" class="textarea" placeholder="پیام مشتری یا پاسخ کارشناس را بنویسید..."></textarea>
            <div class="toolbar justify-between">
              <div class="action-group">
                ${
                  mods.customerVoiceInput !== false
                    ? `<button type="button" class="btn btn-sm ${isRec ? 'btn-danger ai-rec-active' : 'btn-gold'}" id="sup-voice-btn" ${modalBusy ? 'disabled' : ''}>
                        ${isRec ? `⏹ ارسال ویس (${faNumber(recSeconds)} ثانیه)` : '🎙️ ویس مشتری'}
                      </button>`
                    : ''
                }
                <button type="button" class="btn btn-sm" id="sup-log-customer" ${modalBusy ? 'disabled' : ''}>📩 ثبت پیام مشتری${autoOn ? ' (+ پاسخ خودکار AI)' : ''}</button>
                ${
                  current.phone
                    ? `<a class="btn btn-sm" id="sup-send-wa" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">واتساپ مشتری</a>`
                    : ''
                }
              </div>
              <button type="submit" class="btn btn-primary btn-sm" ${modalBusy ? 'disabled' : ''}>ارسال پاسخ کارشناس</button>
            </div>
          </form>`
            : '<div class="empty-state">هنوز گفتگوی پشتیبانی ثبت نشده است. روی «گفتگوی جدید» کلیک کنید.</div>'
        }
      </div>
    `;

    const feed = bodyEl.querySelector('#sup-feed');
    if (feed) feed.scrollTop = feed.scrollHeight;

    bodyEl.querySelectorAll('[data-sup-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeThreadId = btn.dataset.supThread;
        renderModal(bodyEl);
      });
    });

    bodyEl.querySelector('#sup-open-aibot')?.addEventListener('click', () => {
      const closeBtn = document.getElementById('dialog-close-btn');
      closeBtn?.click();
      ctx?.actions?.openAiBot?.('controls');
    });

    bodyEl.querySelector('#sup-toggle-ai')?.addEventListener('click', () => {
      store.update((s) => {
        if (!s.aiBot.enabled) {
          s.aiBot.enabled = true;
          s.aiBot.modules.supportAutoReply = true;
        } else {
          s.aiBot.modules.supportAutoReply = s.aiBot.modules.supportAutoReply === false;
        }
      }, 'تغییر وضعیت پاسخ خودکار AI در میز پشتیبانی');
      renderModal(bodyEl);
    });

    bodyEl.querySelector('#sup-ai-reply-now')?.addEventListener('click', async () => {
      if (!current || modalBusy) return;
      const lastCust = [...(current.messages || [])].reverse().find((m) => m.from === 'customer');
      const prompt = lastCust?.text || cleanText(bodyEl.querySelector('#sup-input')?.value, 600) || 'سلام، راهنمایی خرید کیف و کفش می‌خواستم';
      await triggerAutoAiReply(bodyEl, current.id, prompt, false);
    });

    bodyEl.querySelectorAll('[data-sup-gbtn]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!current || modalBusy) return;
        const gbtn = (store.getState().aiBot?.glassButtons || []).find((b) => b.id === btn.dataset.supGbtn);
        if (!gbtn || gbtn.actionType === 'url') return;
        if (gbtn.actionType === 'static_reply') {
          store.update((s) => {
            const t = s.supportChat.threads.find((x) => x.id === current.id);
            if (t) {
              t.messages.push({ id: uid('sm'), from: 'customer', text: gbtn.label, at: Date.now() });
              t.messages.push({ id: uid('ai'), from: 'ai', sender: 'دستیار هوشمند امپراطور چرم', text: gbtn.payload, at: Date.now() + 1 });
              t.updatedAt = Date.now();
            }
          });
          renderModal(bodyEl);
          return;
        }
        const prompt = cleanText(gbtn.payload || gbtn.label, 600);
        store.update((s) => {
          const t = s.supportChat.threads.find((x) => x.id === current.id);
          if (t) {
            t.messages.push({ id: uid('sm'), from: 'customer', text: prompt, at: Date.now() });
            t.updatedAt = Date.now();
          }
        });
        await triggerAutoAiReply(bodyEl, current.id, prompt, false);
      });
    });

    bodyEl.querySelectorAll('[data-sup-speak]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const msgId = btn.dataset.supSpeak;
        const msg = (current?.messages || []).find((m) => m.id === msgId);
        if (!msg) return;
        btn.disabled = true;
        btn.textContent = '⏳ ساخت ویس...';
        try {
          const botCfg = store.getState().aiBot;
          const tts = await synthesizeReplyVoice(msg.voiceSummary || cleanText(msg.text, 240), botCfg?.voice?.voiceName || 'Kore', botCfg?.tone || 'friendly');
          if (!tts.ok) throw new Error(tts.error);
          setVoiceAudioForMessage(msgId, tts.audioDataUrl);
          try {
            new Audio(tts.audioDataUrl).play().catch(() => {});
          } catch {
            // ignore
          }
          renderModal(bodyEl);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = '🔊 پخش ویس کوتاه';
          showToast(err.message || 'تولید صدا ناموفق بود.', 'bad');
        }
      });
    });

    bodyEl.querySelector('#sup-voice-btn')?.addEventListener('click', async () => {
      if (!current || modalBusy) return;
      if (recorder.isRecording()) {
        clearInterval(recTimer);
        recTimer = null;
        try {
          const { blob } = await recorder.stop();
          modalBusy = true;
          modalBusyLabel = 'در حال تبدیل پیام صوتی مشتری به متن...';
          renderModal(bodyEl);
          const transcript = await transcribeCustomerAudio(blob);
          store.update((s) => {
            const t = s.supportChat.threads.find((x) => x.id === current.id);
            if (t) {
              t.messages.push({ id: uid('sm'), from: 'customer', text: transcript, fromVoice: true, at: Date.now() });
              t.resolved = false;
              t.updatedAt = Date.now();
            }
          });
          if (autoOn) {
            await triggerAutoAiReply(bodyEl, current.id, transcript, true);
          } else {
            modalBusy = false;
            modalBusyLabel = '';
            renderModal(bodyEl);
          }
        } catch (err) {
          modalBusy = false;
          modalBusyLabel = '';
          showToast(err.message || 'پردازش ویس ناموفق بود.', 'bad');
          renderModal(bodyEl);
        }
        return;
      }

      try {
        await recorder.start();
        recSeconds = 0;
        recTimer = setInterval(() => {
          recSeconds += 1;
          const b = bodyEl.querySelector('#sup-voice-btn');
          if (b) b.textContent = `⏹ ارسال ویس (${faNumber(recSeconds)} ثانیه)`;
        }, 1000);
        renderModal(bodyEl);
      } catch (err) {
        showToast(err.message || 'دسترسی میکروفون برقرار نشد.', 'bad');
      }
    });

    bodyEl.querySelector('#sup-new-thread')?.addEventListener('click', () => {
      bodyEl.innerHTML = `
        <form id="sup-create-form" class="stack">
          <div class="form-grid">
            <label class="field">
              <span>نام مشتری *</span>
              <input type="text" name="customerName" required />
            </label>
            <label class="field">
              <span>موبایل مشتری</span>
              <input type="tel" name="phone" class="mono" placeholder="0912..." />
            </label>
            <label class="field full">
              <span>پیام یا سوال اولیه مشتری</span>
              <textarea name="firstMsg" rows="3" placeholder="مثلاً: سلام، درباره سایز ۴۲ مدل دربی سوال دارم..."></textarea>
            </label>
          </div>
          <div class="toolbar justify-end">
            <button type="button" class="btn" id="sup-cancel-new">بازگشت</button>
            <button type="submit" class="btn btn-primary">شروع گفتگو</button>
          </div>
        </form>
      `;

      bodyEl.querySelector('#sup-cancel-new')?.addEventListener('click', () => renderModal(bodyEl));
      bodyEl.querySelector('#sup-create-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const name = cleanText(fd.get('customerName'), 80);
        if (!name) return;
        const firstMsg = cleanText(fd.get('firstMsg'), 600);
        const id = uid('sup');
        store.update((s) => {
          s.supportChat.threads.unshift({
            id,
            customerName: name,
            phone: normalizePhone(fd.get('phone')),
            resolved: false,
            updatedAt: Date.now(),
            messages: firstMsg
              ? [{ id: uid('sm'), from: 'customer', text: firstMsg, at: Date.now() }]
              : [],
          });
        }, `ایجاد گفتگوی پشتیبانی برای ${name}`);
        activeThreadId = id;
        const curBot = store.getState().aiBot;
        if (firstMsg && curBot?.enabled && curBot?.modules?.supportAutoReply !== false) {
          await triggerAutoAiReply(bodyEl, id, firstMsg, false);
        } else {
          renderModal(bodyEl);
        }
      });
    });

    bodyEl.querySelector('#sup-toggle-resolved')?.addEventListener('click', () => {
      if (!current) return;
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) t.resolved = !t.resolved;
      });
      renderModal(bodyEl);
    });

    bodyEl.querySelectorAll('[data-sup-quick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reply = SMART_REPLIES[Number(btn.dataset.supQuick)];
        const input = bodyEl.querySelector('#sup-input');
        if (reply && input) {
          input.value = reply.text;
          input.focus();
        }
      });
    });

    bodyEl.querySelectorAll('[data-sup-insert-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const o = relatedOrders.find((x) => x.id === btn.dataset.supInsertOrder);
        const input = bodyEl.querySelector('#sup-input');
        if (!o || !input) return;
        const info = o.barcode
          ? `سفارش #${faNumber(o.code)} (${o.product}) با کد رهگیری ${o.barcode} ارسال شده است.`
          : `سفارش #${faNumber(o.code)} (${o.product}) ثبت شده و در مرحله آماده‌سازی است.`;
        input.value = input.value ? `${input.value}\n${info}` : info;
        input.focus();
      });
    });

    bodyEl.querySelector('#sup-log-customer')?.addEventListener('click', async () => {
      const input = bodyEl.querySelector('#sup-input');
      const text = cleanText(input?.value, 800);
      if (!text || !current) {
        showToast('ابتدا متن پیام مشتری را در کادر بنویسید.', 'warn');
        return;
      }
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) {
          t.messages.push({ id: uid('sm'), from: 'customer', text, at: Date.now() });
          t.resolved = false;
          t.updatedAt = Date.now();
        }
      });
      if (autoOn) {
        await triggerAutoAiReply(bodyEl, current.id, text, false);
      } else {
        renderModal(bodyEl);
      }
    });

    bodyEl.querySelector('#sup-send-wa')?.addEventListener('click', async () => {
      const text = cleanText(bodyEl.querySelector('#sup-input')?.value, 800);
      if (text) await copyToClipboard(text);
    });

    bodyEl.querySelector('#sup-send-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = bodyEl.querySelector('#sup-input');
      const text = cleanText(input?.value, 800);
      if (!text || !current) return;
      store.update((s) => {
        const t = s.supportChat.threads.find((x) => x.id === current.id);
        if (t) {
          t.messages.push({
            id: uid('sm'),
            from: 'agent',
            sender: s.settings.operatorName || 'کارشناس',
            text,
            at: Date.now(),
          });
          t.updatedAt = Date.now();
        }
      });
      if (store.getState().settings.alerts?.sound !== false) {
        playNotificationChime('chat');
      }
      renderModal(bodyEl);
    });
  };

  openDialog({
    title: '🎧 میز پشتیبانی، پاسخ خودکار هوش مصنوعی و چت صوتی',
    html: '',
    onMount: (bodyEl) => renderModal(bodyEl),
  });
}

export {
  openSupportChatModal,
};
