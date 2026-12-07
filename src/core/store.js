/**
 * مخزن مرکزی واکنش‌گرا (Reactive Central Store)
 *
 * ویژگی‌های کلیدی:
 * - اسکیمای نسخه‌بندی‌شده و شفاف برای کل سامانه
 * - حذف نرم (Soft Delete / Archive) — هیچ سفارش یا مشتری دائماً پاک نمی‌شود
 * - ثبت گزارش فعالیت (Audit Log) برای تغییرات مهم
 * - پشتیبان‌گیری خودکار روزانه در IndexedDB
 */

import { safeJsonParse, uid, ROLE_PRESETS, hasPermission } from './security.js';
import { toJalaliISO, normalizePhone, jalaliToGregorian, toLatinDigits } from './jalali.js';
import { APP_CONFIG } from '../../config/app.config.js';

const STORAGE_KEY = 'emperor_leather_state_v4';
const CURRENT_SCHEMA_VERSION = 7;
const BACKUP_DB_NAME = 'EmperorLeatherBackupsV4';
const BACKUP_STORE_NAME = 'snapshots';

const ORDER_STATUSES = Object.freeze({
  pending: { label: 'در انتظار آماده‌سازی', tone: 'warn' },
  packing: { label: 'در حال بسته‌بندی', tone: 'info' },
  shipped: { label: 'ارسال‌شده', tone: 'ok' },
  delivered: { label: 'تحویل‌شده', tone: 'ok' },
  exchange: { label: 'تعویض سایز/مدل', tone: 'gold' },
  cancelled: { label: 'کنسل / مرجوعی', tone: 'bad' },
});

const PAYMENT_METHODS = Object.freeze({
  card: 'کارت‌به‌کارت',
  gateway: 'درگاه اینترنتی',
  deposit: 'بیعانه / پرداخت دومرحله‌ای',
  snappay: 'اسنپ‌پی / اقساطی',
  cod: 'پرداخت در محل',
  cash: 'نقدی حضوری',
});

function createInitialLists() {
  return {
    sellers: ['فرشته', 'بهار', 'سارا', 'مدیر فروش'],
    suppliers: ['کارگاه مرکزی', 'تأمین تبریز', 'تأمین مشهد', 'تأمین تهران'],
    colors: ['مشکی', 'قهوه‌ای شکلاتی', 'عسلی', 'شتری', 'زرشکی', 'سرمه‌ای'],
    sizes: ['37', '38', '39', '40', '41', '42', '43', '44', '45', 'تک‌سایز کیف'],
    callResults: ['پاسخ داد', 'عدم پاسخ', 'درخواست پیگیری مجدد', 'منجر به خرید شد', 'نیاز به تعویض'],
    callTopics: ['پیگیری ارسال', 'مشاوره سایز و رنگ', 'نظرسنجی پس از خرید', 'تبریک تولد', 'تخفیف باشگاه'],
  };
}

function createDefaultTemplates() {
  return [
    {
      id: 'tpl_barcode',
      title: 'اطلاع‌رسانی کد رهگیری پست',
      body: 'سلام {name} عزیز 🌹\nسفارش شما ({code}) از «امپراطور چرم» با پست پیشتاز ارسال شد.\nکد رهگیری ۲۴ رقمی:\n{barcode}\nپیگیری مستقیم:\nhttps://tracking.post.ir/?id={barcode}',
    },
    {
      id: 'tpl_confirm',
      title: 'تأیید ثبت سفارش',
      body: 'سلام {name} عزیز\nسفارش {product} به کد {code} با مبلغ {amount} در امپراطور چرم ثبت شد و در صف آماده‌سازی قرار گرفت.',
    },
    {
      id: 'tpl_birthday',
      title: 'تبریک تولد باشگاه مشتریان',
      body: 'سلام {name} گرامی 🎂\nزادروزتان مبارک! به مناسبت تولد شما هدیه ویژه باشگاه مشتریان امپراطور چرم برایتان فعال شده است.',
    },
    {
      id: 'tpl_waiting',
      title: 'در انتظار ارسال سفارش',
      body: 'سلام {نام} عزیز\nسفارش {محصول} ({کد}) ثبت‌شده در تاریخ {تاریخ} در مرحله آماده‌سازی و کنترل کیفیت است و به‌زودی با پست پیشتاز ارسال می‌شود.',
    },
    {
      id: 'tpl_followup',
      title: 'پیگیری و نظرسنجی پس از خرید',
      body: 'سلام {نام} عزیز\nامیدواریم محصول {محصول} چرم طبیعی شما به سلامت رسیده باشد. خوشحال می‌شویم نظرتان درباره کیفیت و سایز را با ما به اشتراک بگذارید.',
    },
    {
      id: 'tpl_club',
      title: '🏅 امتیاز و جایگاه باشگاه مشتریان',
      body: 'سلام {نام} عزیز 🏅\nجایگاه فعلی شما در باشگاه مشتریان امپراطور چرم:\nسطح: {سطح}\nامتیاز کل: {امتیاز}\nوضعیت ارتقا: {فاصله}\nاز همراهی شما سپاسگزاریم 🌹',
    },
  ];
}

function createDefaultAiCatalog() {
  return [
    {
      id: 'cat_derby_01',
      name: 'کفش دربی چرم گاوی تمام‌دانه',
      category: 'کفش مردانه',
      leatherType: 'چرم گاوی تمام‌دانه',
      colors: ['قهوه‌ای شکلاتی', 'مشکی', 'عسلی'],
      sizes: ['40', '41', '42', '43', '44', '45'],
      price: 4850000,
      occasion: 'رسمی، اداری و مجلسی',
      description: 'زیره طبی TPU ضدلغزش، آستر تمام‌چرم بزی تنفس‌پذیر و دوخت ظریف دست‌دوز.',
      inStock: true,
    },
    {
      id: 'cat_bag_02',
      name: 'کیف دوشی چرم فلوتر عسلی',
      category: 'کیف زنانه',
      leatherType: 'چرم گاوی فلوتر ضدخش',
      colors: ['عسلی', 'شتری', 'مشکی', 'زرشکی'],
      sizes: ['تک‌سایز کیف'],
      price: 3900000,
      occasion: 'روزمره، اسمارت‌کژوال و هدیه',
      description: 'بند قابل تنظیم، یراق‌آلات برنجی رنگ‌ثابت و جای اختصاصی گوشی و کیف پول.',
      inStock: true,
    },
    {
      id: 'cat_boot_03',
      name: 'نیم‌بوت چرم هورس واکسی زیره ویبرام',
      category: 'کفش مردانه',
      leatherType: 'چرم گاوی هورس واکسی',
      colors: ['مشکی', 'قهوه‌ای شکلاتی', 'عسلی'],
      sizes: ['40', '41', '42', '43', '44'],
      price: 6200000,
      occasion: 'پاییز و زمستان، کژوال و سفر',
      description: 'مقاوم در برابر رطوبت و خط‌وخش، زیره آج‌دار ویبرام با عایق سرما.',
      inStock: true,
    },
    {
      id: 'cat_office_04',
      name: 'کیف اداری و لپ‌تاپ چرم ناپا',
      category: 'کیف مردانه',
      leatherType: 'چرم گاوی ناپا',
      colors: ['مشکی', 'قهوه‌ای شکلاتی', 'سرمه‌ای'],
      sizes: ['مناسب لپ‌تاپ ۱۵ اینچ'],
      price: 5750000,
      occasion: 'رسمی، جلسات کاری و هدیه مدیریتی',
      description: 'محفظه ضربه‌گیر لپ‌تاپ، بند دوشی چرمی و قفل رمزدار فلزی.',
      inStock: true,
    },
    {
      id: 'cat_loafer_05',
      name: 'لوفر چرم بزی راحت‌پا',
      category: 'کفش زنانه',
      leatherType: 'چرم بزی نرم',
      colors: ['مشکی', 'عسلی', 'زرشکی', 'سرمه‌ای'],
      sizes: ['37', '38', '39', '40', '41'],
      price: 3450000,
      occasion: 'استفاده طولانی روزمره و اداری',
      description: 'بسیار سبک و انعطاف‌پذیر، کفی مموری‌فوم با روکش چرم طبیعی.',
      inStock: true,
    },
    {
      id: 'cat_set_06',
      name: 'ست کادویی کیف پول و کمربند چرم گاوی',
      category: 'ست و اکسسوری',
      leatherType: 'چرم گاوی دست‌دوز',
      colors: ['قهوه‌ای شکلاتی', 'مشکی', 'عسلی'],
      sizes: ['تک‌سایز'],
      price: 2950000,
      occasion: 'هدیه تولد، روز مرد و ست کردن با کفش',
      description: 'ارسال همراه با جعبه چوبی لوکس امپراطور چرم و ضمانت اصالت چرم.',
      inStock: true,
    },
  ];
}

function createDefaultGlassButtons() {
  return [
    {
      id: 'gbtn_adv_shoe',
      label: 'مشاوره خرید کفش چرمی',
      icon: '👞',
      row: 1,
      actionType: 'ai_prompt',
      payload: 'می‌خواهم یک کفش چرم طبیعی باکیفیت بخرم؛ لطفاً بر اساس سبک رسمی یا روزمره راهنمایی کن و مدل پیشنهاد بده.',
      style: 'glass-gold',
      enabled: true,
    },
    {
      id: 'gbtn_adv_bag',
      label: 'مشاوره کیف و ست رنگ',
      icon: '👜',
      row: 1,
      actionType: 'ai_prompt',
      payload: 'دنبال یک کیف چرم طبیعی شیک هستم که راحت با کفش و استایل روزمره ست شود؛ چه مدل و رنگی پیشنهاد می‌دهی؟',
      style: 'glass-brand',
      enabled: true,
    },
    {
      id: 'gbtn_size',
      label: 'راهنمای دقیق سایز پا',
      icon: '📏',
      row: 2,
      actionType: 'ai_prompt',
      payload: 'لطفاً راهنمای انتخاب سایز دقیق کفش چرم طبیعی بر اساس طول کف پا به سانتی‌متر و شرایط تعویض سایز را بگو.',
      style: 'glass-neutral',
      enabled: true,
    },
    {
      id: 'gbtn_track',
      label: 'پیگیری سفارش و بارکد',
      icon: '📮',
      row: 2,
      actionType: 'order_track',
      payload: 'لطفاً وضعیت آخرین سفارش و کد رهگیری پستی من را بررسی کن.',
      style: 'glass-ok',
      enabled: true,
    },
    {
      id: 'gbtn_care',
      label: 'نگهداری و واکس چرم',
      icon: '🧴',
      row: 3,
      actionType: 'static_reply',
      payload: 'برای ماندگاری چندساله چرم طبیعی، هر ۲ تا ۳ هفته با دستمال نرم گردگیری کنید، از واکس بی‌رنگ یا کرم تغذیه چرم استفاده کنید و کفش را دور از حرارت مستقیم و با قالب نگه‌دارید.',
      style: 'glass-neutral',
      enabled: true,
    },
    {
      id: 'gbtn_post',
      label: 'سامانه رهگیری پست',
      icon: '🔗',
      row: 3,
      actionType: 'url',
      payload: 'https://tracking.post.ir',
      style: 'glass-neutral',
      enabled: true,
    },
  ];
}

function createDefaultAiBotState() {
  const today = toJalaliISO();
  return {
    enabled: true,
    storeName: 'امپراطور چرم',
    tone: 'friendly',
    customGreeting: 'سلام و خوش آمدید به امپراطور چرم! من مشاور هوشمند خرید کیف و کفش چرم طبیعی هستم. می‌توانید بنویسید، پیام صوتی بفرستید یا یکی از دکمه‌های شیشه‌ای زیر را انتخاب کنید.',
    quotaExceededMessage: 'سهمیه پاسخ‌گویی هوشمند امروز تکمیل شده است. پیام شما با اولویت برای کارشناس فروش ثبت شد و به‌زودی پاسخ می‌دهیم.',
    modules: {
      bagShoeAdvisor: true,
      smartRecommendations: true,
      sizeGuide: true,
      careGuide: true,
      orderTracking: true,
      supportAutoReply: true,
      showQuotaToCustomer: true,
      glassButtonsEnabled: true,
      customerVoiceInput: true,
      voiceReplyEnabled: true,
      voiceAutoPlay: false,
    },
    voice: {
      voiceName: 'Kore',
    },
    quota: {
      dailyLimit: 100,
      perCustomerDailyLimit: 15,
      date: today,
      usedToday: 0,
      byCustomer: {},
    },
    glassButtons: createDefaultGlassButtons(),
    catalog: createDefaultAiCatalog(),
    trainingNotes: [
      {
        id: 'trn_default_1',
        title: 'ضمانت ۷ روزه تعویض سایز',
        category: 'قوانین تعویض',
        content: 'همه کفش‌ها و کیف‌های امپراطور چرم تا ۷ روز پس از تحویل در صورت استفاده‌نشدن در فضای بیرونی امکان تعویض سایز یا مدل دارند.',
        source: 'text',
        enabled: true,
        createdAt: Date.now(),
      },
      {
        id: 'trn_default_2',
        title: 'پیشنهاد ست کمربند و کیف پول',
        category: 'فروش و تخفیف',
        content: 'هنگامی که مشتری قصد خرید کفش رسمی دربی یا کیف اداری دارد، در پایان پیشنهاد بده که ست کیف پول و کمربند هم‌رنگ نیز با جعبه چوبی موجود است.',
        source: 'text',
        enabled: true,
        createdAt: Date.now(),
      },
    ],
  };
}

function createStarterState() {
  const today = toJalaliISO();
  const daysAgo75 = toJalaliISO(new Date(Date.now() - 86400000 * 75));
  const demoOrders = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'ord_1000',
          code: 1000,
          date: daysAgo75,
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
          product: 'کمربند و کیف پول ست چرم گاوی قهوه ای',
          color: 'قهوه‌ای',
          size: 'تک‌سایز',
          amount: 2950000,
          deposit: 2950000,
          paymentMethod: 'card',
          seller: 'فرشته',
          supplier: 'کارگاه مرکزی',
          status: 'shipped',
          barcode: '987654321012345678900001',
          barcodeNotified: true,
          flagged: false,
          archived: false,
          notes: 'سفارش قبلی موفق',
          accounting: { buyCost: 1600000, shipCost: 75000, packCost: 40000, otherCost: 0, exchangeDiff: 0 },
          createdAt: Date.now() - 86400000 * 75,
          updatedAt: Date.now() - 86400000 * 74,
        },
        {
          id: 'ord_1001',
          code: 1001,
          date: today,
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          address: 'تهران، سعادت‌آباد، بلوار دریا، پلاک ۲۴',
          product: 'کفش دربی چرم گاوی تمام‌دانه',
          color: 'قهوه‌ای شکلاتی',
          size: '42',
          amount: 4850000,
          deposit: 4850000,
          paymentMethod: 'card',
          seller: 'فرشته',
          supplier: 'کارگاه مرکزی',
          status: 'shipped',
          barcode: '987654321012345678901234',
          barcodeNotified: true,
          flagged: false,
          archived: false,
          notes: 'مشتری خوش‌حساب، ارسال با جعبه کادویی',
          accounting: { buyCost: 2650000, shipCost: 85000, packCost: 45000, otherCost: 0, exchangeDiff: 0 },
          createdAt: Date.now() - 86400000 * 2,
          updatedAt: Date.now() - 3600000 * 5,
        },
        {
          id: 'ord_1002',
          code: 1002,
          date: today,
          customerName: 'مریم کاظمی',
          phone: '09351122334',
          city: 'اصفهان',
          address: 'اصفهان، خیابان چهارباغ بالا، مجتمع کوثر',
          product: 'کیف دوشی چرم فلوتر عسلی',
          color: 'عسلی',
          size: 'تک‌سایز کیف',
          amount: 3900000,
          deposit: 1500000,
          paymentMethod: 'deposit',
          seller: 'بهار',
          supplier: 'تأمین تبریز',
          status: 'packing',
          barcode: '',
          barcodeNotified: false,
          flagged: true,
          archived: false,
          notes: 'مانده تسویه پیش از تحویل به پست چک شود',
          accounting: { buyCost: 2100000, shipCost: 90000, packCost: 50000, otherCost: 0 },
          createdAt: Date.now() - 3600000 * 14,
          updatedAt: Date.now() - 3600000 * 2,
        },
        {
          id: 'ord_1003',
          code: 1003,
          date: today,
          customerName: 'سهیل مرادی',
          phone: '09198765432',
          city: 'شیراز',
          address: 'شیراز، معالی‌آباد، کوچه ۱۱',
          product: 'نیم‌بوت چرم هورس واکسی زیره ویبرام',
          color: 'مشکی',
          size: '43',
          amount: 6200000,
          deposit: 6200000,
          paymentMethod: 'gateway',
          seller: 'فرشته',
          supplier: 'تأمین مشهد',
          status: 'pending',
          barcode: '',
          barcodeNotified: false,
          flagged: false,
          archived: false,
          notes: 'درخواست ارسال فوری',
          accounting: { buyCost: 3500000, shipCost: 95000, packCost: 55000, otherCost: 0 },
          createdAt: Date.now() - 3600000 * 4,
          updatedAt: Date.now() - 3600000 * 4,
        },
      ]
    : [];

  const demoCustomers = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'cus_1',
          name: 'امیرحسین رضایی',
          phone: '09123456789',
          city: 'تهران',
          birthday: today.slice(5), // تولد امروز برای تست هشدار تولد
          favoriteColor: 'قهوه‌ای شکلاتی',
          favoriteStyle: 'رسمی و اداری',
          shoeSize: '42',
          bonusPoints: 35,
          archived: false,
          notes: 'ترجیح زیره TPU ضدلغزش دارد',
        },
        {
          id: 'cus_2',
          name: 'مریم کاظمی',
          phone: '09351122334',
          city: 'اصفهان',
          birthday: '1374/10/12',
          favoriteColor: 'عسلی',
          favoriteStyle: 'اسمارت‌کژوال',
          shoeSize: '38',
          bonusPoints: 65,
          archived: false,
          notes: 'علاقه‌مند به چرم فلوتر بدون خط‌وخش',
        },
      ]
    : [];

  const demoCalls = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'call_1',
          date: today,
          time: '11:30',
          ts: computeCallTimestamp(today, '11:30'),
          operator: 'فرشته',
          customerName: 'مریم کاظمی',
          phone: '09351122334',
          topic: 'پیگیری ارسال',
          result: 'درخواست پیگیری مجدد',
          followUpDate: today,
          followUpDone: false,
          direction: 'outbound',
          durationSec: 185,
          missed: false,
          summary: 'هماهنگی تسویه مابقی بیعانه پیش از ارسال امروز.',
        },
      ]
    : [];

  const demoLinkOrders = APP_CONFIG.features.enableSampleDataOnEmpty
    ? [
        {
          id: 'lnk_1',
          createdAt: Date.now() - 1800000,
          name: 'نیلوفر شریفی',
          phone: '09120001122',
          city: 'رشت',
          address: 'رشت، گلسار، بلوار دیلمان',
          product: 'لوفر چرم بزی مشکی سایز ۳۹',
          amount: 3450000,
          seller: 'بهار',
          status: 'new',
        },
      ]
    : [];

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    rev: 1,
    updatedAt: Date.now(),
    orders: demoOrders,
    parcels: [
      {
        id: 'prc_1',
        date: today,
        name: 'امیرحسین رضایی',
        city: 'تهران',
        barcode: '987654321012345678901234',
        orderId: 'ord_1001',
        source: 'manual',
      },
    ],
    customers: demoCustomers,
    calls: demoCalls,
    expenses: [
      {
        id: 'exp_1',
        date: today,
        category: 'بسته‌بندی و کارتن',
        title: 'خرید جعبه چرم و ساک دستی ماهانه',
        amount: 1200000,
        recurring: true,
      },
    ],
    accountingSettings: {
      commissionRate: 5,
      taxRate: 0,
      gatewayFeeRate: 1,
    },
    linkOrders: demoLinkOrders,
    teamChat: {
      channels: [
        { id: 'ch_general', name: 'گفتگوی عمومی', icon: '💬' },
        { id: 'ch_orders', name: 'سفارش‌ها و ارسال', icon: '📦' },
        { id: 'ch_support', name: 'پشتیبانی و تماس', icon: '☎️' },
      ],
      messages: [
        {
          id: 'msg_1',
          channelId: 'ch_orders',
          sender: 'مدیر فروش',
          body: 'سفارش‌های بیعانه‌ای پیش از تحویل به پست حتماً با مشتری نهایی شوند.',
          createdAt: Date.now() - 3600000,
        },
      ],
      dms: [
        {
          id: 'dm_1',
          peer: 'فرشته',
          sender: 'فرشته',
          body: 'سلام، بسته سفارش #۱۰0۲ آماده شد؛ منتظر تسویه مانده بیعانه هستیم.',
          createdAt: Date.now() - 2400000,
        },
      ],
      tasks: [
        {
          id: 'tsk_1',
          title: 'ثبت بارکد ۲۴ رقمی مرسولات ارسالی امروز',
          scope: 'daily',
          assignee: 'فرشته',
          done: false,
          createdAt: Date.now() - 7200000,
        },
        {
          id: 'tsk_2',
          title: 'بررسی موجودی جعبه‌های کادویی و ساک چرم',
          scope: 'weekly',
          assignee: 'بهار',
          done: false,
          createdAt: Date.now() - 3600000,
        },
      ],
    },
    supportChat: {
      threads: [
        {
          id: 'sup_1',
          customerName: 'امیرحسین رضایی',
          phone: '09123456789',
          resolved: false,
          updatedAt: Date.now() - 1800000,
          messages: [
            {
              id: 'sm_1',
              from: 'customer',
              text: 'سلام وقت بخیر، درباره مراقبت از کفش چرم گاوی و زمان تحویل بسته سوال داشتم.',
              at: Date.now() - 1800000,
            },
          ],
        },
      ],
    },
    users: [
      { id: 'usr_1', name: 'مدیر کل', roleKey: 'admin', canViewPrivate: true, active: true },
      { id: 'usr_2', name: 'فرشته', roleKey: 'seller', canViewPrivate: false, active: true },
      { id: 'usr_3', name: 'بهار', roleKey: 'seller', canViewPrivate: false, active: true },
      { id: 'usr_4', name: 'مسئول بسته‌بندی', roleKey: 'packer', canViewPrivate: false, active: true },
    ],
    lists: createInitialLists(),
    templates: createDefaultTemplates(),
    aiBot: createDefaultAiBotState(),
    messageLog: [],
    auditLog: [
      {
        id: 'log_init',
        at: Date.now(),
        actor: 'سیستم',
        action: 'راه‌اندازی نسخه استاندارد ۴.۰',
      },
    ],
    settings: {
      theme: 'light',
      operatorName: 'مدیر کل',
      activeRoleKey: 'admin',
      masked: false,
      inactiveDays: 60,
      backendMode: APP_CONFIG.backendMode,
      domesticBaseUrl: APP_CONFIG.domesticServer.baseUrl,
      alerts: {
        enabled: true,
        sound: true,
        showUnshipped: true,
        showMissed: true,
        showBirthdays: true,
      },
      dial: {
        enabled: true,
        side: 'left',
      },
    },
  };
}

/**
 * استخراج ساعت استاندارد HH:MM از رشته ساعت یا تاریخ/زمان
 * @param {unknown} rawTime
 * @param {unknown} rawDate
 * @returns {string}
 */
function normalizeCallTime(rawTime, rawDate = '') {
  const candidates = [String(rawTime ?? ''), String(rawDate ?? '')];
  for (const cand of candidates) {
    const latin = toLatinDigits(cand);
    const m = latin.match(/(?:^|\s|T)(\d{1,2}):(\d{2})(?::\d{2})?/);
    if (m) {
      const hh = Number(m[1]);
      const mm = Number(m[2]);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      }
    }
  }
  return '';
}

/**
 * تبدیل تاریخ شمسی (YYYY/MM/DD) و ساعت اختیاری (HH:MM) به timestamp میلی‌ثانیه
 * @param {string} jalaliDate
 * @param {string} timeStr
 * @returns {number|null}
 */
function computeCallTimestamp(jalaliDate, timeStr = '') {
  const cleanDate = toLatinDigits(String(jalaliDate || '')).replace(/-/g, '/').trim();
  const dm = cleanDate.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!dm) return null;
  const jy = Number(dm[1]);
  const jm = Number(dm[2]);
  const jd = Number(dm[3]);
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
  const t = normalizeCallTime(timeStr, cleanDate);
  const [hh, mm] = t ? t.split(':').map(Number) : [0, 0];
  const d = new Date(gy, gm - 1, gd, hh, mm, 0, 0);
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}

/**
 * مهاجرت امن اسکیمای مخزن مرکزی (نسخه ۴ → ۵)
 * - تضمین سازگاری کامل با داده‌های موجود در localStorage، IndexedDB و بکاپ‌های JSON
 * - نرمال‌سازی رکوردهای تماس با فیلدهای اختیاری time، ts، direction، durationSec، missed، operator، topic، result
 * @param {Record<string, any>} raw
 * @returns {Record<string, any>}
 */
function migrateState(raw) {
  const state = raw && typeof raw === 'object' ? { ...raw } : createStarterState();
  const fromVersion = Number(state.schemaVersion) || 4;

  // مهاجرت نسخه ۴ به ۵: استانداردسازی رکوردهای تماس و تنظیمات حریم خصوصی
  const rawCalls = Array.isArray(state.calls) ? state.calls : [];
  state.calls = rawCalls.map((c) => {
    if (!c || typeof c !== 'object') return c;
    const rawDate = String(c.date || '');
    const cleanDate = toLatinDigits(rawDate).replace(/-/g, '/').match(/(\d{4}\/\d{1,2}\/\d{1,2})/)?.[1] || rawDate;
    const time = normalizeCallTime(c.time, rawDate);
    let ts = Number.isFinite(Number(c.ts)) && Number(c.ts) > 0 ? Number(c.ts) : computeCallTimestamp(cleanDate, time);
    let finalTime = time;
    if (!finalTime && ts && Number.isFinite(Number(c.ts))) {
      const dt = new Date(ts);
      finalTime = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    }
    const dirRaw = String(c.direction || '').toLowerCase();
    const direction = dirRaw === 'inbound' ? 'inbound' : 'outbound';
    const result = String(c.result || (c.missed ? 'بی‌پاسخ' : 'پاسخ داده شد'));
    const missed =
      typeof c.missed === 'boolean'
        ? c.missed
        : result === 'بی‌پاسخ' || result === 'عدم پاسخ';
    const durationSec = Math.max(0, Math.round(Number(c.durationSec) || 0));
    return {
      ...c,
      id: c.id || uid('call'),
      date: cleanDate || toJalaliISO(),
      time: finalTime,
      ts: ts || null,
      phone: String(c.phone || ''),
      direction,
      result,
      missed,
      durationSec,
      operator: String(c.operator || c.extName || 'نامشخص'),
      topic: String(c.topic || 'سایر'),
    };
  });

  if (state.settings && typeof state.settings === 'object') {
    if (typeof state.settings.masked !== 'boolean') {
      state.settings = { ...state.settings, masked: false };
    }
    const inact = Number(state.settings.inactiveDays);
    if (!Number.isFinite(inact) || inact < 7) {
      state.settings = { ...state.settings, inactiveDays: 60 };
    }
  }

  if (!Array.isArray(state.messageLog)) {
    state.messageLog = [];
  }

  const defaultBot = createDefaultAiBotState();
  const rawBot = state.aiBot && typeof state.aiBot === 'object' ? state.aiBot : {};
  state.aiBot = {
    ...defaultBot,
    ...rawBot,
    modules: { ...defaultBot.modules, ...(rawBot.modules || {}) },
    voice: { ...defaultBot.voice, ...(rawBot.voice || {}) },
    quota: {
      ...defaultBot.quota,
      ...(rawBot.quota || {}),
      byCustomer: rawBot.quota?.byCustomer && typeof rawBot.quota.byCustomer === 'object' ? rawBot.quota.byCustomer : {},
    },
    glassButtons: Array.isArray(rawBot.glassButtons) ? rawBot.glassButtons : defaultBot.glassButtons,
    catalog: Array.isArray(rawBot.catalog) ? rawBot.catalog : defaultBot.catalog,
    trainingNotes: Array.isArray(rawBot.trainingNotes) ? rawBot.trainingNotes : defaultBot.trainingNotes,
  };

  if (Array.isArray(state.orders)) {
    state.orders = state.orders.map((o) => {
      if (!o || typeof o !== 'object') return o;
      return {
        ...o,
        history: Array.isArray(o.history) ? o.history : [],
        barcodeNotifiedAt: o.barcodeNotifiedAt || (o.barcodeNotified ? (o.updatedAt || o.createdAt || null) : null),
      };
    });
  }

  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    state.schemaVersion = CURRENT_SCHEMA_VERSION;
    if (Array.isArray(state.auditLog)) {
      const alreadyLogged = state.auditLog.some((l) => l?.id === `log_mig_v${CURRENT_SCHEMA_VERSION}`);
      if (!alreadyLogged) {
        state.auditLog = [
          {
            id: `log_mig_v${CURRENT_SCHEMA_VERSION}`,
            at: Date.now(),
            actor: 'سیستم',
            action: `مهاجرت خودکار اسکیمای داده از نسخه ${fromVersion} به ${CURRENT_SCHEMA_VERSION} (تماس‌ها، تاریخچه سفارش و پیام‌ها)`,
          },
          ...state.auditLog,
        ].slice(0, 300);
      }
    }
  } else {
    state.schemaVersion = Math.max(fromVersion, CURRENT_SCHEMA_VERSION);
  }

  return state;
}

class AppStore {
  #state;
  #listeners = new Set();

  constructor() {
    this.#state = this.#loadFromStorage();
  }

  #loadFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createStarterState();
      const parsed = safeJsonParse(raw, null);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
        return createStarterState();
      }
      const starter = createStarterState();
      const mergedTemplates = Array.isArray(parsed.templates) ? [...parsed.templates] : [...starter.templates];
      starter.templates.forEach((tpl) => {
        if (!mergedTemplates.some((existing) => existing.id === tpl.id)) {
          mergedTemplates.push(tpl);
        }
      });
      const merged = {
        ...starter,
        ...parsed,
        templates: mergedTemplates,
        lists: { ...starter.lists, ...(parsed.lists || {}) },
        accountingSettings: { ...starter.accountingSettings, ...(parsed.accountingSettings || {}) },
        settings: {
          ...starter.settings,
          ...(parsed.settings || {}),
          backendMode: parsed.settings?.backendMode === 'rest' ? 'rest' : 'local',
          domesticBaseUrl: parsed.settings?.domesticBaseUrl || starter.settings.domesticBaseUrl,
          alerts: { ...starter.settings.alerts, ...(parsed.settings?.alerts || {}) },
          dial: { ...starter.settings.dial, ...(parsed.settings?.dial || {}) },
        },
        teamChat: {
          ...starter.teamChat,
          ...(parsed.teamChat || {}),
          dms: Array.isArray(parsed.teamChat?.dms) ? parsed.teamChat.dms : starter.teamChat.dms,
          tasks: Array.isArray(parsed.teamChat?.tasks) ? parsed.teamChat.tasks : starter.teamChat.tasks,
        },
        supportChat: {
          ...starter.supportChat,
          ...(parsed.supportChat || {}),
          threads: Array.isArray(parsed.supportChat?.threads)
            ? parsed.supportChat.threads
            : starter.supportChat.threads,
        },
        aiBot: parsed.aiBot ? { ...starter.aiBot, ...parsed.aiBot } : starter.aiBot,
        users: Array.isArray(parsed.users) && parsed.users.length ? parsed.users : starter.users,
      };
      return migrateState(merged);
    } catch {
      return createStarterState();
    }
  }

  getState() {
    return this.#state;
  }

  getRoleState() {
    const key = this.#state.settings.activeRoleKey || 'admin';
    const preset = ROLE_PRESETS[key] || ROLE_PRESETS.admin;
    const activeName = this.#state.settings.operatorName || '';
    const customUser = (this.#state.users || []).find((u) => u.name === activeName && Array.isArray(u.customSections));
    const userRec = (this.#state.users || []).find((u) => u.name === activeName);
    const permissions = customUser?.customPermissions || (Array.isArray(userRec?.permissions) ? userRec.permissions : preset.permissions);
    const isAdmin = key === 'admin';
    const roleObj = {
      key,
      role: key,
      label: preset.label,
      isAdmin,
      sections: customUser?.customSections || preset.sections || [],
      permissions,
    };
    const roleMasked = Boolean(userRec?.masked) || (!isAdmin && !hasPermission(roleObj, 'priv.view') && !hasPermission(roleObj, 'accounting.view'));
    return {
      ...roleObj,
      masked: Boolean(this.#state.settings.masked) || roleMasked,
    };
  }

  isMoneyMasked() {
    return Boolean(this.getRoleState().masked);
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.#state));
    } catch {
      // Storage quota fallback: state stays live in memory
    }
  }

  #notify() {
    for (const fn of this.#listeners) {
      fn(this.#state);
    }
  }

  update(mutator, auditAction = '') {
    mutator(this.#state);
    this.#state.updatedAt = Date.now();
    this.#state.rev = (this.#state.rev || 1) + 1;

    if (auditAction) {
      this.#state.auditLog.unshift({
        id: uid('log'),
        at: Date.now(),
        actor: this.#state.settings.operatorName || 'کاربر',
        action: auditAction,
      });
      if (this.#state.auditLog.length > 300) {
        this.#state.auditLog.length = 300;
      }
    }

    this.#persist();
    this.#notify();
  }

  replaceAll(newState, auditAction = 'بازیابی نسخه پشتیبان') {
    const starter = createStarterState();
    this.#state = migrateState({
      ...starter,
      ...newState,
      updatedAt: Date.now(),
    });
    if (auditAction) {
      this.#state.auditLog.unshift({
        id: uid('log'),
        at: Date.now(),
        actor: this.#state.settings.operatorName || 'کاربر',
        action: auditAction,
      });
    }
    this.#persist();
    this.#notify();
  }

  nextOrderCode() {
    const max = this.#state.orders.reduce((acc, o) => Math.max(acc, Number(o.code) || 1000), 1000);
    return max + 1;
  }

  ensureCustomerForOrder(order) {
    const phone = normalizePhone(order.phone);
    if (!phone) return;
    const exists = this.#state.customers.find((c) => normalizePhone(c.phone) === phone);
    if (!exists) {
      this.#state.customers.push({
        id: uid('cus'),
        name: order.customerName,
        phone,
        city: order.city || '',
        birthday: '',
        favoriteColor: order.color || '',
        favoriteStyle: '',
        shoeSize: order.size || '',
        bonusPoints: 0,
        archived: false,
        notes: '',
      });
    } else if (!exists.city && order.city) {
      exists.city = order.city;
    }
  }

  /**
   * ذخیره اسنپ‌شات خودکار در IndexedDB (بکاپ روزانه بدون اشغال localStorage)
   */
  async saveSnapshot(label = toJalaliISO()) {
    if (!globalThis.indexedDB) return false;
    try {
      const db = await openBackupDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readwrite');
        tx.objectStore(BACKUP_STORE_NAME).put({
          key: `snap_${label}`,
          label,
          createdAt: Date.now(),
          payload: JSON.stringify(this.#state),
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      return false;
    }
  }

  async listSnapshots() {
    if (!globalThis.indexedDB) return [];
    try {
      const db = await openBackupDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
        const req = tx.objectStore(BACKUP_STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = (req.result || []).sort((a, b) => b.createdAt - a.createdAt);
          resolve(items);
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async restoreSnapshot(key) {
    if (!globalThis.indexedDB || !key) return false;
    try {
      const db = await openBackupDb();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(BACKUP_STORE_NAME, 'readonly');
        const req = tx.objectStore(BACKUP_STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (!record || !record.payload) return false;
      const parsed = safeJsonParse(record.payload, null);
      if (!parsed || typeof parsed !== 'object') return false;
      this.replaceAll(parsed, `بازگردانی اسنپ‌شات محلی (${record.label || key})`);
      return true;
    } catch {
      return false;
    }
  }
}

function openBackupDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BACKUP_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BACKUP_STORE_NAME)) {
        db.createObjectStore(BACKUP_STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const store = new AppStore();

export {
  CURRENT_SCHEMA_VERSION,
  normalizeCallTime,
  computeCallTimestamp,
  migrateState,
  createInitialLists,
  createDefaultTemplates,
  createDefaultAiCatalog,
  createDefaultGlassButtons,
  createDefaultAiBotState,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  store,
};
