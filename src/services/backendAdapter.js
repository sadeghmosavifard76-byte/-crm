/**
 * لایه اتصال به سرور یکپارچه «امپراطور چرم» (Backend Adapter — مرحله ۸)
 *
 * دو حالت استاندارد:
 * 1. LocalAdapter      : اجرای مستقل و آفلاین روی مرورگر یا اپلیکیشن اندروید (+ بکاپ IndexedDB)
 * 2. DockerRestAdapter : همگام‌سازی مشترک وب و اپلیکیشن اندروید با سرور داکر اختصاصی (/api/v1)
 *    - قفل نسخه خوش‌بینانه (rev / expectedRev)
 *    - حل خودکار تداخل 409 Conflict با دریافت، ادغام ایمن و ارسال مجدد (Exponential Backoff)
 *    - عدم بازگردانی سفارش‌های بایگانی/حذف‌شده هنگام ادغام چنددستگاهی
 */

import { sessionStore, cleanText, uid, ROLE_PRESETS } from '../core/security.js';
import { store } from '../core/store.js';
import { crmRepo } from '../core/crmEngine.js';
import { accRepo } from '../core/accountingEngine.js';
import { ordersMetaRepo } from '../core/ordersEngine.js';

// آخرین نسخه‌ای که این دستگاه با هر سرور همگام کرده؛ بعد از بستن برنامه هم می‌ماند
const REV_KEY = 'emperor_sync_rev:';
const revMemory = new Map();
function readRev(base) {
  if (revMemory.has(base)) return revMemory.get(base);
  try {
    const n = Number(globalThis.localStorage?.getItem(REV_KEY + base));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}
function writeRev(base, rev) {
  revMemory.set(base, rev);
  try {
    globalThis.localStorage?.setItem(REV_KEY + base, String(rev));
  } catch {
    // فقط در حافظه می‌ماند
  }
}

/**
 * ادغام ایمن رکوردها بر اساس شناسه و updatedAt
 * قاعده ضد بازگشت حذف/بایگانی: اگر رکوردی در هر سمت بایگانی یا soft-delete شده باشد،
 * در ادغام زنده نمی‌شود مگر آنکه یک عمل بازگردانی صریح با timestamp جدیدتر ثبت شده باشد.
 */
function mergeById(localArr = [], remoteArr = []) {
  const map = new Map();
  for (const item of remoteArr) {
    if (item && item.id) map.set(item.id, { ...item });
  }
  for (const item of localArr) {
    if (!item || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, { ...item });
      continue;
    }
    const localTime = Number(item.updatedAt || 0);
    const remoteTime = Number(prev.updatedAt || 0);
    const winner = localTime >= remoteTime ? { ...item } : { ...prev };
    // محافظت از بایگانی و حذف نرم (archive/del) در تداخل دو دستگاه
    if (prev.archived || item.archived) {
      const restoredExplicitly =
        (item.restoredAt && item.restoredAt > Math.max(prev.archivedAt || 0, remoteTime)) ||
        (prev.restoredAt && prev.restoredAt > Math.max(item.archivedAt || 0, localTime));
      if (!restoredExplicitly) {
        winner.archived = true;
      }
    }
    if (prev.deletedAt || item.deletedAt) {
      winner.deletedAt = winner.deletedAt || prev.deletedAt || item.deletedAt;
    }
    map.set(item.id, winner);
  }
  return Array.from(map.values());
}

function splitPayload(state) {
  return {
    publicPart: {
      schemaVersion: state.schemaVersion,
      orders: state.orders,
      parcels: state.parcels,
      linkOrders: state.linkOrders,
      lists: state.lists,
      templates: state.templates,
      ordersMeta: ordersMetaRepo.exportSnapshot(),
    },
    privatePart: {
      customers: state.customers,
      calls: state.calls,
      expenses: state.expenses,
      accountingSettings: state.accountingSettings,
      teamChat: state.teamChat,
      supportChat: state.supportChat,
      auditLog: state.auditLog,
      crmData: crmRepo.exportSnapshot(),
      accData: accRepo.exportSnapshot(),
    },
  };
}

function normalizeApiBase(rawUrl) {
  const clean = String(rawUrl || '/api/v1').trim().replace(/\/+$/, '');
  if (!clean || clean === '/') return '/api/v1';
  if (clean.startsWith('/')) return clean;
  if (clean.endsWith('/api/v1')) return clean;
  return `${clean}/api/v1`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class LocalAdapter {
  name = 'حالت محلی (آفلاین)';
  async healthCheck() {
    return { ok: true, mode: 'local', message: 'ذخیره‌سازی محلی + بکاپ IndexedDB فعال است' };
  }
  async login() {
    return { ok: true, user: { email: 'local@device', role: 'admin' } };
  }
  async pull() {
    return { ok: true, merged: false, message: 'داده‌ها به‌صورت محلی روی همین دستگاه ذخیره می‌شوند.' };
  }
  async push() {
    await store.saveSnapshot();
    return { ok: true, message: 'اسنپ‌شات محلی با موفقیت ثبت شد.' };
  }

  async listMembers() {
    return { ok: true, members: [...(store.getState().users || [])] };
  }

  async createMember({ name, email = '', roleKey = 'operator', canViewPrivate = false, sections, permissions } = {}) {
    const cleanName = cleanText(name, 60);
    if (!cleanName) throw new Error('نام همکار الزامی است.');
    const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.operator;
    const finalSections = Array.isArray(sections)
      ? sections
      : Array.from(new Set([...(preset.sections || ['o', 'v2', 'w1']), ...(canViewPrivate ? ['priv'] : [])]));
    const finalPerms = Array.isArray(permissions) ? permissions : [...(preset.permissions || [])];
    const member = {
      id: uid('usr'),
      name: cleanName,
      email: cleanText(email, 120).toLowerCase(),
      roleKey,
      canViewPrivate: Boolean(canViewPrivate || finalSections.includes('priv')),
      sections: finalSections,
      permissions: finalPerms,
      active: true,
    };
    store.update((s) => {
      if (!Array.isArray(s.users)) s.users = [];
      s.users.push(member);
      if (!s.lists.sellers.includes(cleanName)) s.lists.sellers.push(cleanName);
    }, `افزودن همکار جدید: ${cleanName}`);
    return { ok: true, member };
  }

  async updateMemberRole(id, { roleKey, email, canViewPrivate, sections, permissions } = {}) {
    let updated = null;
    store.update((s) => {
      const target = (s.users || []).find((x) => x.id === id);
      if (!target) return;
      if (roleKey !== undefined) target.roleKey = roleKey;
      if (email !== undefined) target.email = cleanText(email, 120).toLowerCase();
      if (Array.isArray(sections)) target.sections = sections;
      if (Array.isArray(permissions)) target.permissions = permissions;
      if (canViewPrivate !== undefined) {
        target.canViewPrivate = Boolean(canViewPrivate);
        const secSet = new Set(Array.isArray(target.sections) ? target.sections : ROLE_PRESETS[target.roleKey]?.sections || ['o', 'v2', 'w1']);
        if (target.canViewPrivate) secSet.add('priv');
        else secSet.delete('priv');
        target.sections = Array.from(secSet);
      }
      updated = { ...target };
    }, `به‌روزرسانی نقش و مجوزهای همکار (${id})`);
    if (!updated) throw new Error('همکار مورد نظر یافت نشد.');
    return { ok: true, member: updated };
  }

  async toggleMemberActive(id, active) {
    let updated = null;
    store.update((s) => {
      const target = (s.users || []).find((x) => x.id === id);
      if (!target) return;
      target.active = active !== undefined ? Boolean(active) : target.active === false;
      updated = { ...target };
    }, `تغییر وضعیت فعال/غیرفعال همکار (${id})`);
    if (!updated) throw new Error('همکار مورد نظر یافت نشد.');
    return { ok: true, member: updated };
  }

  async deleteMember(id) {
    let removedName = '';
    store.update((s) => {
      const target = (s.users || []).find((x) => x.id === id);
      if (target) removedName = target.name || id;
      s.users = (s.users || []).filter((x) => x.id !== id);
    }, `حذف عضو تیم: ${removedName || id}`);
    return { ok: true, id };
  }
}

/**
 * آداپتور سرور داکر اختصاصی امپراطور چرم (REST API v1)
 * - GET  /api/v1/health
 * - POST /api/v1/auth/login       -> { accessToken, expiresIn, user }
 * - GET  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev }
 * - PUT  /api/v1/sync/snapshot    -> { publicPart, privatePart, rev } (409 on rev conflict)
 * - GET  /api/v1/link-orders      -> { linkOrders }
 * - POST /api/v1/backups          -> { ok, file } (Admin only)
 */
class DockerRestAdapter {
  name = 'سرور داکر امپراطور چرم';
  constructor(baseUrl) {
    this.baseUrl = normalizeApiBase(baseUrl);
  }

  #assertConfig() {
    if (!this.baseUrl) {
      throw new Error('آدرس سرور داکر در تنظیمات وارد نشده است (مثلاً /api/v1 یا https://domain.ir/api/v1).');
    }
    if (this.baseUrl.startsWith('/')) return;
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('آدرس سرور باید با https:// یا http:// شروع شود.');
    }
  }

  async #request(path, options = {}) {
    this.#assertConfig();
    const token = sessionStore.getToken();
    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'EmperorLeatherApp',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const err = new Error(json?.error || json?.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.code = json?.code || '';
        err.serverRev = json?.serverRev;
        throw err;
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck() {
    try {
      this.#assertConfig();
      await this.#request('/health');
      return { ok: true, mode: 'rest', message: 'متصل به سرور داکر امپراطور چرم' };
    } catch (err) {
      return { ok: false, mode: 'rest', message: err.message };
    }
  }

  async login(email, password) {
    const data = await this.#request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    sessionStore.set({
      accessToken: data.accessToken,
      user: data.user,
      expiresIn: data.expiresIn || 3600,
    });
    return { ok: true, user: data.user };
  }

  async pull() {
    const data = await this.#request('/sync/snapshot');
    const syncedBefore = readRev(this.baseUrl) !== null;
    if (data?.publicPart?.ordersMeta) {
      ordersMetaRepo.importSnapshot(data.publicPart.ordersMeta, { merge: true });
    }
    store.update((s) => {
      if (Array.isArray(data?.publicPart?.orders)) s.orders = mergeById(s.orders, data.publicPart.orders);
      if (Array.isArray(data?.publicPart?.parcels)) s.parcels = mergeById(s.parcels, data.publicPart.parcels);
      if (Array.isArray(data?.publicPart?.linkOrders)) s.linkOrders = mergeById(s.linkOrders, data.publicPart.linkOrders);
      if (Array.isArray(data?.privatePart?.customers)) s.customers = mergeById(s.customers, data.privatePart.customers);
      if (Array.isArray(data?.privatePart?.calls)) s.calls = mergeById(s.calls, data.privatePart.calls);
      if (Array.isArray(data?.privatePart?.expenses)) s.expenses = mergeById(s.expenses, data.privatePart.expenses);
    }, 'همگام‌سازی دریافت از سرور داکر');
    if (data?.privatePart?.crmData) {
      crmRepo.importSnapshot(data.privatePart.crmData);
    }
    if (data?.privatePart?.accData) {
      accRepo.importSnapshot(data.privatePart.accData, { keepLocal: syncedBefore });
    }
    // فقط پس از ادغام موفق ثبت می‌شود
    if (Number.isInteger(data?.rev)) {
      writeRev(this.baseUrl, data.rev);
    }
    return { ok: true, merged: true, rev: readRev(this.baseUrl), message: 'تمام داده‌ها، سفارش‌ها، CRM و حسابداری از سرور داکر دریافت و ادغام شد.' };
  }

  async push(maxRetries = 3) {
    let attempt = 0;
    while (attempt < maxRetries) {
      attempt += 1;
      const state = store.getState();
      const knownRev = readRev(this.baseUrl);
      const payload = {
        ...splitPayload(state),
        rev: state.rev,
        ...(knownRev !== null ? { expectedRev: knownRev } : {}),
      };
      try {
        const res = await this.#request('/sync/snapshot', {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        if (Number.isInteger(res?.rev)) {
          writeRev(this.baseUrl, res.rev);
        }
        return {
          ok: true,
          rev: res?.rev,
          resolvedConflict: attempt > 1,
          message:
            attempt > 1
              ? 'تداخل دو دستگاه به‌صورت خودکار ادغام و روی سرور داکر ذخیره شد.'
              : 'تغییرات روی سرور داکر ذخیره شد.',
        };
      } catch (err) {
        if (err.status === 409 && attempt < maxRetries) {
          // دریافت آخرین نسخه سرور، ادغام ایمن بدون بازگردانی بایگانی، و تلاش مجدد با تأخیر نمایی
          await this.pull();
          await sleep(250 * Math.pow(2, attempt - 1));
          continue;
        }
        throw err;
      }
    }
    throw new Error('تداخل همزمانی پس از چند بار تلاش برطرف نشد.');
  }

  async createServerBackup() {
    const res = await this.#request('/backups', { method: 'POST', body: '{}' });
    return { ok: true, file: res?.file, message: `بکاپ سرور ثبت شد (${res?.file || 'ok'}).` };
  }

  async listServerBackups() {
    return this.#request('/backups');
  }

  async listMembers() {
    const res = await this.#request('/members');
    const members = Array.isArray(res?.members) ? res.members : Array.isArray(res) ? res : [];
    store.update((s) => {
      s.users = members;
    }, 'دریافت فهرست اعضای تیم از سرور');
    return { ok: true, members };
  }

  async createMember(payload) {
    const res = await this.#request('/members', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const member = res?.member || res;
    if (member?.id) {
      store.update((s) => {
        if (!Array.isArray(s.users)) s.users = [];
        if (!s.users.some((u) => u.id === member.id)) s.users.push(member);
        if (member.name && !s.lists.sellers.includes(member.name)) s.lists.sellers.push(member.name);
      }, `ثبت همکار جدید روی سرور: ${member.name || ''}`);
    }
    return { ok: true, member };
  }

  async updateMemberRole(id, payload) {
    const res = await this.#request(`/members/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    const member = res?.member || res;
    store.update((s) => {
      const target = (s.users || []).find((x) => x.id === id);
      if (target) Object.assign(target, payload, member && typeof member === 'object' ? member : {});
    }, `به‌روزرسانی نقش و مجوز همکار روی سرور (${id})`);
    return { ok: true, member };
  }

  async toggleMemberActive(id, active) {
    const res = await this.#request(`/members/${encodeURIComponent(id)}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ active: Boolean(active) }),
    });
    store.update((s) => {
      const target = (s.users || []).find((x) => x.id === id);
      if (target) target.active = Boolean(active);
    }, `تغییر وضعیت فعال بودن همکار روی سرور (${id})`);
    return { ok: true, member: res?.member || { id, active: Boolean(active) } };
  }

  async deleteMember(id) {
    await this.#request(`/members/${encodeURIComponent(id)}`, { method: 'DELETE' });
    store.update((s) => {
      s.users = (s.users || []).filter((x) => x.id !== id);
    }, `حذف عضو تیم روی سرور (${id})`);
    return { ok: true, id };
  }
}

function getActiveAdapter() {
  const { settings } = store.getState();
  if (settings.backendMode === 'rest') {
    return new DockerRestAdapter(settings.domesticBaseUrl || '/api/v1');
  }
  return new LocalAdapter();
}

export {
  mergeById,
  getActiveAdapter,
};
