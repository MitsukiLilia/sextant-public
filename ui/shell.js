// 小手机外壳：开合、桌面、导航栈、提示条、对话框、事件分发。
// 桌面、导航、点击分发只读 APPS 这张注册表；加一个 app = 加一个目录 + 表里一行。
//
// app 的约定：
//   { id, label, tone('lilac'|'aqua'), icon, enabled, home, skinUrl?,   // 屏幕记录 { app, type, topicId?|itemId? }，后两者区分同类型的不同内容
//     open?(api), reset?(),
//     screens: { 类型: { render(screen, api)→html, refresh?(el, screen, api)→bool, mounted?(el, screen, api), initialScroll? } },
//     actions: { 动作名: (el, api, ev) => void },      // 对应 data-action="appId:动作名"
//     inputs?: { 名字: (el, api) => void },            // 对应 data-oninput="appId:名字"
//     keys?:   { 名字: (ev, el, api) => void } }       // 对应 data-onkey="appId:名字"
import { escapeHtml } from '../core/escape.js';
import { copyText } from '../core/markdown.js';
import { T } from './strings.js';
import { ICON_CLOSE, ICON_CHECK, ICON_CLIP, ICON_SIGNAL, ICON_WIFI, ICON_BATTERY } from './icons.js';
import { createChatApp } from '../apps/chat/app.js';
import { createTheaterApp } from '../apps/theater/app.js';
import { createNextApp } from '../apps/next/app.js';
import { createRouteApp } from '../apps/route/app.js';
import { createNotesApp, frontNotes } from '../apps/notes/app.js';

const SHELL_CSS_URL = new URL('./shell.css', import.meta.url).href;

/**
 * @param {{ctx:object, env:object, store:object, generator:object, hooks?:{onOpen?:()=>void}}} deps
 *   env: { getNames(), getAvatarUrl() }
 */
export function createShell({ ctx, env, store, generator, hooks = {} }) {
    // ── 注册表：桌面顺序即表的顺序（每行两个）。 ──
    // 还没做好的 app 可以先挂一个 { id, label, tone, icon, enabled: false } 占位：桌面上显示「即将开放」，点了只弹提示。
    const APPS = [createChatApp(), createTheaterApp(), createNextApp(), createRouteApp(), createNotesApp()];
    const appById = id => APPS.find(a => a.id === id);

    let host = null, shadow = null, root = null, phone = null, screenEl = null, toastEl = null, bannerEl = null, tagsEl = null, clockEl = null;
    let opened = false, closeTimer = null, toastTimer = null, clockTimer = null;
    let stack = [{ type: 'desktop' }];
    let lastKey = null;
    let lastUnsaved = false, lastReason = '';
    let dialog = null; // { resolve, mask }

    // ── 导航 ──
    const nav = {
        top: () => stack[stack.length - 1],
        push(screen) { stack.push(screen); render(); },
        pushMany(list) { stack.push(...list); render(); },
        replace(screen) { stack[stack.length - 1] = screen; render(); },
        back() {
            if (stack.length <= 1) { close(); return; } // 桌面再返回就是收起
            stack.pop(); render();
        },
        reset() { stack = [{ type: 'desktop' }]; lastKey = null; },
    };

    // ── 对 app 开放的服务 ──
    const api = {
        ctx, store, generator, nav,
        get shadow() { return shadow; },
        render: () => render(),
        names: () => env.getNames(),
        avatarUrl: () => env.getAvatarUrl(),
        toast: (msg, kind) => showToast(msg, kind),
        ask: opt => openDialog({ ...opt, input: true }),
        confirm: opt => openDialog({ ...opt, input: false }),
        copy: copyWithFeedback,
        download: downloadText,
    };

    // ── 提示条 ──
    function showToast(msg, kind = 'info') {
        if (!toastEl) return;
        toastEl.textContent = msg;
        toastEl.classList.toggle('error', kind === 'error');
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('show'), kind === 'error' ? 4800 : 2200);
    }

    async function copyWithFeedback(text, btn) {
        const ok = await copyText(text);
        if (!ok) { showToast(T.toast.copyFailed, 'error'); return false; }
        if (btn) {
            const html = btn.innerHTML;
            btn.innerHTML = ICON_CHECK;
            btn.classList.add('copied');
            setTimeout(() => { if (btn.isConnected) { btn.innerHTML = html; btn.classList.remove('copied'); } }, 1500);
        } else showToast(T.toast.copied);
        return true;
    }

    function downloadText(filename, text) {
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // ── 对话框（不用原生 prompt/confirm：手机上难看，而且会卡住自动化） ──
    function openDialog({ title, message = '', input = false, value = '', label = '', okText = T.ok, danger = false }) {
        closeDialog(input ? null : false);
        return new Promise(resolve => {
            const mask = document.createElement('div');
            mask.className = 'pd-dialog-mask';
            mask.innerHTML = `<div class="pd-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
                <h3>${escapeHtml(title)}</h3>
                ${message ? `<p>${escapeHtml(message)}</p>` : ''}
                ${input ? `<input type="text" value="${escapeHtml(value)}" aria-label="${escapeHtml(label || title)}" maxlength="80">` : ''}
                <div class="pd-dialog-actions">
                    <button type="button" class="pd-btn ghost" data-dlg="cancel">${T.cancel}</button>
                    <button type="button" class="pd-btn${danger ? ' danger' : ''}" data-dlg="ok">${escapeHtml(okText)}</button>
                </div></div>`;
            phone.appendChild(mask);
            const field = mask.querySelector('input');
            const done = ok => closeDialog(ok ? (input ? field.value : true) : (input ? null : false));
            mask.addEventListener('click', e => {
                const b = e.target.closest('[data-dlg]');
                if (b) done(b.dataset.dlg === 'ok'); else if (e.target === mask) done(false);
            });
            mask.addEventListener('keydown', e => {
                if (e.key === 'Escape') { e.preventDefault(); done(false); }
                else if (e.key === 'Enter' && field && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); done(true); }
            });
            dialog = { resolve, mask };
            if (field) { field.focus(); field.select(); } else mask.querySelector('[data-dlg="ok"]').focus();
        });
    }
    function closeDialog(result) {
        if (!dialog) return;
        const d = dialog; dialog = null;
        d.mask.remove();
        d.resolve(result);
    }

    // ── 状态栏 ──
    function tickClock() {
        if (!clockEl) return;
        const d = new Date(); const p = n => String(n).padStart(2, '0');
        clockEl.textContent = `${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    function renderStatus() {
        if (!tagsEl) return;
        const st = store.status;
        const tags = [];
        if (st.loading) tags.push(`<span class="pd-tag">${T.status.loading}</span>`);
        if (st.readFailed) tags.push(`<span class="pd-tag warn">${T.status.readFailed}</span>`);
        if (st.usingLocal) tags.push(`<span class="pd-tag">${T.status.localCopy}</span>`);
        if (st.unsaved) tags.push(`<button type="button" class="pd-tag warn" data-action="retry-save" title="${escapeHtml(st.reason || T.status.unsavedTip)}">${T.status.unsaved}</button>`);
        tagsEl.innerHTML = tags.join('');
    }

    function renderBanner() {
        if (!bannerEl) return;
        const st = store.status;
        if (st.readFailed) bannerEl.innerHTML = `<div class="pd-banner" role="alert"><span>${escapeHtml(T.desktop.readFailedBanner(st.readError))}</span><button type="button" class="pd-btn" data-action="retry-read">${T.retry}</button></div>`;
        else if (st.usingLocal) bannerEl.innerHTML = `<div class="pd-banner info"><span>${escapeHtml(T.desktop.localCopyBanner(st.readError))}</span><button type="button" class="pd-btn" data-action="retry-read">${T.retry}</button></div>`;
        else bannerEl.innerHTML = '';
    }

    // ── 桌面 ──
    function widgetHtml() {
        const st = store.status;
        let body;
        if (st.readFailed && !(store.data?.notes.length)) body = `<div class="pd-widget-empty">${T.desktop.widgetUnknown}</div>`;
        else {
            const list = frontNotes(store, 3);
            body = list.length
                ? `<ul class="pd-widget-list">${list.map(n => `<li><span>${escapeHtml(n.text)}</span></li>`).join('')}</ul>`
                : `<div class="pd-widget-empty">${T.desktop.widgetEmpty}</div>`;
        }
        return `<div class="pd-widget" role="button" tabindex="0" data-action="open-app" data-app="notes" aria-label="${T.apps.notes}">
            <div class="pd-clip">${ICON_CLIP}</div><div class="pd-widget-card">${body}</div></div>`;
    }

    const desktop = {
        render() {
            const st = store.status;
            const usable = !!store.chatId && !st.loading;
            const hint = !store.chatId ? T.desktop.noChat : (st.loading ? T.desktop.loading : '');
            return `<div class="pd-desk${usable ? '' : ' nochat'}">
                <div class="pd-desk-body pd-scroll">
                    ${hint ? `<div class="pd-desk-hint" role="status">${hint}</div>` : widgetHtml()}
                    <div class="pd-apps">${APPS.map(a => `
                        <button type="button" class="pd-app${a.enabled ? '' : ' soon'}" data-action="open-app" data-app="${a.id}" ${usable ? '' : 'aria-disabled="true" tabindex="-1"'}>
                            <span class="pd-tile" data-tone="${a.tone}">${a.icon}</span>
                            <span class="pd-app-label">${escapeHtml(a.label)}</span>
                        </button>`).join('')}</div>
                </div>
                <div class="pd-dock"><button type="button" class="pd-dock-btn" data-action="close" title="${T.close}" aria-label="${T.close}">${ICON_CLOSE}</button></div>
            </div>`;
        },
    };

    function openApp(id) {
        const app = appById(id);
        if (!app) return;
        if (!app.enabled) { showToast(T.toast.soon); return; }
        if (!store.chatId || store.status.loading) return;
        if (app.open) app.open(api); else nav.push({ app: app.id, type: app.home });
    }

    // ── 渲染 ──
    const screenKey = s => `${s.app || ''}:${s.type}:${s.topicId || s.itemId || ''}`;

    function resolveScreen(top) {
        if (top.type === 'desktop') return desktop;
        return appById(top.app)?.screens?.[top.type] || null;
    }

    function render() {
        if (!screenEl) return;
        try { doRender(); }
        catch (err) {
            console.error('[Sextant] 渲染出错', err);
            screenEl.innerHTML = `<div class="pd-header"><button type="button" class="pd-icon-btn" data-action="back" title="${T.back}">${escapeHtml('‹')}</button></div><div class="pd-empty" role="alert">${escapeHtml(T.error.render(err?.message || err))}</div>`;
            lastKey = null;
        }
    }

    function doRender() {
        const top = nav.top();
        const key = screenKey(top);
        let def = resolveScreen(top);
        if (!def) { nav.reset(); stack = [{ type: 'desktop' }]; def = desktop; }
        phone.dataset.page = top.type === 'desktop' ? 'desktop' : 'app';
        renderStatus();
        renderBanner();

        const same = lastKey === key && screenEl.firstElementChild;
        if (same && def.refresh && def.refresh(screenEl, top, api) !== false) return;

        const prev = screenEl.querySelector('.pd-scroll');
        const keep = same && prev ? prev.scrollTop : null;
        screenEl.innerHTML = def.render(top, api);
        lastKey = key;
        const sc = screenEl.querySelector('.pd-scroll');
        if (sc) {
            if (keep != null) sc.scrollTop = keep;
            else if (def.initialScroll === 'bottom') sc.scrollTop = sc.scrollHeight;
        }
        def.mounted?.(screenEl, top, api);
    }

    // ── 事件 ──
    function guard(fn) {
        try {
            const r = fn();
            if (r && typeof r.catch === 'function') r.catch(onActionError);
        } catch (err) { onActionError(err); }
    }
    function onActionError(err) {
        console.error('[Sextant] 操作出错', err);
        showToast(`操作出错：${err?.message || err}`, 'error');
    }

    const shellActions = {
        back: () => nav.back(),
        close: () => close(),
        'open-app': el => openApp(el.dataset.app),
        'retry-save': () => { store.flush(); },
        'retry-read': () => store.reload(),
    };

    function onClick(ev) {
        if (!ev.target.closest('[aria-haspopup]')) shadow.querySelectorAll('.pd-menu.open').forEach(m => m.classList.remove('open'));
        const el = ev.target.closest('[data-action]');
        if (!el || !root.contains(el)) return;
        if (el.getAttribute('aria-disabled') === 'true') return;
        const name = el.dataset.action;
        const i = name.indexOf(':');
        if (i < 0) { const fn = shellActions[name]; if (fn) guard(() => fn(el, ev)); return; }
        const fn = appById(name.slice(0, i))?.actions?.[name.slice(i + 1)];
        if (fn) guard(() => fn(el, api, ev));
    }
    function onInput(ev) {
        const el = ev.target.closest?.('[data-oninput]'); if (!el) return;
        const [id, n] = el.dataset.oninput.split(':');
        const fn = appById(id)?.inputs?.[n];
        if (fn) guard(() => fn(el, api, ev));
    }
    function onKeydown(ev) {
        const el = ev.target.closest?.('[data-onkey]');
        if (el) {
            const [id, n] = el.dataset.onkey.split(':');
            const app = appById(id);
            const fn = app?.keys?.[n];
            if (fn) guard(() => fn.call(app.keys, ev, el, api));
            return;
        }
        // 桌面上的小组件是 role=button 的 div，补上键盘激活
        if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('.pd-widget')) { ev.preventDefault(); openApp('notes'); }
    }
    function onFocusIn(ev) {
        if (!ev.target.matches?.('.pd-composer-input')) return;
        // 软键盘弹出、面板高度由 syncViewport 收缩后，让最新消息保持可见
        setTimeout(() => { const box = screenEl.querySelector('.pd-msgs'); if (box) box.scrollTop = box.scrollHeight; }, 300);
    }

    // 软键盘：Android Chrome 不收缩布局视口，只收缩 visualViewport；把面板高度和位置贴到可视区域上，
    // 输入区才会在键盘上方。传入 vv 是为了试衣间能模拟键盘弹出。
    function syncViewport(vv = window.visualViewport) {
        if (!root || !vv) return;
        const shrunk = vv.scale <= 1.01 && Math.abs(vv.height - window.innerHeight) > 1;
        if (shrunk) { root.style.height = `${vv.height}px`; root.style.top = `${vv.offsetTop}px`; }
        else { root.style.height = ''; root.style.top = ''; }
        const box = screenEl?.querySelector('.pd-msgs');
        if (box && shrunk) box.scrollTop = box.scrollHeight;
    }

    // ── 挂载与开合 ──
    function mount() {
        host = document.createElement('div');
        host.id = 'pd-shadow-host';
        // 显式 100vw / 100dvh；不用 fixed 内层、不靠 height:100%（见 shell.css 里的说明）
        host.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;height:100dvh;z-index:2147483647;display:none;overflow:hidden;padding:0;margin:0;border:none;';
        document.body.appendChild(host);
        shadow = host.attachShadow({ mode: 'open' });
        for (const href of [SHELL_CSS_URL, ...APPS.map(a => a.skinUrl).filter(Boolean)]) {
            const link = document.createElement('link');
            link.rel = 'stylesheet'; link.href = href;
            shadow.appendChild(link);
        }
        root = document.createElement('div');
        root.className = 'pd-root';
        root.innerHTML = `
            <div class="pd-backdrop" data-action="close"></div>
            <div class="pd-phone" data-page="desktop">
                <svg class="pd-grid-bg" aria-hidden="true" focusable="false">
                    <defs>
                        <pattern id="pd-grid-minor" width="22" height="22" patternUnits="userSpaceOnUse"><path class="minor" d="M22 0V22M0 22H22"/></pattern>
                        <pattern id="pd-grid-major" width="88" height="88" patternUnits="userSpaceOnUse"><path class="major" d="M88 0V88M0 88H88"/></pattern>
                    </defs>
                    <rect width="100%" height="100%" fill="url(#pd-grid-minor)"/><rect width="100%" height="100%" fill="url(#pd-grid-major)"/>
                </svg>
                <div class="pd-statusbar">
                    <span class="pd-clock" aria-label="${T.desktop.clockLabel}"></span>
                    <span class="pd-tags"></span>
                    <span class="pd-sysicons">${ICON_SIGNAL}${ICON_WIFI}${ICON_BATTERY}</span>
                </div>
                <div class="pd-banner-slot"></div>
                <div class="pd-screen"></div>
                <div class="pd-toast" role="status" aria-live="polite"></div>
            </div>`;
        shadow.appendChild(root);
        phone = root.querySelector('.pd-phone');
        screenEl = root.querySelector('.pd-screen');
        toastEl = root.querySelector('.pd-toast');
        bannerEl = root.querySelector('.pd-banner-slot');
        tagsEl = root.querySelector('.pd-tags');
        clockEl = root.querySelector('.pd-clock');

        root.addEventListener('click', onClick);
        root.addEventListener('input', onInput);
        root.addEventListener('keydown', onKeydown);
        root.addEventListener('focusin', onFocusIn);
        // 头像图片加载失败（头像文件被删、网络慢）时换成首字占位
        root.addEventListener('error', ev => {
            const img = ev.target;
            if (img?.tagName === 'IMG' && img.classList.contains('pd-avatar')) {
                const ph = document.createElement('span');
                ph.className = 'pd-avatar ph'; ph.textContent = img.dataset.fallback || '?';
                img.replaceWith(ph);
            }
        }, true);
        window.visualViewport?.addEventListener('resize', () => syncViewport());
        window.visualViewport?.addEventListener('scroll', () => syncViewport());
    }

    function open() {
        if (!host) mount();
        clearTimeout(closeTimer);
        opened = true;
        host.style.display = 'block';
        requestAnimationFrame(() => root.classList.add('open'));
        hooks.onOpen?.();
        tickClock(); clearInterval(clockTimer); clockTimer = setInterval(tickClock, 20000);
        render();
        syncViewport();
    }
    function close() {
        if (!host || !opened) return;
        opened = false;
        closeDialog(null);
        store.flush(); // 收起面板立即落盘
        root.classList.remove('open');
        clearInterval(clockTimer);
        closeTimer = setTimeout(() => { if (!opened) host.style.display = 'none'; }, 200);
    }

    // ── 存储状态变化 ──
    let lastShape = '';
    store.on('status', () => {
        const st = store.status;
        if (st.unsaved && (!lastUnsaved || st.reason !== lastReason)) showToast(T.toast.saveFailed(st.reason), 'error');
        else if (!st.unsaved && lastUnsaved) showToast(T.toast.savedBack);
        lastUnsaved = st.unsaved; lastReason = st.reason;
        // 只有「载入中/读取失败/本机副本」这类会改变页面内容的状态变了才整页重画；
        // 单纯的「已保存/未保存」只刷新状态栏，免得把正在显示的复制对勾之类的瞬时反馈冲掉
        const shape = `${st.loading}|${st.readFailed}|${st.usingLocal}|${st.chatId}`;
        const changed = shape !== lastShape; lastShape = shape;
        if (opened && changed) render(); else { renderStatus(); if (opened) renderBanner(); }
    });
    store.on('data', () => { if (opened) render(); });

    /** 聊天变了：回到桌面，清掉各 app 的临时状态，再把数据读进来。 */
    async function setChat(chatId) {
        nav.reset();
        for (const a of APPS) a.reset?.();
        if (opened) render();
        const st = await store.open(chatId);
        if (st.usingLocal) showToast(T.toast.usingLocal);
        else if (st.readFailed) showToast(T.toast.readFailed(st.readError), 'error');
        else if (st.imported) showToast(T.toast.migrated);
        render();
    }

    return {
        open, close,
        toggle() { opened ? close() : open(); },
        isOpen: () => opened,
        setChat,
        syncViewport,
        api,
    };
}
