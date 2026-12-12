// 试衣间用的最小酒馆：顶替 ../../../../script.js（harness.html 里用 import map 把 /script.js 指到这里），
// 并在页面上装一个内存版的文件服务（/api/files/upload 与 /user/files/*）。
// 这是开发自查，不代表真机，也不代表真酒馆。

const listeners = {};
export const event_types = { CHAT_CHANGED: 'chat_id_changed' };
export const eventSource = {
    on(ev, cb) { (listeners[ev] ||= []).push(cb); },
    async emit(ev, ...a) { for (const cb of [...(listeners[ev] || [])]) await cb(...a); },
};

export const mock = {
    chat: { id: 'chat-A', name1: '林夏', name2: '沈砚', floors: 13, mes: {}, meta: {} }, // floors：主聊天里有多少层楼（getContext().chat.length），小剧场/下一步据此记「第几楼时」
    // mes：某一楼当前显示的正文（模拟 swipe / 重写），没写的楼是「第 N 楼」；meta：chat_metadata（分支聊天有 main_chat）
    gen: { mode: 'ok', delay: 30, calls: [], held: null, n: 0, reply: null },
    server: { files: new Map(), failSave: false, failRead: false, uploads: 0, reads: 0, log: [], badHeaders: 0 },
    reset() {
        this.chat.floors = 13; this.chat.mes = {}; this.chat.meta = {};
        this.gen.mode = 'ok'; this.gen.calls = []; this.gen.held = null; this.gen.n = 0; this.gen.reply = null;
        Object.assign(this.server, { files: new Map(), failSave: false, failRead: false, uploads: 0, reads: 0, log: [], badHeaders: 0 });
    },
    async switchChat(id) { this.chat.id = id; await eventSource.emit(event_types.CHAT_CHANGED, id); },
    /** hold 模式下放行 / 让它失败 */
    release(text) { const h = this.gen.held; this.gen.held = null; h?.res(text); },
    fail(msg) { const h = this.gen.held; this.gen.held = null; h?.rej(new Error(msg)); },
};
window.__mock = mock;

export function getCurrentChatId() { return mock.chat.id; }
export function getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'mock-token' }; }

const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function generateQuietPrompt({ quietPrompt } = {}) {
    const g = mock.gen;
    g.calls.push(quietPrompt);
    g.n++;
    if (g.mode === 'hold') return new Promise((res, rej) => { g.held = { res, rej }; });
    await sleep(g.delay);
    if (g.mode === 'fail') throw new Error('API 返回 429：请求过于频繁（模拟）');
    if (g.mode === 'empty') return '   ';
    return g.reply ? g.reply(quietPrompt, g.n) : `（模拟回复 ${g.n}）这一段先放一放，等第三章再回收。`;
}

// ── 酒馆上下文 ──
const AVATAR = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#a7d2e0"/><circle cx="20" cy="16" r="7" fill="#fdfcfc"/><path d="M6 40c2-10 10-12 14-12s12 2 14 12z" fill="#fdfcfc"/></svg>');
window.SillyTavern = {
    getContext: () => ({
        name1: mock.chat.name1, name2: mock.chat.name2,
        chat: Array.from({ length: mock.chat.floors }, (_, i) => ({ mes: mock.chat.mes[i] ?? `第 ${i} 楼` })),
        chatMetadata: mock.chat.meta,
        characters: [{ avatar: 'mock.png' }], characterId: 0,
        getThumbnailUrl: () => AVATAR,
    }),
};

// ── 内存文件服务（照 src/endpoints/files.js 的校验和 users.js 的静态路由）──
const realFetch = window.fetch.bind(window);
const NAME_OK = /^[a-zA-Z0-9_\-.]+$/;
window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const s = mock.server;
    if (url.startsWith('/api/files/upload')) {
        const h = init.headers || {};
        if (!h['X-CSRF-Token'] || !String(h['Content-Type'] || '').includes('json')) s.badHeaders++;
        await sleep(15);
        if (s.failSave === 'network') throw new TypeError('Failed to fetch');
        if (s.failSave) return new Response(typeof s.failSave === 'string' ? s.failSave : 'No space left on device（模拟）', { status: 500 });
        const body = JSON.parse(init.body);
        if (!body.name) return new Response('No upload name specified', { status: 400 });
        if (!body.data) return new Response('No upload data specified', { status: 400 });
        if (!NAME_OK.test(body.name) || body.name.startsWith('.')) return new Response('Illegal character in filename; only alphanumeric, \'_\', \'-\' are accepted.', { status: 400 });
        const bin = atob(body.data);
        const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
        s.files.set(body.name, new TextDecoder().decode(bytes));
        s.uploads++;
        s.log.push(`upload ${body.name}`);
        return new Response(JSON.stringify({ path: `/user/files/${body.name}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith('/user/files/')) {
        s.reads++;
        await sleep(10);
        if (s.failRead === 'network') throw new TypeError('Failed to fetch');
        if (s.failRead) return new Response('boom', { status: 500 });
        const name = decodeURIComponent(url.slice('/user/files/'.length).split('?')[0]);
        if (!s.files.has(name)) return new Response('Not Found', { status: 404 });
        return new Response(s.files.get(name), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(input, init);
};
