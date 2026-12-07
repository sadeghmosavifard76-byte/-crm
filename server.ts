import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const TEXT_MODEL = 'gemini-4-hydrogen';
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';

const ALLOWED_VOICES = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
]);

// Shared module-scope Gemini clients (never instantiated inside request handlers)
const sharedAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// Dedicated v1beta client required for Gemini 3.8 TTS (speechMetadata / speechConfig)
const ttsAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

interface CatalogItem {
  id: string;
  name: string;
  category: string;
  leatherType?: string;
  colors?: string[];
  sizes?: string[];
  price: number;
  occasion?: string;
  description?: string;
  inStock?: boolean;
}

interface OrderBrief {
  code?: number | string;
  product?: string;
  color?: string;
  size?: string;
  status?: string;
  statusLabel?: string;
  barcode?: string;
  date?: string;
  amount?: number;
}

interface GlassButtonBrief {
  id: string;
  label: string;
  actionType?: string;
}

interface TrainingNoteBrief {
  id?: string;
  title?: string;
  category?: string;
  content?: string;
  enabled?: boolean;
}

interface HistoryItem {
  from?: string;
  text?: string;
}

interface AiConfigPayload {
  storeName?: string;
  tone?: string;
  customGreeting?: string;
  bagShoeAdvisor?: boolean;
  smartRecommendations?: boolean;
  sizeGuide?: boolean;
  careGuide?: boolean;
  orderTracking?: boolean;
  showQuotaToCustomer?: boolean;
  voiceReplyEnabled?: boolean;
  quotaUsed?: number;
  quotaLimit?: number;
  quotaRemaining?: number;
  customerQuotaRemaining?: number;
  customerQuotaLimit?: number;
}

interface AiReplyBody {
  message?: string;
  history?: HistoryItem[];
  customer?: {
    name?: string;
    phone?: string;
    city?: string;
    shoeSize?: string;
    favoriteColor?: string;
    favoriteStyle?: string;
    orders?: OrderBrief[];
  };
  catalog?: CatalogItem[];
  glassButtons?: GlassButtonBrief[];
  trainingNotes?: TrainingNoteBrief[];
  config?: AiConfigPayload;
}

function getAiClient(): GoogleGenAI | null {
  if (sharedAi) return sharedAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getTtsClient(): GoogleGenAI | null {
  if (ttsAi) return ttsAi;
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeShortText(val: unknown, maxLen = 600): string {
  return String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function normalizeAudioMime(rawMime: unknown): string {
  const base = String(rawMime || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (ALLOWED_AUDIO_MIMES.has(base)) return base;
  return 'audio/webm';
}

function formatGeminiError(err: unknown): { status: number; message: string; detail: string } {
  const e = err as { status?: number; message?: string };
  const status = Number(e?.status) || 500;
  let message = 'خطا در ارتباط با سرویس هوش مصنوعی. لطفاً لحظه‌ای دیگر دوباره تلاش کنید.';
  if (status === 400 || status === 403) {
    message = 'دسترسی کلید API هوش مصنوعی معتبر نیست؛ لطفاً تنظیمات کلید را در Settings > Secrets بررسی کنید.';
  } else if (status === 429) {
    message = 'سقف درخواست لحظه‌ای سرویس هوش مصنوعی تکمیل شده است؛ لطفاً چند لحظه بعد دوباره امتحان کنید.';
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message,
    detail: sanitizeShortText(e?.message || '', 220),
  };
}

function buildSystemInstruction(body: AiReplyBody): string {
  const cfg = body.config || {};
  const storeName = sanitizeShortText(cfg.storeName || 'امپراطور چرم', 80);

  const toneMap: Record<string, string> = {
    friendly: 'صمیمی، محترمانه، گرم و حرفه‌ای (با لحن مشاور خرید لوکس ایرانی)',
    luxury: 'رسمی، اشرافی، بسیار مؤدبانه و تخصصی در حوزه چرم طبیعی',
    sales: 'پرانرژی، کوتاه، کاربردی و متمرکز بر راهنمایی سریع و تکمیل خرید',
  };
  const toneDesc = toneMap[cfg.tone || 'friendly'] || toneMap.friendly;

  const activeCatalog = Array.isArray(body.catalog)
    ? body.catalog.filter((p) => p && p.inStock !== false).slice(0, 24)
    : [];

  const activeButtons = Array.isArray(body.glassButtons) ? body.glassButtons.slice(0, 12) : [];

  const activeTraining = Array.isArray(body.trainingNotes)
    ? body.trainingNotes.filter((n) => n && n.enabled !== false && n.content).slice(0, 20)
    : [];

  const customer = body.customer || {};
  const customerOrders = Array.isArray(customer.orders) ? customer.orders.slice(0, 6) : [];

  const enabledRules: string[] = [];
  if (cfg.bagShoeAdvisor !== false) {
    enabledRules.push(
      '- مشاوره تخصصی خرید کیف و کفش چرمی: تفاوت چرم گاوی، فلوتر، هورس و بزی را ساده توضیح بده، برای استایل رسمی/اداری/روزمره/کادویی پیشنهاد بده و ایده‌های ست کردن رنگ کیف، کفش و کمربند را ارائه کن.'
    );
  } else {
    enabledRules.push(
      '- بخش مشاوره خرید کیف و کفش غیرفعال است: اگر مشتری مشاوره تخصصی مدل/ست خواست، محترمانه بگو این بخش توسط مدیریت غیرفعال شده و پیامش به کارشناس فروش ارجاع می‌شود.'
    );
  }

  if (cfg.smartRecommendations !== false && activeCatalog.length > 0) {
    enabledRules.push(
      '- پیشنهاد هوشمند محصول فعال است: بر اساس نیاز، سایز، رنگ، بودجه یا موقعیت مصرف مشتری، ۱ تا ۳ محصول دقیقاً از فهرست کاتالوگ زیر پیشنهاد بده و شناسه (id) آن‌ها را در suggestedProductIds قرار بده. هرگز محصولی خارج از کاتالوگ اختراع نکن.'
    );
  } else {
    enabledRules.push(
      '- پیشنهاد خودکار محصول غیرفعال است: آرایه suggestedProductIds را خالی [] برگردان.'
    );
  }

  if (cfg.sizeGuide !== false) {
    enabledRules.push(
      '- راهنمای سایزبندی کفش فعال است: اگر مشتری درباره سایز پرسید، روش اندازه‌گیری طول کف پا به سانتی‌متر را بگو (۲۳.۵→۳۷، ۲۴→۳۸، ۲۴.۷→۳۹، ۲۵.۳→۴۰، ۲۶→۴۱، ۲۶.۷→۴۲، ۲۷.۳→۴۳، ۲۸→۴۴، ۲۸.۷→۴۵) و یادآوری کن که تا ۷ روز امکان تعویض سایز دارد.'
    );
  }

  if (cfg.careGuide !== false) {
    enabledRules.push(
      '- مشاوره نگهداری چرم فعال است: درباره واکس بی‌رنگ، کرم تغذیه چرم، دوری از حرارت مستقیم و رطوبت، و استفاده از قالب کفش راهنمایی عملی بده.'
    );
  }

  if (cfg.orderTracking !== false) {
    enabledRules.push(
      '- استعلام وضعیت سفارش فعال است: اگر مشتری وضعیت سفارش یا کد رهگیری خواست، از فهرست سفارش‌های ثبت‌شده همین مشتری پاسخ دقیق (شماره سفارش، وضعیت، کد رهگیری ۲۴ رقمی) بده و اگر سفارشی ثبت نشده شماره موبایل یا کد سفارش را بپرس.'
    );
  } else {
    enabledRules.push(
      '- استعلام خودکار وضعیت سفارش غیرفعال است: در صورت سوال درباره پیگیری بسته، محترمانه اعلام کن کارشناس پیگیری بررسی می‌کند.'
    );
  }

  const trainingBlock =
    activeTraining.length > 0
      ? `\nآموزش‌ها و قوانین اختصاصی ثبت‌شده توسط مدیر فروشگاه (اولویت اول و الزامی در پاسخ‌گویی):\n${activeTraining
          .map(
            (n, i) =>
              `${i + 1}. [${sanitizeShortText(n.category || 'عمومی', 40)}] ${sanitizeShortText(n.title || 'نکته مدیریتی', 80)}: ${sanitizeShortText(n.content, 400)}`
          )
          .join('\n')}`
      : '';

  const catalogBlock =
    cfg.smartRecommendations !== false && activeCatalog.length > 0
      ? `\nکاتالوگ محصولات موجود فروشگاه:\n${activeCatalog
          .map(
            (p) =>
              `- id="${p.id}" | نام: ${p.name} | دسته: ${p.category} | چرم: ${p.leatherType || 'طبیعی'} | قیمت: ${Number(p.price || 0).toLocaleString('fa-IR')} تومان | رنگ‌ها: ${(p.colors || []).join('، ')} | سایزها: ${(p.sizes || []).join('، ')} | مناسب: ${p.occasion || 'عمومی'}${p.description ? ` | توضیح: ${p.description}` : ''}`
          )
          .join('\n')}`
      : '';

  const customerBlock = `\nاطلاعات مشتری فعلی:\n- نام: ${sanitizeShortText(customer.name || 'مشتری گرامی', 80)}\n- شهر: ${sanitizeShortText(customer.city || 'نامشخص', 60)}\n- سایز کفش ثبت‌شده: ${sanitizeShortText(customer.shoeSize || 'نامشخص', 20)}\n- رنگ محبوب: ${sanitizeShortText(customer.favoriteColor || 'نامشخص', 40)}\n- سبک محبوب: ${sanitizeShortText(customer.favoriteStyle || 'نامشخص', 60)}${
    cfg.orderTracking !== false && customerOrders.length > 0
      ? `\nسفارش‌های اخیر این مشتری:\n${customerOrders
          .map(
            (o) =>
              `  * سفارش #${o.code} | ${o.product} (${o.color || '-'} / ${o.size || '-'}) | وضعیت: ${o.statusLabel || o.status} | تاریخ: ${o.date || '-'}${o.barcode ? ` | کد رهگیری: ${o.barcode}` : ' | بدون کد رهگیری'}`
          )
          .join('\n')}`
      : ''
  }`;

  const buttonsBlock =
    activeButtons.length > 0
      ? `\nدکمه‌های شیشه‌ای فعال ربات (در صورت نیاز حداکثر ۳ شناسه مرتبط در suggestedButtonIds برگردان):\n${activeButtons
          .map((b) => `- id="${b.id}" | عنوان: ${b.label}`)
          .join('\n')}`
      : '';

  return [
    `تو دستیار هوشمند و مشاور فروش رسمی فروشگاه چرم طبیعی «${storeName}» هستی.`,
    `لحن پاسخ‌گویی: ${toneDesc}.`,
    'همیشه به زبان فارسی روان، شفاف، منظم و کوتاه (حداکثر ۴ تا ۶ خط یا بولت‌دار خوانا) پاسخ بده.',
    'در فیلد voiceSummary یک نسخه خیلی کوتاه و طبیعی و محاوره‌ای-محترمانه از همین پاسخ (حداکثر ۲ جمله و زیر ۲۰۰ کاراکتر، بدون ایموجی و بدون علامت‌های اضافه) بنویس تا برای خواندن صوتی آماده باشد.',
    'سهمیه پیام را خودت در متن ننویس؛ سامانه به‌صورت خودکار و دقیق در زیر پیام نمایش می‌دهد (مگر مشتری مستقیم درباره سهمیه بپرسد که در آن صورت دقیقاً از اعداد زیر استفاده کن).',
    cfg.quotaLimit
      ? `وضعیت سهمیه روزانه امروز: کل سهمیه روزانه ربات ${cfg.quotaLimit} پیام، باقی‌مانده پس از این پاسخ ${Math.max(0, Number(cfg.quotaRemaining ?? 0))} پیام (باقی‌مانده سهمیه این مشتری: ${Math.max(0, Number(cfg.customerQuotaRemaining ?? 0))} از ${Number(cfg.customerQuotaLimit ?? 15)} پیام).`
      : '',
    'قوانین بخش‌های فعال و غیرفعال تنظیم‌شده توسط مدیریت:',
    ...enabledRules,
    trainingBlock,
    catalogBlock,
    customerBlock,
    buttonsBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

async function callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    const status = Number((err as { status?: number })?.status || 0);
    if (status === 500 || status === 503 || status === 0) {
      await new Promise((resolve) => setTimeout(resolve, 650));
      return await fn();
    }
    throw err;
  }
}

async function generateAiReply(
  ai: GoogleGenAI,
  systemInstruction: string,
  contents: string
): Promise<string> {
  return callWithRetry(async () => {
    const response = await ai.models.generateContent({
      model: TEXT_MODEL,
      contents,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: {
              type: Type.STRING,
              description: 'پاسخ فارسی کامل، حرفه‌ای و کاربردی به مشتری',
            },
            voiceSummary: {
              type: Type.STRING,
              description: 'خلاصه بسیار کوتاه ۱ تا ۲ جمله‌ای، طبیعی و بدون ایموجی برای پاسخ صوتی خودکار',
            },
            suggestedProductIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'شناسه‌های ۱ تا ۳ محصول پیشنهادی فقط از کاتالوگ ارسال‌شده',
            },
            suggestedButtonIds: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'شناسه‌های حداکثر ۳ دکمه شیشه‌ای مرتبط برای ادامه گفتگو',
            },
            intent: {
              type: Type.STRING,
              description: 'موضوع اصلی درخواست مشتری مثل خرید کیف، انتخاب سایز کفش، ست کردن، پیگیری سفارش یا نگهداری چرم',
            },
            followUpNote: {
              type: Type.STRING,
              description: 'یک نکته کوتاه برای ثبت در پرونده CRM مشتری (اختیاری)',
            },
          },
          required: ['reply', 'voiceSummary', 'suggestedProductIds', 'suggestedButtonIds', 'intent'],
        },
      },
    });
    return (response.text ?? '').trim();
  });
}

async function transcribeBase64Audio(
  ai: GoogleGenAI,
  audioBase64: string,
  mimeType: string,
  promptHint: string
): Promise<string> {
  return callWithRetry(async () => {
    const response = await ai.models.generateContent({
      model: TRANSCRIBE_MODEL,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBase64,
            },
          },
          {
            text: promptHint,
          },
        ],
      },
    });
    return (response.text ?? '').trim();
  });
}

async function synthesizeSpeechWav(
  ttsClient: GoogleGenAI,
  text: string,
  voiceName: string,
  style: string
): Promise<string> {
  return callWithRetry(async () => {
    const response = await ttsClient.models.generateContent({
      model: TTS_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text,
              speechMetadata: {
                style,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    });
    return response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data || '';
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/ai/status', (_req, res) => {
    const available = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
    res.json({
      ok: true,
      available,
      model: TEXT_MODEL,
      transcribeModel: TRANSCRIBE_MODEL,
      ttsModel: TTS_MODEL,
    });
  });

  // 1. Automatic AI Customer Reply (Text + optional short Voice Summary)
  app.post('/api/ai/reply', async (req, res) => {
    const body = (req.body || {}) as AiReplyBody;
    const message = sanitizeShortText(body.message, 1200);
    if (!message) {
      res.status(400).json({ ok: false, error: 'متن پیام مشتری نمی‌تواند خالی باشد.' });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'API_KEY_MISSING',
        error: 'کلید هوش مصنوعی در تنظیمات سرور (Settings > Secrets) تنظیم نشده است.',
      });
      return;
    }

    const historyLines = Array.isArray(body.history)
      ? body.history
          .slice(-8)
          .map((h) => {
            const role = h?.from === 'customer' ? 'مشتری' : 'مشاور امپراطور چرم';
            return `${role}: ${sanitizeShortText(h?.text, 400)}`;
          })
          .join('\n')
      : '';

    const contents = historyLines
      ? `تاریخچه کوتاه گفتگو:\n${historyLines}\n\nپیام جدید مشتری:\n${message}`
      : `پیام جدید مشتری:\n${message}`;

    const systemInstruction = buildSystemInstruction(body);

    try {
      const rawJson = await generateAiReply(ai, systemInstruction, contents);
      const parsed = JSON.parse(rawJson || '{}') as {
        reply?: string;
        voiceSummary?: string;
        suggestedProductIds?: string[];
        suggestedButtonIds?: string[];
        intent?: string;
        followUpNote?: string;
      };

      const validCatalogIds = new Set(
        (Array.isArray(body.catalog) ? body.catalog : [])
          .filter((p) => p && p.inStock !== false)
          .map((p) => String(p.id))
      );
      const validButtonIds = new Set(
        (Array.isArray(body.glassButtons) ? body.glassButtons : []).map((b) => String(b.id))
      );

      const suggestedProductIds =
        body.config?.smartRecommendations === false
          ? []
          : (Array.isArray(parsed.suggestedProductIds) ? parsed.suggestedProductIds : [])
              .map(String)
              .filter((id) => validCatalogIds.has(id))
              .slice(0, 3);

      const suggestedButtonIds = (Array.isArray(parsed.suggestedButtonIds) ? parsed.suggestedButtonIds : [])
        .map(String)
        .filter((id) => validButtonIds.has(id))
        .slice(0, 3);

      const replyText = sanitizeShortText(
        parsed.reply || 'سلام عزیز، چطور می‌توانم در انتخاب کیف یا کفش چرمی راهنمایی‌تان کنم؟',
        1600
      );
      const voiceSummary = sanitizeShortText(parsed.voiceSummary || replyText, 240);

      res.json({
        ok: true,
        model: TEXT_MODEL,
        reply: replyText,
        voiceSummary,
        suggestedProductIds,
        suggestedButtonIds,
        intent: sanitizeShortText(parsed.intent || 'مشاوره عمومی', 80),
        followUpNote: sanitizeShortText(parsed.followUpNote || '', 240),
      });
    } catch (err: unknown) {
      const fe = formatGeminiError(err);
      res.status(fe.status).json({ ok: false, error: fe.message, detail: fe.detail });
    }
  });

  // 2. Customer Voice Transcription (Audio -> Persian Text)
  app.post('/api/ai/transcribe', async (req, res) => {
    const audioBase64 = String(req.body?.audioBase64 || '').trim();
    const mimeType = normalizeAudioMime(req.body?.mimeType);
    if (!audioBase64 || audioBase64.length > 14_000_000) {
      res.status(400).json({ ok: false, error: 'فایل صوتی معتبر ارسال نشده است یا حجم آن بیش از حد مجاز است.' });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'API_KEY_MISSING',
        error: 'کلید هوش مصنوعی در تنظیمات سرور (Settings > Secrets) تنظیم نشده است.',
      });
      return;
    }

    try {
      const transcript = await transcribeBase64Audio(
        ai,
        audioBase64,
        mimeType,
        'این فایل صوتی به زبان فارسی درباره خرید کیف و کفش چرمی یا پیگیری سفارش است. دقیقاً و فقط متن گفتار فارسی را بدون توضیح اضافه بنویس.'
      );
      if (!transcript) {
        res.status(422).json({ ok: false, error: 'صدای واضحی در پیام صوتی تشخیص داده نشد؛ لطفاً دوباره ضبط کنید.' });
        return;
      }
      res.json({
        ok: true,
        text: sanitizeShortText(transcript, 1500),
        model: TRANSCRIBE_MODEL,
      });
    } catch (err: unknown) {
      const fe = formatGeminiError(err);
      res.status(fe.status).json({ ok: false, error: fe.message, detail: fe.detail });
    }
  });

  // 3. Admin Voice Training (Manager Voice -> Structured Rule/Knowledge Note)
  app.post('/api/ai/train-voice', async (req, res) => {
    const audioBase64 = String(req.body?.audioBase64 || '').trim();
    const mimeType = normalizeAudioMime(req.body?.mimeType);
    if (!audioBase64 || audioBase64.length > 14_000_000) {
      res.status(400).json({ ok: false, error: 'صدای آموزشی معتبر دریافت نشد.' });
      return;
    }

    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        ok: false,
        code: 'API_KEY_MISSING',
        error: 'کلید هوش مصنوعی در تنظیمات سرور (Settings > Secrets) تنظیم نشده است.',
      });
      return;
    }

    try {
      const transcript = await transcribeBase64Audio(
        ai,
        audioBase64,
        mimeType,
        'این پیام صوتی دستورالعمل آموزشی مدیر فروشگاه کیف و کفش چرم «امپراطور چرم» برای آموزش دستیار هوشمند است. دقیقاً متن کامل فارسی گفتار را بنویس.'
      );
      if (!transcript) {
        res.status(422).json({ ok: false, error: 'گفتاری در ویس آموزشی تشخیص داده نشد.' });
        return;
      }

      const structuredRaw = await callWithRetry(async () => {
        const response = await ai.models.generateContent({
          model: TEXT_MODEL,
          contents: `متن گفتار آموزشی مدیر فروشگاه:\n${transcript}`,
          config: {
            systemInstruction:
              'متن آموزشی مدیر فروشگاه «امپراطور چرم» را به یک قانون دقیق، شفاف و قابل اجرا برای دستیار فروش هوش مصنوعی تبدیل کن تا هنگام پاسخ‌گویی به مشتریان رعایت کند.',
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING, description: 'عنوان کوتاه فارسی برای این نکته آموزشی (۳ تا ۶ کلمه)' },
                category: {
                  type: Type.STRING,
                  description: 'یکی از دسته‌ها: فروش و تخفیف، راهنمای کیف و کفش، ارسال و پست، لحن و پاسخ‌گویی، قوانین تعویض',
                },
                instruction: {
                  type: Type.STRING,
                  description: 'متن تمیز، شفاف و دقیق قانون یا دانش آموزشی برای اجرا توسط ربات',
                },
              },
              required: ['title', 'category', 'instruction'],
            },
          },
        });
        return (response.text ?? '').trim();
      });

      const structured = JSON.parse(structuredRaw || '{}') as {
        title?: string;
        category?: string;
        instruction?: string;
      };

      res.json({
        ok: true,
        transcript: sanitizeShortText(transcript, 1500),
        title: sanitizeShortText(structured.title || 'آموزش صوتی مدیر', 80),
        category: sanitizeShortText(structured.category || 'فروش و تخفیف', 40),
        instruction: sanitizeShortText(structured.instruction || transcript, 800),
      });
    } catch (err: unknown) {
      const fe = formatGeminiError(err);
      res.status(fe.status).json({ ok: false, error: fe.message, detail: fe.detail });
    }
  });

  // 4. Short Automatic Voice Reply (Text -> Complete WAV audio via Gemini 3.8 TTS v1beta)
  app.post('/api/ai/tts', async (req, res) => {
    const rawText = sanitizeShortText(req.body?.text, 380);
    if (!rawText) {
      res.status(400).json({ ok: false, error: 'متن برای تولید صدای پاسخ خالی است.' });
      return;
    }

    const ttsClient = getTtsClient();
    if (!ttsClient) {
      res.status(503).json({
        ok: false,
        code: 'API_KEY_MISSING',
        error: 'کلید هوش مصنوعی در تنظیمات سرور تنظیم نشده است.',
      });
      return;
    }

    const reqVoice = String(req.body?.voiceName || 'Kore');
    const voiceName = ALLOWED_VOICES.has(reqVoice) ? reqVoice : 'Kore';
    const tone = String(req.body?.tone || 'friendly');
    const styleMap: Record<string, string> = {
      friendly: 'Warm, polite, natural Persian luxury boutique advisor speaking clearly and concisely',
      luxury: 'Calm, refined, authoritative Persian concierge for a luxury leather house',
      sales: 'Upbeat, clear, helpful Persian retail advisor speaking concisely',
    };
    const style = styleMap[tone] || styleMap.friendly;

    try {
      const audioBase64 = await synthesizeSpeechWav(ttsClient, rawText, voiceName, style);
      if (!audioBase64) {
        res.status(502).json({ ok: false, error: 'خروجی صوتی از سرویس TTS دریافت نشد.' });
        return;
      }
      res.json({
        ok: true,
        audioBase64,
        mimeType: 'audio/wav',
        voiceName,
        model: TTS_MODEL,
      });
    } catch (err: unknown) {
      const fe = formatGeminiError(err);
      res.status(fe.status).json({ ok: false, error: fe.message, detail: fe.detail });
    }
  });

  // Serve standalone single-file HTML cleanly in both dev & prod
  app.get('/emperor-leather-web.html', (_req, res, next) => {
    const candidates = [
      path.resolve(__dirname, 'emperor-leather-web.html'),
      path.resolve(__dirname, 'public/emperor-leather-web.html'),
    ];
    for (const filePath of candidates) {
      if (fs.existsSync(filePath)) {
        res.sendFile(filePath);
        return;
      }
    }
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Emperor Leather server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
