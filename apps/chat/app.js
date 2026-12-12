// 聊天 app：和这个聊天的写手在场外聊作品。生成只走 core/generate.js 的 runQuiet，
// 发给模型的只有当前话题的记录。
import { escapeHtml } from '../../core/escape.js';
import { renderMarkdown, extractCodeBlocks } from '../../core/markdown.js';
import { addNote } from '../notes/app.js';
import { makeCodeActions } from '../shared/code-actions.js';
import { routeBrief } from '../route/model.js';
import { routeCardHtml, draftFromChat } from '../route/app.js';
import { T } from '../../ui/strings.js';
import {
    ICON_BACK, ICON_PLUS, ICON_SEND, ICON_COPY, ICON_EDIT, ICON_TRASH, ICON_REGEN, ICON_PIN,
    ICON_EXPORT, ICON_MORE, ICON_CLOSE, ICON_CHECK, ICON_ALERT, ICON_APP_CHAT,
} from '../../ui/icons.js';

export const CHAT_SKIN_URL = new URL('./skin.css', import.meta.url).href;

export const LONG_TOPIC = 40;
const NAME_LEN = 16;

// 发给模型的指令，逐字使用。{{history}} 是当前话题的记录（`名字: 内容`，一条一段），
// {{user}} {{char}} 用酒馆当前的名字，{{message}} 是作者刚发的这一句。
export const INSTRUCTION_TEMPLATE = `【场外讨论】
以下不是续写故事的请求。作者暂时离开了故事，想和你在场外聊聊这部作品。

- 你仍然是当前这位写手本人，用平时说话的口吻，像一起创作的同伴那样讨论。
- 不续写正文，不写小说体的段落。不输出思维链，也不输出状态栏、摘要、选项这类只属于正文的附属内容。
- 讨论以上面的故事内容和设定为依据。上面读不到的细节（比如很早以前某一段的原话）就直说读不到，不要编。
- 现实世界里的事实（年份、赛事、地理、风俗）没有把握时要说明不确定。
- 作者问伏笔怎么回收、接下来怎么走时，给具体的建议：放在哪个时间点、借什么场合，需不需要先跳过一段时间。
- 凡是作者可以直接拿去发进故事里的文字（一句输入、一段引导、一句台词），单独放进代码块，代码块里只放那段文字本身，不加说明。
- 作者请你排航线、重排航线时，把航线放进一个语言标记为 route 的代码块：每一段以「## 段标题」起头，下面依次是「时间：」「结果：」「场景：」「题记：」「思考：」各一行，段与段之间空一行；一段是一个阶段（一段局面），不是一件事。
- 用作者使用的语言回答，默认中文。作者没有要求展开时，回答保持简短。

{{history}}

{{user}}: {{message}}
{{char}}:`;

// 有航线、而且标了「现在」时，插在讨论记录之前，逐字使用。{{brief}} 是当前段＋下一段（同下一步那一段，但不要求标签和所在段）。
export const ROUTE_SEGMENT = `【航线】
作者给这个故事排了一条航线，按「段」划分，一段是一个阶段（一段局面）。下面是现在这一段和下一段，讨论剧情走向时可以对照：

{{brief}}`;

/**
 * history：当前话题里「这一句」之前的消息。brief：route/model.js 的 routeBrief（没有航线或没有「现在」时为 null，不加航线那一段）。
 * 单次正则替换，避免作者文字里恰好含 {{user}} 之类被二次替换。
 */
export function buildInstruction({ history, message, user, char, brief = null }) {
    const lines = history.map(m => `${m.role === 'user' ? user : char}: ${m.content}`).join('\n\n');
    const map = { history: lines, message, user, char, route: brief ? ROUTE_SEGMENT.replace('{{brief}}', () => brief.text) : '' };
    let tpl = INSTRUCTION_TEMPLATE;
    if (brief) tpl = tpl.replace('{{history}}', '{{route}}\n\n{{history}}');
    if (!lines) tpl = tpl.replace('{{history}}\n\n', ''); // 话题刚开始，没有记录时别留一个空段
    return tpl.replace(/\{\{(history|message|user|char|route)\}\}/g, (_, k) => map[k]);
}

/** 导出 TXT：`名字: 内容`，一条一段。 */
export function buildExport(topic, { user, char }) {
    const text = topic.messages.map(m => `${m.role === 'user' ? user : char}: ${m.content}`).join('\n\n');
    return text;
}
export function exportFileName(topic, { char }, date = new Date()) {
    const p = n => String(n).padStart(2, '0');
    const d = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
    const clean = s => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 40) || '未命名';
    return `讨论_${clean(char)}_${clean(topicTitle(topic))}_${d}.txt`;
}

export function topicTitle(t) { return t.name || T.chat.untitled; }
function autoName(text) { return Array.from(String(text).replace(/\s+/g, ' ').trim()).slice(0, NAME_LEN).join(''); }

function fmtTime(ts) {
    const d = new Date(ts), now = new Date();
    const p = n => String(n).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
    return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function createChatApp() {
    let pending = null;      // { topicId, chatId }：正在等回复
    let lastError = null;    // { topicId, chatId, message }：只在界面里显示，不写进记录
    let editingMsgId = null;
    let longDismissed = new Set();
    let forceBottom = false;

    const findTopic = (api, id) => (api.store.data?.chat.topics || []).find(t => t.id === id);
    const sortedTopics = api => [...(api.store.data?.chat.topics || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const busy = api => api.generator.isBusy('chat');

    // ── 渲染 ──

    function avatarHtml(api) {
        const url = api.avatarUrl();
        const initial = escapeHtml(Array.from(api.names().char)[0] || '?');
        return url ? `<img class="pd-avatar" src="${escapeHtml(url)}" alt="" data-fallback="${initial}">` : `<span class="pd-avatar ph">${initial}</span>`;
    }

    function actionsHtml(m, isLastBot, isBusy) {
        const id = escapeHtml(m.id);
        const b = (act, icon, title, extra = '') => `<button class="pd-act" data-action="chat:${act}" data-id="${id}" title="${title}" aria-label="${title}" ${extra}>${icon}</button>`;
        let h = b('copy', ICON_COPY, T.chat.copy);
        if (m.role === 'bot') h += b('pin', ICON_PIN, T.chat.pin);
        if (m.role === 'user' && !isBusy) h += b('edit', ICON_EDIT, T.chat.edit);
        if (m.role === 'bot' && isLastBot && !isBusy) h += b('regen', ICON_REGEN, T.chat.regen);
        if (!isBusy) h += b('delete-from', ICON_TRASH, T.chat.deleteFrom);
        return `<div class="pd-acts">${h}</div>`;
    }

    function msgHtml(api, m, i, topic, lastBotIdx, isBusy) {
        const isUser = m.role === 'user';
        if (isUser && m.id === editingMsgId) {
            return `<div class="pd-msg user"><div class="pd-edit">
                <textarea class="pd-edit-input" data-oninput="chat:autosize" data-onkey="chat:edit-key" data-id="${escapeHtml(m.id)}" rows="3">${escapeHtml(m.content)}</textarea>
                <div class="pd-edit-row">
                    <button class="pd-btn ghost" data-action="chat:edit-cancel">${T.cancel}</button>
                    <button class="pd-btn" data-action="chat:edit-save" data-id="${escapeHtml(m.id)}">${T.chat.editSave}</button>
                </div></div></div>`;
        }
        // 写手回复里的 ```route 代码块画成航线草稿卡（解析不出就照普通代码块画）
        const codeBlock = isUser ? null : (b, idx) => (b.lang === 'route' ? routeCardHtml(b.text, { prefix: 'chat', ref: m.id, block: idx }) : null);
        const body = `<div class="pd-bubble pd-md">${renderMarkdown(m.content, { prefix: 'chat', ref: m.id, codeBlock })}</div>`;
        const acts = actionsHtml(m, i === lastBotIdx, isBusy);
        if (isUser) return `<div class="pd-msg user" data-id="${escapeHtml(m.id)}"><div class="pd-col">${body}${acts}</div></div>`;
        return `<div class="pd-msg bot" data-id="${escapeHtml(m.id)}">${avatarHtml(api)}<div class="pd-col"><div class="pd-name">${escapeHtml(api.names().char)}</div>${body}${acts}</div></div>`;
    }

    function msgsHtml(api, topic) {
        const isBusy = busy(api);
        let lastBotIdx = -1;
        topic.messages.forEach((m, i) => { if (m.role === 'bot') lastBotIdx = i; });
        if (lastBotIdx !== topic.messages.length - 1) lastBotIdx = -1; // 重新生成只给「最后一条就是写手」的情形
        let h = topic.messages.map((m, i) => msgHtml(api, m, i, topic, lastBotIdx, isBusy)).join('');
        if (!topic.messages.length && !pendingFor(api, topic)) h = `<div class="pd-empty">${T.chat.placeholder}</div>`;
        if (pendingFor(api, topic)) {
            h += `<div class="pd-msg bot">${avatarHtml(api)}<div class="pd-col"><div class="pd-name">${escapeHtml(api.names().char)}</div><div class="pd-bubble pd-wait" role="status" aria-label="${T.chat.sending}"><i></i><i></i><i></i></div></div></div>`;
        }
        const err = lastError && lastError.topicId === topic.id && lastError.chatId === api.store.chatId ? lastError : null;
        if (err) {
            h += `<div class="pd-error" role="alert"><div class="pd-error-head">${ICON_ALERT}<b>${T.chat.generateFailed}</b></div><div class="pd-error-text">${escapeHtml(err.message)}</div><button class="pd-btn" data-action="chat:retry">${ICON_REGEN}${T.retry}</button></div>`;
        }
        return h;
    }

    const pendingFor = (api, topic) => pending && pending.topicId === topic.id && pending.chatId === api.store.chatId;

    function noticeHtml(topic) {
        if (topic.messages.length > LONG_TOPIC && !longDismissed.has(topic.id)) {
            return `<div class="pd-banner info"><span>${T.chat.longTopic}</span><button class="pd-icon-btn" data-action="chat:dismiss-long" title="${T.close}" style="width:32px;height:32px">${ICON_CLOSE}</button></div>`;
        }
        return '';
    }

    function topicsListHtml(api) {
        const st = api.store.status;
        if (st.readFailed && !(api.store.data?.chat.topics.length)) return `<div class="pd-empty">${T.chat.loadFailed}</div>`;
        const list = sortedTopics(api);
        if (!list.length) return `<div class="pd-empty">${T.chat.emptyTopics}<button class="pd-btn" data-action="chat:new-topic">${ICON_PLUS}${T.chat.startFirst}</button></div>`;
        return `<ul class="pd-topic-list">${list.map(t => {
            const last = t.messages[t.messages.length - 1];
            const preview = last ? String(last.content).replace(/```\w*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : T.chat.noMessages;
            const id = escapeHtml(t.id);
            return `<li class="pd-topic">
                <button class="pd-topic-main" data-action="chat:open-topic" data-id="${id}">
                    <span class="pd-topic-name">${escapeHtml(topicTitle(t))}</span>
                    <span class="pd-topic-preview">${escapeHtml(preview)}</span>
                    <span class="pd-topic-meta">${T.chat.messagesCount(t.messages.length)} ${T.chat.mid} ${fmtTime(t.updatedAt || t.createdAt)}</span>
                </button>
                <button class="pd-icon-btn" data-action="chat:rename" data-id="${id}" title="${T.chat.renameTitle}">${ICON_EDIT}</button>
                <button class="pd-icon-btn danger" data-action="chat:delete-topic" data-id="${id}" title="${T.chat.deleteTopic}">${ICON_TRASH}</button>
            </li>`;
        }).join('')}</ul>`;
    }

    function sendDisabled(api) { return busy(api); }

    function scrollToBottom(el) { const box = el.querySelector('.pd-msgs'); if (box) box.scrollTop = box.scrollHeight; }

    // ── 动作 ──

    async function generateFor(api, topicId) {
        const topic = findTopic(api, topicId);
        const last = topic?.messages[topic.messages.length - 1];
        if (!topic || !last || last.role !== 'user') return;
        if (busy(api)) { api.toast(T.chat.busyOther); return; }
        const names = api.names();
        const brief = routeBrief(api.store.data?.route, api.store.data?.notes);
        const instruction = buildInstruction({ history: topic.messages.slice(0, -1), message: last.content, user: names.user, char: names.char, brief });
        const chatId = api.store.chatId;
        pending = { topicId, chatId };
        lastError = null;
        forceBottom = true;
        // 先同步把锁上了（runQuiet 内部第一个 await 之前就上锁），再重画：重画时发送按钮才会禁用
        const run = api.generator.runQuiet({
            appId: 'chat',
            instruction,
            onDone: text => {
                const t = findTopic(api, topicId);
                if (!t) { api.toast(T.toast.topicGone); return; }
                const ok = api.store.mutate(d => {
                    const x = d.chat.topics.find(y => y.id === topicId);
                    x.messages.push({ id: api.store.id(), role: 'bot', content: text, ts: Date.now() });
                    x.updatedAt = Date.now();
                });
                if (!ok) throw new Error(T.chat.notReady); // 数据还在读，不能悄悄吞掉这条回复
            },
        });
        api.render();
        const res = await run;
        pending = null;
        if (res.discarded) api.toast(T.toast.chatSwitched, 'error');
        else if (!res.ok && !res.skipped) lastError = { topicId, chatId, message: res.error };
        forceBottom = true;
        api.render();
    }

    function addUserMessage(api, topic, text) {
        return api.store.mutate(() => {
            const now = Date.now();
            topic.messages.push({ id: api.store.id(), role: 'user', content: text, ts: now });
            topic.updatedAt = now;
            topic.draft = '';
            if (!topic.name && !topic.named) topic.name = autoName(text);
        });
    }

    const actions = {
        'open-topic'(el, api) { api.nav.push({ app: 'chat', type: 'chat', topicId: el.dataset.id }); },
        'new-topic'(el, api) {
            if (api.store.status.loading) { api.toast(T.status.loading); return; }
            const now = Date.now();
            const topic = { id: api.store.id(), name: '', named: false, draft: '', createdAt: now, updatedAt: now, messages: [] };
            if (!api.store.mutate(d => { d.chat.topics.push(topic); })) { api.toast(T.toast.noChat, 'error'); return; }
            api.nav.push({ app: 'chat', type: 'chat', topicId: topic.id });
        },
        async rename(el, api) {
            const t = findTopic(api, el.dataset.id || api.nav.top().topicId); if (!t) return;
            const v = await api.ask({ title: T.chat.renameTitle, label: T.chat.renameLabel, value: topicTitle(t), okText: T.ok });
            if (v == null) return;
            const name = v.trim();
            if (!name) return;
            // await 期间服务端合并可能换掉了整份数据对象，所以这里按 id 重新取，不用 await 之前拿到的引用
            api.store.mutate(d => {
                const x = d.chat.topics.find(y => y.id === t.id);
                if (x) { x.name = name; x.named = true; x.updatedAt = Date.now(); }
            });
            api.render();
        },
        async 'delete-topic'(el, api) {
            const id = el.dataset.id || api.nav.top().topicId;
            const t = findTopic(api, id); if (!t) return;
            if (!(await api.confirm({ title: T.chat.deleteTopic, message: T.chat.deleteTopicAsk(topicTitle(t)), okText: T.delete, danger: true }))) return;
            api.store.mutate(d => { d.chat.topics = d.chat.topics.filter(x => x.id !== id); api.store.tombstone(id); });
            if (api.nav.top().type === 'chat') api.nav.back(); else api.render();
        },
        menu(el, api) { api.shadow.querySelector('.pd-menu')?.classList.toggle('open'); },
        export(el, api) {
            const t = findTopic(api, api.nav.top().topicId); if (!t) return;
            const names = api.names();
            api.download(exportFileName(t, names), buildExport(t, names));
            api.toast(T.toast.exported);
        },
        send(el, api) {
            const top = api.nav.top();
            const topic = findTopic(api, top.topicId); if (!topic) return;
            const input = api.shadow.querySelector('.pd-composer-input');
            const text = input?.value.trim();
            if (!text) return;
            if (busy(api)) { api.toast(T.chat.busyOther); return; }
            if (!addUserMessage(api, topic, text)) { api.toast(T.chat.notReady, 'error'); return; } // 输入框里的字原样留着
            input.value = ''; input.style.height = 'auto';
            longDismissed.add(topic.id);
            generateFor(api, topic.id);
        },
        retry(el, api) { generateFor(api, api.nav.top().topicId); },
        async copy(el, api) {
            const m = findMsg(api, el.dataset.id); if (m) await api.copy(m.content, el);
        },
        pin(el, api) {
            const m = findMsg(api, el.dataset.id); if (!m) return;
            if (addNote(api.store, { text: m.content, source: 'chat' })) api.toast(T.toast.pinned);
        },
        ...makeCodeActions({ source: 'chat', findText: (api, id) => findMsg(api, id)?.content }),
        /** 航线草稿卡上的「钉成航线」：变成航线 app 里的草稿，跳过去看。 */
        'route-draft'(el, api) {
            const m = findMsg(api, el.dataset.ref); if (!m) return;
            const code = extractCodeBlocks(m.content)[Number(el.dataset.block)];
            if (code == null || !draftFromChat(api, code)) { api.toast(T.route.parseFailed, 'error'); return; }
            api.nav.push({ app: 'route', type: 'main' });
        },
        edit(el, api) { editingMsgId = el.dataset.id; api.render(); const ta = api.shadow.querySelector('.pd-edit-input'); if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; } },
        'edit-cancel'(el, api) { editingMsgId = null; api.render(); },
        'edit-save'(el, api) {
            const topic = findTopic(api, api.nav.top().topicId); if (!topic) return;
            const i = topic.messages.findIndex(m => m.id === el.dataset.id); if (i < 0) return;
            const text = api.shadow.querySelector('.pd-edit-input')?.value.trim();
            if (!text) return;
            if (busy(api)) { api.toast(T.chat.busyOther); return; }
            editingMsgId = null;
            api.store.mutate(() => {
                const m = topic.messages[i];
                for (const dead of topic.messages.slice(i + 1)) api.store.tombstone(dead.id);
                topic.messages.length = i + 1;
                m.content = text; m.ts = Date.now(); topic.updatedAt = m.ts;
            });
            generateFor(api, topic.id);
        },
        regen(el, api) {
            const topic = findTopic(api, api.nav.top().topicId); if (!topic) return;
            const last = topic.messages[topic.messages.length - 1];
            if (!last || last.role !== 'bot' || busy(api)) return;
            api.store.mutate(() => { topic.messages.pop(); api.store.tombstone(last.id); topic.updatedAt = Date.now(); });
            generateFor(api, topic.id);
        },
        async 'delete-from'(el, api) {
            const topic = findTopic(api, api.nav.top().topicId); if (!topic) return;
            const i = topic.messages.findIndex(m => m.id === el.dataset.id); if (i < 0) return;
            const n = topic.messages.length - i;
            if (!(await api.confirm({ title: T.chat.deleteFrom, message: T.chat.deleteFromAsk(n), okText: T.delete, danger: true }))) return;
            api.store.mutate(d => {
                const x = d.chat.topics.find(y => y.id === topic.id);
                if (!x) return;
                const at = x.messages.findIndex(m => m.id === el.dataset.id);
                if (at < 0) return;
                for (const dead of x.messages.slice(at)) api.store.tombstone(dead.id);
                x.messages.length = at; x.updatedAt = Date.now();
            });
            if (lastError?.topicId === topic.id) lastError = null;
            forceBottom = true;
            api.render();
        },
        'dismiss-long'(el, api) { longDismissed.add(api.nav.top().topicId); api.render(); },
    };

    function findMsg(api, id) {
        for (const t of api.store.data?.chat.topics || []) { const m = t.messages.find(x => x.id === id); if (m) return m; }
        return null;
    }

    return {
        id: 'chat',
        label: T.apps.chat,
        tone: 'lilac',
        icon: ICON_APP_CHAT,
        enabled: true,
        home: 'topics',
        skinUrl: CHAT_SKIN_URL,

        /** 进 app：只有一个话题时直接进对话（返回仍落在话题列表）。 */
        open(api) {
            const list = sortedTopics(api);
            const stack = [{ app: 'chat', type: 'topics' }];
            if (list.length === 1) stack.push({ app: 'chat', type: 'chat', topicId: list[0].id });
            api.nav.pushMany(stack);
        },
        reset() { pending = null; lastError = null; editingMsgId = null; longDismissed = new Set(); forceBottom = false; },

        screens: {
            topics: {
                render(_s, api) {
                    return `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.chat.title}</div><button class="pd-icon-btn" data-action="chat:new-topic" title="${T.chat.newTopicBtn}">${ICON_PLUS}</button></div>
                    <div class="pd-scroll pd-topics">${topicsListHtml(api)}</div>`;
                },
                refresh(el, _s, api) {
                    const box = el.querySelector('.pd-topics'); if (!box) return false;
                    const top = box.scrollTop; box.innerHTML = topicsListHtml(api); box.scrollTop = top; return true;
                },
            },
            chat: {
                initialScroll: 'bottom',
                render(screen, api) {
                    const topic = findTopic(api, screen.topicId);
                    if (!topic) return `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.chat.title}</div></div><div class="pd-empty">${T.toast.topicGone}</div>`;
                    return `<div class="pd-header">
                        <button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button>
                        <div class="pd-header-title">${escapeHtml(topicTitle(topic))}</div>
                        <button class="pd-icon-btn" data-action="chat:menu" title="${T.chat.menu}" aria-haspopup="true">${ICON_MORE}</button>
                        <div class="pd-menu" role="menu">
                            <button data-action="chat:export" role="menuitem">${ICON_EXPORT}${T.chat.exportTopic}</button>
                            <button data-action="chat:rename" role="menuitem">${ICON_EDIT}${T.chat.renameTitle}</button>
                            <button data-action="chat:delete-topic" role="menuitem" class="danger">${ICON_TRASH}${T.chat.deleteTopic}</button>
                        </div></div>
                    <div class="pd-scroll pd-msgs">${msgsHtml(api, topic)}</div>
                    <div class="pd-foot">
                        <div class="pd-notice">${noticeHtml(topic)}</div>
                        <div class="pd-composer">
                            <textarea class="pd-composer-input" rows="1" data-topic="${escapeHtml(topic.id)}" data-oninput="chat:draft" data-onkey="chat:composer-key" placeholder="${T.chat.placeholder}">${escapeHtml(topic.draft || '')}</textarea>
                            <button class="pd-send" data-action="chat:send" title="${T.chat.send}" aria-label="${T.chat.send}" ${sendDisabled(api) ? 'disabled' : ''}>${ICON_SEND}</button>
                        </div>
                    </div>`;
                },
                mounted(el) {
                    const ta = el.querySelector('.pd-composer-input');
                    if (ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; }
                    forceBottom = false;
                },
                /** 同一个话题内的更新只换消息区，不动输入框（否则打字到一半会丢焦点、软键盘收起）。 */
                refresh(el, screen, api) {
                    const topic = findTopic(api, screen.topicId);
                    const box = el.querySelector('.pd-msgs');
                    if (!topic || !box) return false;
                    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
                    const keep = box.scrollTop;
                    box.innerHTML = msgsHtml(api, topic);
                    el.querySelector('.pd-header-title').textContent = topicTitle(topic);
                    el.querySelector('.pd-notice').innerHTML = noticeHtml(topic);
                    const send = el.querySelector('.pd-send'); if (send) send.disabled = sendDisabled(api);
                    if (forceBottom || nearBottom) scrollToBottom(el); else box.scrollTop = keep;
                    forceBottom = false;
                    if (editingMsgId) el.querySelector('.pd-edit-input')?.focus();
                    return true;
                },
            },
        },

        inputs: {
            autosize(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 160) + 'px'; },
            draft(el, api) {
                el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px';
                const t = findTopic(api, el.dataset.topic);
                // 草稿只存本机、不触发服务端保存；收起/切聊天/页面隐藏时的落盘会一并带上
                if (t) api.store.mutate(() => { t.draft = el.value; }, { server: false });
            },
        },
        keys: {
            'composer-key'(ev, el, api) {
                if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
                if (matchMedia('(pointer: coarse)').matches) return; // 手机上回车换行，点按钮发送
                ev.preventDefault();
                actions.send(el, api);
            },
            'edit-key'(ev, el, api) {
                if (ev.key === 'Escape') { ev.preventDefault(); actions['edit-cancel'](el, api); }
            },
        },
        actions,
    };
}
