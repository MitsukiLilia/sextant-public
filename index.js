// 装配层：酒馆上下文、悬浮按钮、事件。业务全在 core/ ui/ apps/ 里。
//
// 两条铁律（任务书 §1）：
// 1. 生成只走酒馆自己的 generateQuietPrompt，不自己拼上下文，没有任何「读取范围」设置。
// 2. 不碰主聊天：不向主聊天注入内容、不注册常驻的扩展提示词、不改聊天消息、不调用 saveMetadata、不写 chatMetadata。
//    这个插件早期因为写 chatMetadata 清空过一个长聊天，所以这里连 chatMetadata 都不 import。
import {
    eventSource,
    event_types,
    generateQuietPrompt,
    getCurrentChatId,
    getRequestHeaders,
} from '../../../../script.js';
import { createStore } from './core/store.js';
import { createGenerator } from './core/generate.js';
import { createShell } from './ui/shell.js';
import { ICON_FAB } from './ui/icons.js';
import { T } from './ui/strings.js';

export const VERSION = '2.2.1';
// 自报家门：排查「更新了却在跑旧码」时，让实际加载的这份代码自己在控制台亮明版本。
console.info(`[Sextant] v${VERSION} 已加载`);

const POS_KEY = 'pd_button_position';

function main() {
    // 注意：不持有 getContext() 的快照：characterId、chatId 等是取值瞬间的标量，
    // 扩展加载时往往还没选卡，快照会把 undefined 冻结进来。用代理，每次属性访问都现取。
    const ctx = new Proxy({}, { get: (_, prop) => SillyTavern.getContext()[prop] });

    const env = {
        getNames: () => ({ user: ctx.name1 || '用户', char: ctx.name2 || '写手' }),
        getAvatarUrl: () => {
            try {
                const file = ctx.characters?.[ctx.characterId]?.avatar;
                return file ? ctx.getThumbnailUrl('avatar', file) : '';
            } catch { return ''; }
        },
    };

    const store = createStore({ getRequestHeaders, legacyStorage: window.localStorage });
    const generator = createGenerator({
        generateQuietPrompt,
        getChatId: () => getCurrentChatId() || null,
        isOffline: () => { try { return ctx.onlineStatus === 'no_connection'; } catch { return false; } },
    });
    const fab = createFab(() => shell.toggle());
    const shell = createShell({ ctx, env, store, generator, hooks: { onOpen: () => fab.setDot(false) } });

    // 生成完成时面板是收起的，悬浮按钮上亮一个小圆点；打开后消失。
    generator.onSettled((_appId, result) => {
        if (!shell.isOpen() && !result?.discarded && !result?.skipped) fab.setDot(true);
    });

    let currentChat;
    const syncChat = () => {
        const id = getCurrentChatId() || null;
        if (id === currentChat) return;
        currentChat = id;
        shell.setChat(id).catch(err => console.error('[Sextant] 切换聊天出错', err));
    };
    eventSource.on(event_types.CHAT_CHANGED, syncChat);
    // 插件加载时聊天可能已经开着，CHAT_CHANGED 早已过去，启动时自己补查一次。
    syncChat();

    // 试衣间（test/harness.html）取内部句柄用；酒馆里这个全局不存在，这一行什么也不做
    if (globalThis.__PD_TEST__) globalThis.__PD_TEST__.handles = { shell, store, generator, fab };

    // 页面隐藏、关闭时立即落盘
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') store.flush(); });
    window.addEventListener('pagehide', () => { store.flush(); });
}

// ── 悬浮按钮：可拖动、记住位置、生成完成时亮小圆点 ──

function loadPos() { try { return JSON.parse(localStorage.getItem(POS_KEY)); } catch { return null; } }
function savePos(x, y) { try { localStorage.setItem(POS_KEY, JSON.stringify({ x, y })); } catch { /* 存不下就算了，下次回默认位置 */ } }
function clampPos(x, y, s = 44) {
    return { x: Math.max(0, Math.min(x, window.innerWidth - s)), y: Math.max(0, Math.min(y, window.innerHeight - s)) };
}

function createFab(onToggle) {
    let btn = document.getElementById('pd-toggle-btn');
    if (!btn) {
        btn = document.createElement('button');
        btn.id = 'pd-toggle-btn';
        btn.type = 'button';
        btn.title = T.fabTitle;
        btn.setAttribute('aria-label', T.fabTitle);
        btn.innerHTML = `${ICON_FAB}<span class="pd-fab-dot" hidden></span>`;
        document.body.appendChild(btn);
    }
    const saved = loadPos();
    const def = { x: Math.max(0, window.innerWidth - 64), y: Math.max(0, Math.floor(window.innerHeight / 2) - 22) };
    const pos = saved ? clampPos(saved.x, saved.y) : def;
    btn.style.left = `${pos.x}px`; btn.style.top = `${pos.y}px`;

    let drag = null, wasDragged = false;
    btn.addEventListener('pointerdown', e => {
        const r = btn.getBoundingClientRect();
        drag = { sx: e.clientX, sy: e.clientY, sl: r.left, st: r.top };
        wasDragged = false;
        try { btn.setPointerCapture(e.pointerId); } catch { /* 个别浏览器不支持就用 move 事件兜底 */ }
        e.preventDefault();
    });
    btn.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) wasDragged = true;
        const p = clampPos(drag.sl + dx, drag.st + dy);
        btn.style.left = `${p.x}px`; btn.style.top = `${p.y}px`;
    });
    const end = () => {
        if (!drag) return;
        drag = null;
        const r = btn.getBoundingClientRect();
        if (wasDragged) savePos(r.left, r.top);
    };
    btn.addEventListener('pointerup', end);
    // 手机上系统手势（返回、下拉通知栏、来电）会以 cancel 收场，不发 up；漏了它按钮会一直处于拖动中
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('click', () => {
        if (wasDragged) { wasDragged = false; return; }
        onToggle();
    });
    window.addEventListener('resize', () => {
        const r = btn.getBoundingClientRect(); const p = clampPos(r.left, r.top);
        btn.style.left = `${p.x}px`; btn.style.top = `${p.y}px`;
    });

    return {
        setDot(on) { const d = btn.querySelector('.pd-fab-dot'); if (d) d.hidden = !on; btn.classList.toggle('has-dot', !!on); },
    };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
else main();
