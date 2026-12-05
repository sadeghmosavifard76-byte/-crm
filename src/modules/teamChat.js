/**
 * ماژول «چت تیمی، گفتگوی خصوصی همکاران و وظایف روزانه/هفتگی»
 *
 * شامل ۳ بخش:
 * 1. کانال‌های کاری تیم (عمومی، سفارش‌ها، پشتیبانی)
 * 2. چت خصوصی با همکاران (DM)
 * 3. چک‌لیست وظایف روزانه و هفتگی تیم (✅)
 */

import { esc, cleanText, uid } from '../core/security.js';
import { faNumber } from '../core/jalali.js';
import { playNotificationChime } from '../ui/jalaliPicker.js';
import { openDialog, showToast } from '../ui/feedback.js';

let activeTab = 'channels'; // 'channels' | 'dms' | 'tasks'
let activeChannelId = 'ch_orders';
let activePeer = '';
let taskScopeFilter = 'all'; // 'all' | 'daily' | 'weekly'

function openTeamChatModal(ctx, initialTab = '') {
  if (initialTab) activeTab = initialTab;

  const render = () => {
    const state = ctx.store.getState();
    const { channels, messages, dms = [], tasks = [] } = state.teamChat;
    const me = state.settings.operatorName || 'کاربر';
    const colleagues = Array.from(
      new Set([...(state.lists.sellers || []), ...(state.users || []).map((u) => u.name)])
    ).filter((n) => n && n !== me);

    if (!channels.some((c) => c.id === activeChannelId) && channels[0]) {
      activeChannelId = channels[0].id;
    }
    if (!activePeer && colleagues[0]) {
      activePeer = colleagues[0];
    }

    const openTasksCount = tasks.filter((t) => !t.done).length;

    let bodyHtml = '';
    if (activeTab === 'channels') {
      const feed = messages.filter((m) => m.channelId === activeChannelId);
      bodyHtml = `
        <div class="chat-layout">
          <aside class="chat-sidebar">
            ${channels
              .map(
                (ch) => `<button type="button" class="btn btn-sm justify-start ${ch.id === activeChannelId ? 'btn-primary' : ''}" data-tc-ch="${esc(ch.id)}">
                  ${esc(ch.icon)} ${esc(ch.name)}
                </button>`
              )
              .join('')}
          </aside>
          <div class="view-container gap-sm">
            <div class="chat-feed" id="tc-feed">
              ${
                feed.length
                  ? feed
                      .map((m) => {
                        const mine = m.sender === me;
                        const time = new Date(m.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
                        return `<div class="chat-bubble ${mine ? 'mine' : ''}">
                          <div class="small chat-meta"><strong>${esc(m.sender)}</strong> · ${esc(time)}</div>
                          <div>${esc(m.body)}</div>
                        </div>`;
                      })
                      .join('')
                  : '<p class="muted small">پیامی در این کانال ثبت نشده است.</p>'
              }
            </div>
            <form id="tc-form" class="toolbar">
              <input class="input flex-1" id="tc-input" placeholder="پیام خود را برای تیم بنویسید..." autocomplete="off" />
              <button type="submit" class="btn btn-primary btn-sm">ارسال</button>
            </form>
          </div>
        </div>
      `;
    } else if (activeTab === 'dms') {
      const dmFeed = dms.filter((m) => m.peer === activePeer);
      bodyHtml = `
        <div class="chat-layout">
          <aside class="chat-sidebar">
            ${
              colleagues.length
                ? colleagues
                    .map(
                      (peer) => `<button type="button" class="btn btn-sm justify-start ${peer === activePeer ? 'btn-primary' : ''}" data-tc-peer="${esc(peer)}">
                        👤 ${esc(peer)}
                      </button>`
                    )
                    .join('')
                : '<p class="muted small">همکاری ثبت نشده است.</p>'
            }
          </aside>
          <div class="view-container gap-sm">
            <div class="chat-feed" id="tc-feed">
              ${
                dmFeed.length
                  ? dmFeed
                      .map((m) => {
                        const mine = m.sender === me;
                        const time = new Date(m.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
                        return `<div class="chat-bubble ${mine ? 'mine' : ''}">
                          <div class="small chat-meta"><strong>${esc(m.sender)}</strong> · ${esc(time)}</div>
                          <div>${esc(m.body)}</div>
                        </div>`;
                      })
                      .join('')
                  : `<p class="muted small">گفتگوی خصوصی با «${esc(activePeer || 'همکار')}» هنوز پیامی ندارد.</p>`
              }
            </div>
            <form id="tc-dm-form" class="toolbar">
              <input class="input flex-1" id="tc-dm-input" placeholder="پیام خصوصی به ${esc(activePeer || 'همکار')}..." autocomplete="off" />
              <button type="submit" class="btn btn-primary btn-sm">ارسال</button>
            </form>
          </div>
        </div>
      `;
    } else {
      const visibleTasks = tasks.filter((t) => (taskScopeFilter === 'all' ? true : t.scope === taskScopeFilter));
      bodyHtml = `
        <div class="stack">
          <div class="toolbar justify-between">
            <div class="chip-bar">
              <button type="button" class="chip ${taskScopeFilter === 'all' ? 'active' : ''}" data-tsk-scope="all">همه (${faNumber(tasks.length)})</button>
              <button type="button" class="chip ${taskScopeFilter === 'daily' ? 'active' : ''}" data-tsk-scope="daily">روزانه</button>
              <button type="button" class="chip ${taskScopeFilter === 'weekly' ? 'active' : ''}" data-tsk-scope="weekly">هفتگی</button>
            </div>
            <span class="pill pill-warn">انجام‌نشده: ${faNumber(openTasksCount)}</span>
          </div>

          <form id="tc-task-form" class="toolbar">
            <input class="input flex-1" id="tc-task-title" placeholder="عنوان وظیفه جدید..." required />
            <select class="select" id="tc-task-scope">
              <option value="daily">روزانه</option>
              <option value="weekly">هفتگی</option>
            </select>
            <select class="select" id="tc-task-assignee">
              <option value="${esc(me)}">${esc(me)}</option>
              ${colleagues.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-primary btn-sm">＋ افزودن</button>
          </form>

          <div class="scroll-y-md stack">
            ${
              visibleTasks.length
                ? visibleTasks
                    .map(
                      (t) => `
                  <div class="order-card">
                    <div class="order-card-top">
                      <label class="small ${t.done ? 'muted task-done' : 'fw-bold'}">
                        <input type="checkbox" data-tsk-toggle="${esc(t.id)}" ${t.done ? 'checked' : ''} />
                        ${esc(t.title)}
                      </label>
                      <div class="toolbar">
                        <span class="pill ${t.scope === 'daily' ? 'pill-info' : 'pill-gold'}">${t.scope === 'daily' ? 'روزانه' : 'هفتگی'}</span>
                        <span class="pill pill-muted">${esc(t.assignee || 'تیم')}</span>
                        <button type="button" class="btn btn-sm btn-danger" data-tsk-del="${esc(t.id)}" aria-label="حذف وظیفه">✕</button>
                      </div>
                    </div>
                  </div>`
                    )
                    .join('')
                : '<p class="muted small">وظیفه‌ای در این بخش ثبت نشده است.</p>'
            }
          </div>
        </div>
      `;
    }

    openDialog({
      title: '💬 ارتباط تیمی و چک‌لیست وظایف',
      html: `
        <div class="stack">
          <div class="chip-bar">
            <button type="button" class="chip ${activeTab === 'channels' ? 'active' : ''}" data-tc-tab="channels">💬 کانال‌ها</button>
            <button type="button" class="chip ${activeTab === 'dms' ? 'active' : ''}" data-tc-tab="dms">🔒 چت خصوصی همکاران</button>
            <button type="button" class="chip ${activeTab === 'tasks' ? 'active' : ''}" data-tc-tab="tasks">✅ وظایف روزانه و هفتگی (${faNumber(openTasksCount)})</button>
          </div>
          ${bodyHtml}
        </div>
      `,
      onMount(body) {
        const feedEl = body.querySelector('#tc-feed');
        if (feedEl) feedEl.scrollTop = feedEl.scrollHeight;

        body.querySelectorAll('[data-tc-tab]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeTab = btn.dataset.tcTab;
            render();
          });
        });

        body.querySelectorAll('[data-tc-ch]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activeChannelId = btn.dataset.tcCh;
            render();
          });
        });

        body.querySelectorAll('[data-tc-peer]').forEach((btn) => {
          btn.addEventListener('click', () => {
            activePeer = btn.dataset.tcPeer;
            render();
          });
        });

        body.querySelector('#tc-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const input = body.querySelector('#tc-input');
          const text = cleanText(input.value, 500);
          if (!text) return;
          ctx.store.update((s) => {
            s.teamChat.messages.push({
              id: uid('msg'),
              channelId: activeChannelId,
              sender: me,
              body: text,
              createdAt: Date.now(),
            });
          });
          if (state.settings.alerts?.sound !== false) playNotificationChime('chat');
          render();
        });

        body.querySelector('#tc-dm-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const input = body.querySelector('#tc-dm-input');
          const text = cleanText(input.value, 500);
          if (!text || !activePeer) return;
          ctx.store.update((s) => {
            if (!Array.isArray(s.teamChat.dms)) s.teamChat.dms = [];
            s.teamChat.dms.push({
              id: uid('dm'),
              peer: activePeer,
              sender: me,
              body: text,
              createdAt: Date.now(),
            });
          });
          if (state.settings.alerts?.sound !== false) playNotificationChime('chat');
          render();
        });

        body.querySelectorAll('[data-tsk-scope]').forEach((btn) => {
          btn.addEventListener('click', () => {
            taskScopeFilter = btn.dataset.tskScope;
            render();
          });
        });

        body.querySelector('#tc-task-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const title = cleanText(body.querySelector('#tc-task-title')?.value, 160);
          if (!title) return;
          const scope = body.querySelector('#tc-task-scope')?.value || 'daily';
          const assignee = body.querySelector('#tc-task-assignee')?.value || me;
          ctx.store.update((s) => {
            if (!Array.isArray(s.teamChat.tasks)) s.teamChat.tasks = [];
            s.teamChat.tasks.unshift({
              id: uid('tsk'),
              title,
              scope,
              assignee,
              done: false,
              createdAt: Date.now(),
            });
          }, `ثبت وظیفه تیمی: ${title}`);
          showToast('وظیفه جدید ثبت شد.', 'ok');
          render();
        });

        body.querySelectorAll('[data-tsk-toggle]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const id = chk.dataset.tskToggle;
            ctx.store.update((s) => {
              const t = (s.teamChat.tasks || []).find((x) => x.id === id);
              if (t) t.done = chk.checked;
            });
            render();
          });
        });

        body.querySelectorAll('[data-tsk-del]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.tskDel;
            ctx.store.update((s) => {
              s.teamChat.tasks = (s.teamChat.tasks || []).filter((x) => x.id !== id);
            });
            render();
          });
        });
      },
    });
  };

  render();
}

export {
  openTeamChatModal,
};
