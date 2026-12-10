// 小剧场 app：一句话点单，生成一篇纯文字番外。番外只存在小手机里，不进主聊天。
// 生成只走 core/generate.js 的 runQuiet；发给模型的只有下面这段指令（不带讨论记录，也不带别的番外）。
import { escapeHtml } from '../../core/escape.js';
import { renderMarkdown } from '../../core/markdown.js';
import { isoDate, shortDate, currentFloor } from '../../core/format.js';
import { makeCodeActions } from '../shared/code-actions.js';
import { T } from '../../ui/strings.js';
import {
    ICON_BACK, ICON_PLUS, ICON_COPY, ICON_TRASH, ICON_REGEN, ICON_EXPORT, ICON_MORE, ICON_ALERT, ICON_EDIT, ICON_APP_THEATER,
} from '../../ui/icons.js';

export const THEATER_SKIN_URL = new URL('./skin.css', import.meta.url).href;

const ORDER_NAME_LEN = 16;

// 发给模型的指令，逐字使用。{{order}} 是作者的点单原话。
export const INSTRUCTION_TEMPLATE = `【番外点单】
以下不是续写故事的请求。作者想看一篇独立的番外，它不进入正文，也不影响主线。

作者点的是：
{{order}}

- 以上面的故事内容和设定为依据来写，人物的性格、关系和说话方式与正文保持一致。
- 点单里提到的时间、场合、视角照着写。写到正文还没发生的未来时可以合理设想，但不要推翻正文里已经发生的事。
- 沿用你写正文时的文笔，用正文使用的语言来写。
- 第一行只写这篇番外的标题，不加书名号、井号或别的符号；空一行之后写正文。
- 除了标题和正文什么都不要：不要前言后记，不输出思维链，也不输出状态栏、摘要、选项这类只属于正文的附属内容。
- 这是一篇完整的短篇，有头有尾，不要停在半截等作者接话。`;

/** 单次正则替换：点单里恰好有 {{user}} 之类的花括号，也不会被二次替换（替换结果不会再被扫描）。 */
export function buildInstruction({ order }) {
    return INSTRUCTION_TEMPLATE.replace(/\{\{order\}\}/g, () => order);
}

const TITLE_MAX = 30;

/**
 * 把模型返回的全文拆成标题和正文。只有第一行看起来确实是标题时才拆：
 * 后面还有正文、不超过 30 个字、不以句末标点或引号收尾（那多半是正文的第一句）。
 * 拆不出来就不拆，标题留空，界面改用点单原话当标题，正文一个字都不丢。
 */
export function splitTitle(raw) {
    const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
    const nl = text.indexOf('\n');
    if (nl < 0) return { title: '', text };
    const body = text.slice(nl + 1).trim();
    const title = text.slice(0, nl).trim()
        .replace(/^#{1,6}\s*/, '')
        .replace(/^(标题|題名|タイトル|Title)\s*[:：]\s*/i, '')
        .replace(/^\*\*(.+)\*\*$/, '$1')
        .replace(/^[《「『【](.+)[》」』】]$/, '$1')
        .trim();
    if (!body || !title || Array.from(title).length > TITLE_MAX || /[。！？…」』”"!?.,，；;：:]$/.test(title)) return { title: '', text };
    return { title, text: body };
}

/** 一篇番外显示用的标题：模型起的；没有就用点单原话。 */
export function titleOf(item) { return item.title || item.order; }

/** 「第 N 楼时 · 日期」；楼层取不到就只有日期。 */
export function metaLine(item, fmtDate = shortDate) {
    const when = fmtDate(item.updatedAt || item.createdAt);
    return Number.isFinite(item.floor) && item.floor != null ? `${T.theater.floorAt(item.floor)} ${T.theater.mid} ${when}` : when;
}

/** 导出 TXT：有标题时第一行是标题；然后点单原话、楼层和日期，空一行，正文原文（不是渲染后的 HTML）。 */
export function buildExport(item) {
    return `${item.title ? item.title + '\n' : ''}${T.theater.exportOrder}${item.order}\n${metaLine(item, isoDate)}\n\n${item.text}`;
}

/** 番外_<角色名>_<标题；没有标题就用点单前 16 个字>_<日期>.txt，非法字符换成下划线（照聊天 app 的写法）。 */
export function exportFileName(item, { char }) {
    const clean = s => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 40) || '未命名';
    const head = item.title || Array.from(String(item.order).replace(/\s+/g, ' ').trim()).slice(0, ORDER_NAME_LEN).join('');
    return `番外_${clean(char)}_${clean(head)}_${isoDate(item.updatedAt || item.createdAt)}.txt`;
}

function previewOf(text) {
    return String(text).replace(/```\w*/g, ' ').replace(/[#>*_`-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
}

export function createTheaterApp() {
    let pending = null;      // { chatId, order, rewriteId }：正在写
    let lastError = null;    // { chatId, order, rewriteId, message }：只在界面里显示
    let rewriteDraft = null; // { id, text }：重写页上改到一半的点单（不占用新点单的草稿）

    const items = api => [...(api.store.data?.theater || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const find = (api, id) => (api.store.data?.theater || []).find(x => x.id === id);
    const busy = api => api.generator.isBusy('theater');
    const errFor = api => (lastError && lastError.chatId === api.store.chatId ? lastError : null);
    const pendFor = api => (pending && pending.chatId === api.store.chatId ? pending : null);

    // ── 渲染 ──

    function writingCard(p) {
        return `<li><div class="pd-th-card writing" role="status" aria-label="${T.theater.writing}">
            <span class="pd-th-writing"><span class="pd-wait-dots"><i></i><i></i><i></i></span>${T.theater.writing}</span>
            <span class="pd-th-title">${escapeHtml(p.order)}</span></div></li>`;
    }

    function errorCard(e) {
        return `<li><div class="pd-error" role="alert">
            <div class="pd-error-head">${ICON_ALERT}<b>${T.theater.failed}</b></div>
            <div class="pd-error-text">${escapeHtml(e.message)}</div>
            <div class="pd-error-btns">
                <button type="button" class="pd-btn" data-action="theater:retry">${ICON_REGEN}${T.retry}</button>
                <button type="button" class="pd-btn ghost" data-action="theater:edit-order">${ICON_EDIT}${T.theater.editOrder}</button>
            </div></div></li>`;
    }

    function listHtml(api) {
        const st = api.store.status;
        const list = items(api);
        const p = pendFor(api), e = errFor(api);
        if (st.readFailed && !list.length) return `<div class="pd-empty">${T.chat.loadFailed}</div>`;
        if (!list.length && !p && !e) {
            return `<div class="pd-empty">${T.theater.empty}<button class="pd-btn" data-action="theater:new">${ICON_PLUS}${T.theater.newBtn}</button></div>`;
        }
        const cards = list.map(it => `<li><button type="button" class="pd-th-card" data-action="theater:open" data-id="${escapeHtml(it.id)}">
            <span class="pd-th-title">${escapeHtml(titleOf(it))}</span>
            ${it.title ? `<span class="pd-th-order">${T.theater.orderLabel}${escapeHtml(it.order)}</span>` : ''}
            <span class="pd-th-preview">${escapeHtml(previewOf(it.text))}</span>
            <span class="pd-th-meta">${escapeHtml(metaLine(it))}</span></button></li>`);
        return `<ul class="pd-th-list">${e ? errorCard(e) : ''}${p ? writingCard(p) : ''}${cards.join('')}</ul>`;
    }

    function readHtml(api, screen) {
        const it = find(api, screen.itemId);
        const back = `<button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button>`;
        if (!it) return `<div class="pd-header">${back}<div class="pd-header-title">${T.theater.readTitle}</div></div><div class="pd-empty">${T.theater.gone}</div>`;
        return `<div class="pd-header">${back}<div class="pd-header-title">${T.theater.readTitle}</div>
            <button class="pd-icon-btn" data-action="theater:menu" title="${T.theater.menu}" aria-label="${T.theater.menu}" aria-haspopup="true">${ICON_MORE}</button>
            <div class="pd-menu" role="menu">
                <button data-action="theater:copy" role="menuitem">${ICON_COPY}${T.theater.copyAll}</button>
                <button data-action="theater:export" role="menuitem">${ICON_EXPORT}${T.theater.exportTxt}</button>
                <button data-action="theater:rewrite" role="menuitem">${ICON_REGEN}${T.theater.rewrite}</button>
                <button data-action="theater:delete" role="menuitem" class="danger">${ICON_TRASH}${T.theater.remove}</button>
            </div></div>
            <div class="pd-scroll pd-read">
                ${it.title ? `<h2 class="pd-read-title">${escapeHtml(it.title)}</h2>` : ''}
                <div class="pd-read-order">${T.theater.orderLabel}${escapeHtml(it.order)}</div>
                <div class="pd-read-meta">${escapeHtml(metaLine(it))}</div>
                <div class="pd-read-body pd-md">${renderMarkdown(it.text, { prefix: 'theater', ref: it.id })}</div>
            </div>`;
    }

    /** 点单页：新点单（草稿存在 drafts.theater）或重写（itemId 指向被替换的那一篇）。 */
    function composeText(api, screen) {
        if (screen.itemId) return rewriteDraft && rewriteDraft.id === screen.itemId ? rewriteDraft.text : (find(api, screen.itemId)?.order || '');
        return api.store.data?.drafts?.theater || '';
    }

    function composeHtml(api, screen) {
        const rewriting = !!screen.itemId;
        const back = `<button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button>`;
        if (rewriting && !find(api, screen.itemId)) return `<div class="pd-header">${back}<div class="pd-header-title">${T.theater.rewriteTitle}</div></div><div class="pd-empty">${T.theater.gone}</div>`;
        return `<div class="pd-header">${back}<div class="pd-header-title">${rewriting ? T.theater.rewriteTitle : T.theater.composeTitle}</div></div>
            <div class="pd-scroll pd-compose">
                <textarea class="pd-compose-input" rows="5" data-oninput="theater:input" data-onkey="theater:compose-key" aria-label="${T.theater.composeTitle}" placeholder="${escapeHtml(T.theater.placeholder)}">${escapeHtml(composeText(api, screen))}</textarea>
                <div class="pd-compose-hint">${rewriting ? T.theater.rewriteHint : T.theater.composeHint}</div>
                <div class="pd-compose-row"><button type="button" class="pd-btn pd-compose-go" data-action="theater:start" ${busy(api) ? 'disabled' : ''}>${T.theater.start}</button></div>
            </div>`;
    }

    // ── 生成 ──

    /** 点单 → 写 → 落库。rewriteId 有值时替换那一篇（id 不变、位置不变），失败时旧的原样留着。 */
    async function generate(api, { order, rewriteId = null }) {
        const chatId = api.store.chatId;
        const floor = currentFloor(api.ctx);
        const newId = api.store.id();
        const mine = { chatId, order, rewriteId };
        pending = mine;
        lastError = null;
        // runQuiet 在第一个 await 之前就上锁；先发起，再切到列表页重画，「正在写…」才会和禁用的按钮一致
        const run = api.generator.runQuiet({
            appId: 'theater',
            instruction: buildInstruction({ order }),
            onDone: raw => {
                const { title, text } = splitTitle(raw);
                const now = Date.now();
                let found = true;
                const ok = api.store.mutate(d => {
                    if (rewriteId) {
                        const x = d.theater.find(y => y.id === rewriteId);
                        if (!x) { found = false; return; }
                        x.order = order; x.title = title; x.text = text; x.floor = floor; x.updatedAt = now;
                    } else {
                        d.theater.unshift({ id: newId, order, title, text, floor, createdAt: now, updatedAt: now });
                        // 写成了才清草稿；作者在等的时候又写了别的点单，就不动它
                        if ((d.drafts.theater || '').trim() === order) d.drafts.theater = '';
                    }
                });
                if (!ok) throw new Error(T.theater.notReady); // 数据还在读，不能悄悄吞掉这篇
                if (!found) throw new Error(T.theater.rewriteGone);
            },
        });
        showList(api);
        const res = await run;
        if (pending === mine) pending = null;
        const top = api.nav.top();
        if (res.discarded) api.toast(T.toast.chatSwitched, 'error');
        else if (!res.ok && !res.skipped) lastError = { chatId, order, rewriteId, message: res.error };
        else if (res.ok && top.app === 'theater' && top.type === 'list') api.toast(T.theater.written);
        api.render();
    }

    /** 回到列表页：栈整理成 [桌面, 列表]，返回键仍是桌面。 */
    function showList(api) {
        const top = api.nav.top();
        if (top.app === 'theater' && top.type === 'list') { api.render(); return; }
        api.nav.reset();
        api.nav.pushMany([{ app: 'theater', type: 'list' }]);
    }

    function startFrom(api, order, rewriteId) {
        if (!order) { api.toast(T.theater.emptyOrder); return; }
        if (busy(api)) { api.toast(T.theater.busy); return; }
        if (api.store.status.loading || !api.store.chatId) { api.toast(T.theater.notReady, 'error'); return; }
        // 新点单的草稿先留着：失败、换聊天、刷新页面时原话都还在，写成了再清（见 generate 的 onDone）
        if (rewriteId) rewriteDraft = null;
        generate(api, { order, rewriteId });
    }

    // ── 动作 ──

    const actions = {
        open(el, api) { api.nav.push({ app: 'theater', type: 'read', itemId: el.dataset.id }); },
        new(el, api) { api.nav.push({ app: 'theater', type: 'compose' }); },
        start(el, api) {
            const top = api.nav.top();
            const order = api.shadow.querySelector('.pd-compose-input')?.value.trim();
            startFrom(api, order, top.itemId || null);
        },
        retry(el, api) {
            const e = errFor(api); if (!e) return;
            if (busy(api)) { api.toast(T.theater.busy); return; }
            generate(api, { order: e.order, rewriteId: e.rewriteId });
        },
        /** 失败后「改一改点单」：回到点单页，原话还在（重写的失败回到重写页）。 */
        'edit-order'(el, api) {
            const e = errFor(api); if (!e) return;
            lastError = null;
            if (e.rewriteId && find(api, e.rewriteId)) {
                rewriteDraft = { id: e.rewriteId, text: e.order };
                api.nav.push({ app: 'theater', type: 'compose', itemId: e.rewriteId });
            } else {
                // 草稿里通常就是这句原话；被清空了才放回去，作者另写的新草稿不覆盖
                if (!(api.store.data?.drafts?.theater || '').trim()) api.store.mutate(d => { d.drafts.theater = e.order; }, { server: false });
                api.nav.push({ app: 'theater', type: 'compose' });
            }
        },
        menu(el, api) { api.shadow.querySelector('.pd-menu')?.classList.toggle('open'); },
        async copy(el, api) {
            const it = find(api, api.nav.top().itemId); if (it) await api.copy(it.title ? `${it.title}\n\n${it.text}` : it.text);
        },
        export(el, api) {
            const it = find(api, api.nav.top().itemId); if (!it) return;
            api.download(exportFileName(it, api.names()), buildExport(it));
            api.toast(T.toast.exported);
        },
        rewrite(el, api) {
            const it = find(api, api.nav.top().itemId); if (!it) return;
            rewriteDraft = { id: it.id, text: it.order };
            api.nav.push({ app: 'theater', type: 'compose', itemId: it.id });
        },
        async delete(el, api) {
            const it = find(api, api.nav.top().itemId); if (!it) return;
            if (!(await api.confirm({ title: T.theater.remove, message: T.theater.deleteAsk, okText: T.delete, danger: true }))) return;
            api.store.mutate(d => { d.theater = d.theater.filter(x => x.id !== it.id); api.store.tombstone(it.id); });
            if (api.nav.top().type === 'read') api.nav.back(); else api.render();
        },
        ...makeCodeActions({ source: 'theater', findText: (api, id) => find(api, id)?.text }),
    };

    return {
        id: 'theater',
        label: T.apps.theater,
        tone: 'aqua',
        icon: ICON_APP_THEATER,
        enabled: true,
        home: 'list',
        skinUrl: THEATER_SKIN_URL,
        reset() { pending = null; lastError = null; rewriteDraft = null; },

        screens: {
            list: {
                render(_s, api) {
                    return `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.theater.title}</div><button class="pd-icon-btn" data-action="theater:new" title="${T.theater.newBtn}" aria-label="${T.theater.newBtn}">${ICON_PLUS}</button></div>
                    <div class="pd-scroll pd-th-scroll">${listHtml(api)}</div>`;
                },
                refresh(el, _s, api) {
                    const box = el.querySelector('.pd-th-scroll'); if (!box) return false;
                    const top = box.scrollTop; box.innerHTML = listHtml(api); box.scrollTop = top; return true;
                },
            },
            read: { render: (screen, api) => readHtml(api, screen) },
            compose: {
                render: (screen, api) => composeHtml(api, screen),
                mounted(el) { autosize(el.querySelector('.pd-compose-input')); },
                /** 只改按钮状态，不动输入框（打字到一半时别丢焦点和内容）。 */
                refresh(el, _s, api) {
                    const btn = el.querySelector('.pd-compose-go'); if (!btn) return false;
                    btn.disabled = busy(api);
                    return true;
                },
            },
        },

        inputs: {
            input(el, api) {
                autosize(el);
                const top = api.nav.top();
                if (top.itemId) rewriteDraft = { id: top.itemId, text: el.value };
                // 草稿只存本机、不触发服务端保存；收起/切聊天/页面隐藏时的落盘会一并带上
                else api.store.mutate(d => { d.drafts.theater = el.value; }, { server: false });
            },
        },
        keys: {
            'compose-key'(ev, el, api) {
                if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
                if (matchMedia('(pointer: coarse)').matches) return; // 手机上回车换行，点按钮发出
                ev.preventDefault();
                actions.start(el, api);
            },
        },
        actions,
    };
}

function autosize(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(Math.max(el.scrollHeight, 120), 260) + 'px';
}
