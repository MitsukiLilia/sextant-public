// 存储：一个聊天一个文件，放在酒馆服务端的用户文件目录里（POST /api/files/upload，GET /user/files/<名字>）。
// 浏览器里的 IndexedDB 只是本地副本：服务端读不到时顶上，保存失败时兜底。
//
// 几条不能破的规矩：
// 1. 读失败（网络错误）和文件不存在是两回事。前者绝不当成空数据，更不能随后用空数据覆盖服务端。
// 2. 每次保存前先读服务端的 savedAt；比本地上次读到的新，就先合并再写，不整份覆盖。
// 3. 保存失败必须让界面知道（status.unsaved + reason），下一次改动自动重试，绝不假装成功。

export const FILE_VERSION = 1;
const FILES_BASE = '/user/files/';
const DEBOUNCE_MS = 800;
const LOCAL_DEBOUNCE_MS = 250;
const TOMB_TTL = 30 * 24 * 3600 * 1000;
/** 「下一步」最多留几批；再多就挤掉最旧的（并记墓碑）。 */
export const MAX_NEXT_ROUNDS = 5;
const DB_NAME = 'sextant';

// ── 纯函数 ──

/** 53 位字符串哈希（cyrb53）。文件名只用 ASCII，聊天 id 里常有中文、空格和冒号。 */
export function hashString(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
export function fileNameFor(chatId) { return `sextant-${hashString(String(chatId))}.json`; }

export function makeId() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }

export function emptyData(chatId) {
    return {
        version: FILE_VERSION, chatId, savedAt: 0, chat: { topics: [] }, notes: [],
        theater: [], next: { rounds: [] }, drafts: { theater: '', next: '' }, route: emptyRoute(), tomb: {},
    };
}

/** 航线的游标移动记录（moves）最多留几条。 */
export const MAX_ROUTE_MOVES = 20;

/**
 * 航线：一个聊天一份。stages 是有序的段，current 是「现在」指向的段 id。
 * updatedAt 只在正式航线（段、现在、移动记录）改动时更新；草稿、提示条（ask / askNo）不动它，
 * 这样「出草稿之后正式航线有没有被改过」（draft.base）才比得出来。
 */
export function emptyRoute() {
    return { stages: [], current: null, moves: [], ask: null, askNo: null, draft: null, updatedAt: 0 };
}

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
const numOrNull = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
function normalizeStages(list) {
    return Array.isArray(list)
        ? list.filter(s => s && typeof s === 'object' && s.id).map(s => ({
            id: String(s.id), time: str(s.time), title: str(s.title), result: str(s.result),
            scene: str(s.scene), motto: str(s.motto), why: str(s.why),
        }))
        : [];
}
export function normalizeRoute(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const out = emptyRoute();
    out.stages = normalizeStages(r.stages);
    out.current = out.stages.some(s => s.id === r.current) ? r.current : null;
    out.moves = (Array.isArray(r.moves) ? r.moves.filter(m => m && typeof m === 'object') : [])
        .map(m => ({ to: m.to ?? null, floor: numOrNull(m.floor), sig: str(m.sig), by: m.by === 'confirm' ? 'confirm' : 'author', at: Number(m.at) || 0 }))
        .slice(-MAX_ROUTE_MOVES);
    out.ask = r.ask && typeof r.ask === 'object' && r.ask.to ? { to: String(r.ask.to), floor: numOrNull(r.ask.floor), sig: str(r.ask.sig), at: Number(r.ask.at) || 0 } : null;
    out.askNo = r.askNo && typeof r.askNo === 'object' && numOrNull(r.askNo.floor) != null ? { floor: Number(r.askNo.floor) } : null;
    const dStages = normalizeStages(r.draft?.stages);
    out.draft = r.draft && typeof r.draft === 'object' && dStages.length
        ? { stages: dStages, from: r.draft.from === 'chat' ? 'chat' : 'route', base: Number(r.draft.base) || 0, keepUntil: r.draft.keepUntil ?? null, at: Number(r.draft.at) || 0 }
        : null;
    out.updatedAt = Number(r.updatedAt) || 0;
    return out;
}

/** 读进来的数据补齐缺字段，别让旧文件或手改过的文件把界面搞崩。 */
export function normalizeData(raw, chatId) {
    const d = raw && typeof raw === 'object' ? raw : {};
    const out = emptyData(d.chatId ?? chatId);
    out.savedAt = Number(d.savedAt) || 0;
    out.chat = { topics: Array.isArray(d.chat?.topics) ? d.chat.topics.filter(t => t && t.id).map(t => ({ ...t, messages: Array.isArray(t.messages) ? t.messages.filter(m => m && m.id) : [] })) : [] };
    out.notes = Array.isArray(d.notes) ? d.notes.filter(n => n && n.id) : [];
    out.theater = sortNewestFirst(Array.isArray(d.theater) ? d.theater.filter(x => x && x.id) : []);
    // 旧文件里 next 是 {}；补成 { rounds: [] }，最多留 MAX_NEXT_ROUNDS 批
    const rounds = Array.isArray(d.next?.rounds) ? d.next.rounds.filter(r => r && r.id) : [];
    out.next = { rounds: sortNewestFirst(rounds).slice(0, MAX_NEXT_ROUNDS) };
    out.drafts = {
        theater: typeof d.drafts?.theater === 'string' ? d.drafts.theater : '',
        next: typeof d.drafts?.next === 'string' ? d.drafts.next : '',
    };
    out.route = normalizeRoute(d.route); // 旧文件没有 route：补成空航线
    out.tomb = d.tomb && typeof d.tomb === 'object' ? d.tomb : {};
    return out;
}

/** 新的在前（按 createdAt）。sort 是稳定的，时间相同保持原相对顺序。 */
function sortNewestFirst(list) { return [...list].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)); }

const stamp = x => Number(x?.updatedAt ?? x?.ts ?? x?.createdAt ?? 0) || 0;

/** 按条目 id 取并集，同 id 取较新的；顺序以 primary 为准，只在对方有的条目追加到最后。 */
function unionById(primary, secondary, pick) {
    const map = new Map();
    for (const it of secondary) map.set(it.id, it);
    const out = [];
    const seen = new Set();
    for (const it of primary) {
        const other = map.get(it.id);
        out.push(other ? pick(it, other) : it);
        seen.add(it.id);
    }
    for (const it of secondary) if (!seen.has(it.id)) out.push(it);
    return out;
}
const newer = (a, b) => (stamp(b) > stamp(a) ? b : a);

function mergeTopic(a, b) {
    const win = newer(a, b);
    const messages = unionById(a.messages || [], b.messages || [], newer);
    messages.sort((x, y) => (x.ts || 0) - (y.ts || 0)); // sort 是稳定的，同 ts 保持原相对顺序
    return { ...win, messages };
}

/** 合并两份数据。local 是「我这边有、而且要保留」的一份，remote 是服务端读到的。 */
export function mergeData(remote, local) {
    const tomb = { ...(remote.tomb || {}) };
    for (const [id, at] of Object.entries(local.tomb || {})) tomb[id] = Math.max(tomb[id] || 0, at);
    const alive = it => !(tomb[it.id] >= stamp(it));
    const topics = unionById(local.chat.topics, remote.chat.topics, mergeTopic)
        .filter(alive)
        .map(t => ({ ...t, messages: t.messages.filter(alive) }));
    const notes = unionById(local.notes, remote.notes, newer).filter(alive);
    const theater = sortNewestFirst(unionById(local.theater || [], remote.theater || [], newer).filter(alive));
    // 下一步：按 id 并集、取较新、过墓碑；新的在前，只留 5 批。被挤掉的记墓碑，别的设备上的旧副本不会把它们带回来。
    const allRounds = sortNewestFirst(unionById(local.next?.rounds || [], remote.next?.rounds || [], newer).filter(alive));
    const rounds = allRounds.slice(0, MAX_NEXT_ROUNDS);
    for (const dead of allRounds.slice(MAX_NEXT_ROUNDS)) tomb[dead.id] = Math.max(tomb[dead.id] || 0, Date.now());
    const cutoff = Date.now() - TOMB_TTL;
    for (const id of Object.keys(tomb)) if (tomb[id] < cutoff) delete tomb[id];
    return {
        ...remote, ...local,
        version: FILE_VERSION,
        chatId: local.chatId ?? remote.chatId,
        savedAt: Math.max(remote.savedAt || 0, local.savedAt || 0),
        chat: { topics }, notes, theater,
        next: { rounds },
        drafts: { theater: '', next: '', ...(remote.drafts || {}), ...(local.drafts || {}) }, // 草稿取本地那份
        // 航线整体按 updatedAt 取较新的一份，不逐段合并；一样新时取本地那份
        route: (Number(remote.route?.updatedAt) || 0) > (Number(local.route?.updatedAt) || 0) ? (remote.route || emptyRoute()) : (local.route || emptyRoute()),
        tomb,
    };
}

/** 旧版把讨论记录放在 localStorage 的 pd_history_<chatId>，导入成第一个话题。 */
export function importLegacy(chatId, storage) {
    let raw;
    try { raw = JSON.parse(storage?.getItem(`pd_history_${chatId}`) || 'null'); } catch { return null; }
    if (!Array.isArray(raw) || !raw.length) return null;
    const now = Date.now();
    const messages = raw
        .filter(m => m && typeof m.content === 'string' && m.content.trim())
        .map((m, i) => ({ id: makeId() + i, role: m.role === 'user' ? 'user' : 'bot', content: m.content, ts: Number(m.ts) || now + i }));
    if (!messages.length) return null;
    const d = emptyData(chatId);
    d.chat.topics.push({
        id: makeId(), name: '以前的讨论', named: true, draft: '', createdAt: messages[0].ts,
        updatedAt: messages[messages.length - 1].ts, messages,
    });
    return d;
}

// ── IndexedDB 本地副本 ──

let dbPromise = null;
function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('docs', { keyPath: 'chatId' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
}
async function idbGet(chatId) {
    try {
        const db = await openDB();
        return await new Promise((resolve, reject) => {
            const r = db.transaction('docs', 'readonly').objectStore('docs').get(chatId);
            r.onsuccess = () => resolve(r.result || null);
            r.onerror = () => reject(r.error);
        });
    } catch { return null; }
}
async function idbPut(rec) {
    try {
        const db = await openDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction('docs', 'readwrite');
            tx.objectStore('docs').put(rec);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
        return true;
    } catch { return false; }
}

function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

// ── store ──

/**
 * @param {{getRequestHeaders:()=>object, legacyStorage?:Storage, fetchImpl?:typeof fetch}} env
 */
export function createStore(env) {
    const doFetch = (...a) => (env.fetchImpl || fetch)(...a);
    const listeners = { status: new Set(), data: new Set() };
    let doc = null; // 当前聊天的文档；切聊天时旧文档带着自己的保存流程在后台收尾，互不串

    function emit(kind) { for (const cb of listeners[kind]) { try { cb(); } catch (e) { console.error('[Sextant]', e); } } }

    function newDoc(chatId) {
        return {
            chatId, name: fileNameFor(chatId), data: emptyData(chatId), url: null,
            lastSeen: 0, rev: 0, dirty: false, loading: true, imported: false,
            usingLocal: false, readFailed: false, readError: '',
            unsaved: false, reason: '',
            timer: null, localTimer: null, saving: null, again: false,
        };
    }

    function statusOf(d) {
        if (!d) return { chatId: null, ready: false, loading: false, unsaved: false, reason: '', usingLocal: false, readFailed: false, readError: '', imported: false };
        return { chatId: d.chatId, ready: !d.loading, loading: d.loading, unsaved: d.unsaved, reason: d.reason, usingLocal: d.usingLocal, readFailed: d.readFailed, readError: d.readError, imported: d.imported };
    }

    async function readServer(d) {
        const url = `${d.url || FILES_BASE + d.name}${(d.url || '').includes('?') ? '&' : '?'}_=${Date.now()}`;
        let res;
        try { res = await doFetch(url, { cache: 'no-store', credentials: 'same-origin' }); }
        catch (e) { return { state: 'error', message: `网络错误：${e?.message || e}` }; }
        if (res.status === 404) return { state: 'missing' };
        if (!res.ok) return { state: 'error', message: `服务端返回 ${res.status}` };
        try {
            const text = await res.text();
            const parsed = JSON.parse(text);
            if (parsed.chatId != null && parsed.chatId !== d.chatId) return { state: 'error', message: '文件名撞了：这份文件属于另一个聊天，没有读取' };
            return { state: 'ok', data: normalizeData(parsed, d.chatId) };
        } catch (e) { return { state: 'error', message: `文件内容读不懂：${e?.message || e}` }; }
    }

    async function upload(d, text) {
        let res;
        try {
            res = await doFetch('/api/files/upload', { method: 'POST', headers: env.getRequestHeaders(), body: JSON.stringify({ name: d.name, data: toBase64(text) }) });
        } catch (e) { throw new Error(`网络错误：${e?.message || e}`); }
        if (!res.ok) {
            let body = '';
            try { body = (await res.text()).slice(0, 160); } catch { /* 取不到原因就只报状态码 */ }
            throw new Error(`上传失败（${res.status}）${body ? '：' + body : ''}`);
        }
        try { const j = await res.json(); if (j?.path) d.url = j.path; } catch { /* 响应体不是 JSON 也不影响保存本身 */ }
    }

    function localRecord(d) { return { chatId: d.chatId, data: d.data, dirty: d.dirty, rev: d.rev, at: Date.now() }; }
    function scheduleLocal(d) {
        clearTimeout(d.localTimer);
        d.localTimer = setTimeout(() => { idbPut(localRecord(d)); }, LOCAL_DEBOUNCE_MS);
    }

    async function load(d) {
        const local = await idbGet(d.chatId);
        const srv = await readServer(d);
        if (srv.state === 'ok') {
            if (local?.dirty && local.data) { d.data = mergeData(srv.data, normalizeData(local.data, d.chatId)); d.dirty = true; }
            else d.data = srv.data;
            d.lastSeen = srv.data.savedAt;
        } else if (srv.state === 'missing') {
            if (local?.data) { d.data = normalizeData(local.data, d.chatId); d.dirty = true; }
            else {
                const legacy = importLegacy(d.chatId, env.legacyStorage);
                if (legacy) { d.data = legacy; d.dirty = true; d.imported = true; }
            }
        } else {
            d.readError = srv.message;
            if (local?.data) { d.data = normalizeData(local.data, d.chatId); d.usingLocal = true; d.dirty = !!local.dirty; }
            else d.readFailed = true;
        }
        d.loading = false;
        if (d.dirty) { scheduleLocal(d); scheduleSave(d); }
    }

    function scheduleSave(d, delay = DEBOUNCE_MS) {
        clearTimeout(d.timer);
        d.timer = setTimeout(() => { save(d); }, delay);
    }

    /** 立即保存；已有一轮在跑就排一轮追加。返回的 Promise 在所有排队的轮次结束后兑现。 */
    function save(d) {
        clearTimeout(d.timer);
        if (d.saving) { d.again = true; return d.saving; }
        d.saving = (async () => {
            try {
                do {
                    d.again = false;
                    if (!d.dirty && !d.unsaved) break;
                    const rev0 = d.rev;
                    await idbPut(localRecord(d));
                    try {
                        const srv = await readServer(d);
                        if (srv.state === 'error') throw new Error(`先读服务端失败，为避免覆盖没有写入（${srv.message}）`);
                        if (srv.state === 'ok') {
                            d.readFailed = false; d.usingLocal = false; d.readError = '';
                            if (srv.data.savedAt > d.lastSeen) {
                                d.data = mergeData(srv.data, d.data);
                                emit('data');
                            }
                        }
                        d.data.savedAt = Math.max(Date.now(), d.lastSeen + 1, srv.state === 'ok' ? srv.data.savedAt + 1 : 0);
                        d.data.chatId = d.chatId;
                        await upload(d, JSON.stringify(d.data));
                        d.lastSeen = d.data.savedAt;
                        if (d.rev === rev0) { d.dirty = false; d.unsaved = false; d.reason = ''; idbPut(localRecord(d)); }
                        else d.again = true; // 上传途中又有改动，再来一轮
                    } catch (e) {
                        d.unsaved = true; d.reason = e?.message || String(e);
                        console.warn('[Sextant] 保存失败：', d.reason);
                        break;
                    }
                } while (d.again);
            } finally {
                d.saving = null;
                if (d === doc) emit('status');
            }
        })();
        if (d === doc) emit('status');
        return d.saving;
    }

    const api = {
        /** 切到某个聊天；null = 没有聊天。先让旧文档立即落盘（不等），再读新的。 */
        async open(chatId) {
            const prev = doc;
            if (prev && (prev.dirty || prev.unsaved)) save(prev);
            if (!chatId) { doc = null; emit('status'); emit('data'); return statusOf(null); }
            const d = newDoc(chatId);
            doc = d;
            emit('status');
            await load(d);
            if (doc === d) { emit('status'); emit('data'); }
            return statusOf(d);
        },
        get chatId() { return doc?.chatId ?? null; },
        get data() { return doc?.data ?? null; },
        get status() { return statusOf(doc); },
        /** 改数据的唯一入口。server=false 用于草稿这类高频小改动：只存本机，等下次落盘一起上去。 */
        mutate(fn, { server = true } = {}) {
            const d = doc;
            if (!d || d.loading) return false;
            fn(d.data);
            d.rev++; d.dirty = true;
            scheduleLocal(d);
            if (server) scheduleSave(d);
            return true;
        },
        tombstone(id) { if (doc) doc.data.tomb[id] = Date.now(); },
        /** 收起面板、切聊天、页面隐藏时调用。 */
        flush() {
            const d = doc;
            if (!d) return Promise.resolve();
            if (d.dirty || d.unsaved) return save(d);
            return Promise.resolve();
        },
        /** 重新读一次服务端（读失败后的「重试」）。 */
        async reload() {
            const d = doc;
            if (!d) return;
            if (d.dirty) { await save(d); emit('status'); emit('data'); return; }
            const srv = await readServer(d);
            if (srv.state === 'ok') { d.data = srv.data; d.lastSeen = srv.data.savedAt; d.readFailed = false; d.usingLocal = false; d.readError = ''; }
            else if (srv.state === 'error') d.readError = srv.message;
            emit('status'); emit('data');
        },
        on(kind, cb) { listeners[kind].add(cb); return () => listeners[kind].delete(cb); },
        /** 只读另一个聊天的文件（分支聊天「从原聊天带过来」用），不切换、不写。读不到（不存在、出错）返回 null。 */
        async peek(chatId) {
            if (!chatId) return null;
            const srv = await readServer({ chatId, name: fileNameFor(chatId), url: null });
            return srv.state === 'ok' ? srv.data : null;
        },
        id: makeId,
    };
    return api;
}
