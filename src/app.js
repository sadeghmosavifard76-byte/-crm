/**
 * نقطه ورود اصلی سامانه «امپراطور چرم» (App Bootstrapper)
 *
 * مسئولیت‌ها:
 * - مسیریابی (Routing) تمیز بین ماژول‌ها با بررسی مجوزهای RBAC
 * - همگام‌سازی نشانگرهای شمارنده (Badges)، نوار هشدار فوری و وضعیت اتصال سرور
 * - مدیریت تم روشن/تاریک، دکمه دسترسی سریع (Quick Dial)، پاک‌سازی خودکار عکس‌های بالای ۹۰ روز و پنجره مودال
 */

import { store } from './core/store.js';
import { crmRepo, buildAllCustomerProfiles, buildDailyCallQueue } from './core/crmEngine.js';
import { accRepo } from './core/accountingEngine.js';
import { ordersMetaRepo } from './core/ordersEngine.js';
import { esc, hasPermission } from './core/security.js';
import { faNumber, todayLongPersian } from './core/jalali.js';
import { getActiveAdapter } from './services/backendAdapter.js';
import { purgeExpiredOrderPhotos } from './services/photoStore.js';
import { showToast, closeDialog, openDialog } from './ui/feedback.js';

import { renderTodayView } from './modules/today.js';
import { renderOrdersView, applyOrdersFilterFromOverview, openOrderFormModal, openOrderDetailModal, openMessageCenterModal, openBarcodeQueueModal, openLinkOrdersModal, openExcelImportModal } from './modules/orders.js';
import { renderPackingView } from './modules/packing.js';
import { renderParcelsView, openReceiptImportModal } from './modules/parcels.js';
import { renderCustomersView } from './modules/customers.js';
import { openCustomerProfileModal, refreshOpenCustomerProfile } from './modules/customerProfileModal.js';
import { renderCrmView, openCallFormModal, setCrmInitialState } from './modules/crm.js';
import { renderAnalyticsView } from './modules/analytics.js';
import { renderAccountingView, openOrderFinancialModal } from './modules/accounting.js';
import { renderToolsView } from './modules/tools.js';
import { openTeamChatModal } from './modules/teamChat.js';
import { openBulkMessagingModal } from './modules/bulkMessaging.js';
import { openSupportChatModal } from './modules/supportChat.js';
import { renderAiAssistantView, setAiInitialTab } from './modules/aiAssistant.js';
import { getQuotaSnapshot } from './services/aiAssistantService.js';

const ROUTES = Object.freeze({
  today: { permission: 'today.view', render: renderTodayView, title: 'امروز' },
  orders: { permission: 'orders.view', render: renderOrdersView, title: 'سفارش‌ها' },
  packing: { permission: 'packing.view', render: renderPackingView, title: 'بسته‌بندی و ارسال' },
  parcels: { permission: 'parcels.view', render: renderParcelsView, title: 'کد رهگیری' },
  customers: { permission: 'customers.view', render: renderCustomersView, title: 'مشتریان و باشگاه' },
  crm: { permission: 'crm.view', render: renderCrmView, title: 'CRM و تماس‌ها' },
  aibot: { permission: 'today.view', render: renderAiAssistantView, title: 'دستیار هوشمند و ربات' },
  analytics: { permission: 'analytics.view', render: renderAnalyticsView, title: 'نمای کلی و تحلیل' },
  accounting: { permission: 'accounting.view', render: renderAccountingView, title: 'حسابداری' },
  tools: { permission: 'today.view', render: renderToolsView, title: 'ابزارها و امنیت' },
});

let currentRoute = 'today';
let urgentBannerDismissed = false;

const ctx = {
  store,
  toast: showToast,
  navigate,
  actions: {
    openOrderForm: (id, opts) => openOrderFormModal(ctx, id, opts),
    openOrderDetail: (id) => openOrderDetailModal(ctx, id),
    openOrdersFiltered: (preset) => {
      applyOrdersFilterFromOverview(preset || {});
      navigate('orders');
    },
    openOrderFinancial: (id) => openOrderFinancialModal(ctx, id),
    openMessageCenter: (opts) => openMessageCenterModal(ctx, opts),
    openBarcodeQueue: () => openBarcodeQueueModal(ctx),
    openLinkOrdersModal: () => openLinkOrdersModal(ctx),
    openExcelImport: () => openExcelImportModal(ctx),
    openCallForm: (preset) => openCallFormModal(ctx, preset),
    openCustomerProfile: (phone) => openCustomerProfileModal(ctx, phone),
    openCrmQueueBucket: (bucket) => {
      setCrmInitialState('calls', bucket || 'all');
      navigate('crm');
    },
    openCrmImportTab: () => {
      setCrmInitialState('import', 'all');
      navigate('crm');
    },
    openReceiptImport: () => openReceiptImportModal(ctx),
    openTeamChat: () => openTeamChatModal(ctx, 'channels'),
    openTeamTasks: () => openTeamChatModal(ctx, 'tasks'),
    openBulkMessaging: (seg) => openBulkMessagingModal(seg),
    openSupportChat: () => openSupportChatModal(ctx),
    openAiBot: (tab) => {
      setAiInitialTab(tab || 'chat');
      navigate('aibot');
    },
    refreshConnectionBadge,
    applyShellPreferences,
  },
};

function applyTheme() {
  const theme = store.getState().settings.theme || 'light';
  document.documentElement.dataset.theme = theme;
}

function applyShellPreferences() {
  const state = store.getState();
  const dial = state.settings.dial || { enabled: true, side: 'left' };
  const wrap = document.getElementById('quick-dial-wrap');
  if (wrap) {
    wrap.hidden = dial.enabled === false;
    wrap.classList.toggle('quick-dial-right', dial.side === 'right');
  }
  renderUrgentBanner();
}

function renderUrgentBanner() {
  const el = document.getElementById('urgent-banner');
  if (!el) return;
  const state = store.getState();
  const cfg = state.settings.alerts || { enabled: true, showUnshipped: true, showMissed: true, showBirthdays: true };
  if (!cfg.enabled || urgentBannerDismissed) {
    el.hidden = true;
    return;
  }

  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshipped = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing').length;
  const profiles = buildAllCustomerProfiles(state);
  const queueBuckets = buildDailyCallQueue(profiles);
  const missed = state.calls.filter((c) => c.missed && !c.followUpDone).length + queueBuckets.pbx_missed.length;
  const bdays = profiles.filter((p) => p.daysToBirthday !== null && p.daysToBirthday <= 3).length;

  const chips = [];
  if (cfg.showUnshipped && unshipped > 0) {
    chips.push(`<button type="button" class="pill pill-warn" data-urg-go="packing">📦 ${faNumber(unshipped)} سفارش ارسال‌نشده</button>`);
  }
  if (cfg.showMissed && missed > 0) {
    chips.push(`<button type="button" class="pill pill-bad" data-urg-queue="pbx_missed">📵 ${faNumber(missed)} تماس از دست رفته</button>`);
  }
  if (cfg.showBirthdays && bdays > 0) {
    chips.push(`<button type="button" class="pill pill-gold" data-urg-queue="birthday">🎂 ${faNumber(bdays)} تولد نزدیک</button>`);
  }

  if (!chips.length) {
    el.hidden = true;
    return;
  }

  el.hidden = false;
  el.innerHTML = `
    <div class="toolbar urgent-chips">
      <strong>🔔</strong>
      ${chips.join('')}
    </div>
    <button type="button" class="btn btn-sm" id="urg-dismiss" aria-label="بستن یادآور">بستن ✕</button>
  `;

  el.querySelectorAll('[data-urg-go]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.urgGo));
  });
  el.querySelectorAll('[data-urg-queue]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.actions.openCrmQueueBucket(btn.dataset.urgQueue));
  });
  el.querySelector('#urg-dismiss')?.addEventListener('click', () => {
    urgentBannerDismissed = true;
    el.hidden = true;
  });
}

function updateHeaderAndBadges() {
  const state = store.getState();
  const role = store.getRoleState();

  const dateEl = document.getElementById('brand-date');
  if (dateEl) dateEl.textContent = todayLongPersian();

  const roleEl = document.getElementById('footer-role-pill');
  if (roleEl) roleEl.textContent = `نقش فعال: ${role.label}`;

  const activeOrders = state.orders.filter((o) => !o.archived);
  const unshippedCount = activeOrders.filter((o) => o.status === 'pending' || o.status === 'packing').length;
  const profiles = buildAllCustomerProfiles(state);
  const queueBuckets = buildDailyCallQueue(profiles);
  const queueCount = Object.values(queueBuckets).reduce((acc, list) => acc + list.length, 0);
  const newLinks = state.linkOrders.filter((l) => l.status === 'new').length;
  const openTasks = (state.teamChat?.tasks || []).filter((t) => !t.done).length;
  const openSupport = (state.supportChat?.threads || []).filter((t) => !t.resolved).length;

  const ordCountEl = document.getElementById('nav-count-orders');
  if (ordCountEl) ordCountEl.textContent = faNumber(activeOrders.length);

  const packCountEl = document.getElementById('nav-count-packing');
  if (packCountEl) packCountEl.textContent = faNumber(unshippedCount);

  const crmCountEl = document.getElementById('nav-count-crm');
  if (crmCountEl) {
    crmCountEl.textContent = faNumber(queueCount);
    crmCountEl.hidden = queueCount === 0;
  }

  const aiCountEl = document.getElementById('nav-count-aibot');
  if (aiCountEl) {
    const qSnap = getQuotaSnapshot(state);
    aiCountEl.textContent = faNumber(qSnap.remainingToday);
    aiCountEl.hidden = !state.aiBot?.enabled;
  }

  const linkBadge = document.getElementById('link-orders-badge');
  if (linkBadge) {
    linkBadge.textContent = faNumber(newLinks);
    linkBadge.hidden = newLinks === 0;
  }

  const chatBadge = document.getElementById('chat-unread-badge');
  if (chatBadge) {
    chatBadge.textContent = faNumber(openTasks);
    chatBadge.hidden = openTasks === 0;
  }

  const supBadge = document.getElementById('support-unread-badge');
  if (supBadge) {
    supBadge.textContent = faNumber(openSupport);
    supBadge.hidden = openSupport === 0;
  }

  // اعمال نمایش دکمه‌های ناوبری بر اساس نقش کاربری
  document.querySelectorAll('[data-route]').forEach((btn) => {
    const routeKey = btn.dataset.route;
    const def = ROUTES[routeKey];
    if (!def) return;
    const allowed = hasPermission(role, def.permission);
    btn.hidden = !allowed;
    btn.classList.toggle('active', routeKey === currentRoute);
  });
}

async function refreshConnectionBadge() {
  const dot = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  if (!dot || !label) return;
  const adapter = getActiveAdapter();
  const status = await adapter.healthCheck();
  dot.className = `conn-dot ${status.ok ? '' : 'warn'}`;
  label.textContent = status.ok ? adapter.name : 'نیاز به اتصال / ورود';
}

function navigate(routeKey) {
  const def = ROUTES[routeKey] || ROUTES.today;
  const role = store.getRoleState();
  if (!hasPermission(role, def.permission)) {
    showToast('سطح دسترسی فعلی اجازه مشاهده این بخش را ندارد.', 'warn');
    return;
  }
  currentRoute = routeKey;
  renderCurrentView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderCurrentView() {
  applyTheme();
  applyShellPreferences();
  updateHeaderAndBadges();
  const root = document.getElementById('view-root');
  if (!root) return;
  const def = ROUTES[currentRoute] || ROUTES.today;
  def.render(root, ctx);
}

function openMobileMoreSheet() {
  const role = store.getRoleState();
  const extraRoutes = ['packing', 'parcels', 'customers', 'crm', 'analytics', 'accounting', 'tools'].filter((r) =>
    hasPermission(role, ROUTES[r].permission)
  );
  openDialog({
    title: 'سایر بخش‌های سامانه',
    html: `<div class="bar-list">
      ${extraRoutes
        .map((r) => `<button type="button" class="btn" data-more-go="${esc(r)}">${esc(ROUTES[r].title)}</button>`)
        .join('')}
      <button type="button" class="btn" data-more-click="btn-link-orders">🔗 سفارش‌های لینک آنلاین</button>
      <button type="button" class="btn" data-more-click="btn-theme-toggle">🌓 پوسته روشن / تاریک</button>
    </div>`,
    onMount(body, close) {
      body.querySelectorAll('[data-more-click]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          document.getElementById(btn.dataset.moreClick)?.click();
        });
      });
      body.querySelectorAll('[data-more-go]').forEach((btn) => {
        btn.addEventListener('click', () => {
          close();
          navigate(btn.dataset.moreGo);
        });
      });
    },
  });
}

function bindGlobalEvents() {
  // Navigation
  document.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  document.getElementById('bnav-more-btn')?.addEventListener('click', openMobileMoreSheet);
  document.getElementById('btn-quick-new-order')?.addEventListener('click', () => ctx.actions.openOrderForm());
  document.getElementById('btn-team-chat')?.addEventListener('click', () => ctx.actions.openTeamChat());
  document.getElementById('btn-support-chat')?.addEventListener('click', () => ctx.actions.openSupportChat());
  document.getElementById('btn-link-orders')?.addEventListener('click', () => ctx.actions.openLinkOrdersModal());
  document.getElementById('conn-status-btn')?.addEventListener('click', () => navigate('tools'));

  document.getElementById('btn-theme-toggle')?.addEventListener('click', () => {
    store.update((s) => {
      s.settings.theme = s.settings.theme === 'dark' ? 'light' : 'dark';
    });
  });

  // Dialog close
  document.getElementById('dialog-close-btn')?.addEventListener('click', closeDialog);
  const dialog = document.getElementById('app-dialog');
  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog();
  });

  // Quick Dial FAB
  const fab = document.getElementById('quick-dial-fab');
  const menu = document.getElementById('quick-dial-menu');
  fab?.addEventListener('click', () => {
    const nextHidden = !menu.hidden;
    menu.hidden = nextHidden;
    fab.setAttribute('aria-expanded', String(!nextHidden));
  });

  menu?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dial]');
    if (!btn) return;
    menu.hidden = true;
    fab?.setAttribute('aria-expanded', 'false');
    const act = btn.dataset.dial;
    if (act === 'new-order') ctx.actions.openOrderForm();
    else if (act === 'import-excel') ctx.actions.openExcelImport();
    else if (act === 'new-call') ctx.actions.openCallForm();
    else if (act === 'import-receipt') ctx.actions.openReceiptImport();
    else if (act === 'bulk-msg') ctx.actions.openBulkMessaging();
    else if (act === 'support-chat') ctx.actions.openSupportChat();
    else if (act === 'ai-bot') ctx.actions.openAiBot('chat');
    else if (act === 'team-chat') ctx.actions.openTeamChat();
  });
}

async function autoDetectDockerServer() {
  try {
    const host = window.location.hostname || '';
    if (!host || host === 'appassets.androidplatform.net' || host.endsWith('.github.io')) return;
    const state = store.getState();
    if (state.settings.backendMode === 'rest') return;
    const res = await fetch('/api/v1/health', { cache: 'no-store' });
    if (!res.ok) return;
    const json = await res.json();
    if (json && json.ok) {
      store.update((s) => {
        s.settings.backendMode = 'rest';
        s.settings.domesticBaseUrl = '/api/v1';
      });
      refreshConnectionBadge();
    }
  } catch {
    // Offline or static host — keep local mode silently
  }
}

function bootstrap() {
  bindGlobalEvents();
  const handleStateChange = () => {
    renderCurrentView();
    refreshOpenCustomerProfile(ctx);
  };
  store.subscribe(handleStateChange);
  crmRepo.subscribe(handleStateChange);
  accRepo.subscribe(handleStateChange);
  ordersMetaRepo.subscribe(handleStateChange);
  renderCurrentView();
  refreshConnectionBadge();
  autoDetectDockerServer();
  // ذخیره خودکار اسنپ‌شات روزانه و پاک‌سازی عکس‌های بالای ۹۰ روز در پس‌زمینه
  store.saveSnapshot().catch(() => {});
  purgeExpiredOrderPhotos().catch(() => {});
}

bootstrap();
