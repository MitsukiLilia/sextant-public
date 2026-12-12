// 航线的纯函数：格式解析、指令片段、游标（「现在」）的移动与「依据消失」判断。
// 航线 app、下一步、聊天三处共用；这里不碰界面，也不调模型。
import { hashString, MAX_ROUTE_MOVES } from '../../core/store.js';
import { currentFloor } from '../../core/format.js';

const KEYS = { 时间: 'time', 结果: 'result', 场景: 'scene', 题记: 'motto', 思考: 'why' };
/** 段的文字字段，按显示和输出的顺序。 */
export const STAGE_FIELDS = [['time', '时间'], ['result', '结果'], ['scene', '场景'], ['motto', '题记'], ['why', '思考']];

const HEADING = /^#{1,4}\s*(.*?)\s*#*$/;
const FIELD = /^(?:[-*]\s+)?\**\s*(时间|结果|场景|题记|思考)\s*\**\s*[:：]\s*\**\s*(.*?)\s*$/;

function cleanTitle(t) {
    return String(t)
        .replace(/^\*\*(.+)\*\*$/, '$1')
        .replace(/^第\s*\d+\s*段\s*[:：、.．]?\s*/, '')
        .replace(/^[《「『](.+)[》」』]$/, '$1')
        .trim();
}

/**
 * 把模型写的航线（D1 格式）解析成段。宽容：## 前后的空白、全角半角冒号、字段顺序、加粗、
 * 缺题记和思考都认；字段可以续到下一行，空行结束。没有标题或没有结果的段丢掉。
 * @param {string} text
 * @param {()=>string} makeId 给每段发 id
 */
export function parseRoute(text, makeId) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const stages = [];
    let cur = null, field = null;
    for (const raw of lines) {
        const line = raw.trim();
        if (/^```/.test(line)) { field = null; continue; }
        let m;
        if ((m = HEADING.exec(line))) {
            cur = { title: cleanTitle(m[1]), time: '', result: '', scene: '', motto: '', why: '' };
            stages.push(cur); field = null;
            continue;
        }
        if (!cur) continue;
        if ((m = FIELD.exec(line))) {
            field = KEYS[m[1]];
            const v = m[2].replace(/\*\*$/, '').trim();
            cur[field] = cur[field] ? `${cur[field]}\n${v}` : v;
            continue;
        }
        if (!line) { field = null; continue; }
        if (field) cur[field] = cur[field] ? `${cur[field]}\n${line}` : line;
    }
    return stages
        .filter(s => s.title && s.result)
        .map(s => ({ id: makeId ? makeId() : '', time: s.time, title: s.title, result: s.result, scene: s.scene, motto: s.motto, why: s.why }));
}

/** 一段写成 D1 格式（给模型看的「保留的段」）。空字段不写。 */
export function stageToFormat(s) {
    return [`## ${s.title}`, ...STAGE_FIELDS.filter(([k]) => s[k]).map(([k, label]) => `${label}：${s[k]}`)].join('\n');
}

/** 「复制这一段」：纯文字，第一行「第 N 段 标题」，后面是有内容的字段。 */
export function stageToPlain(s, no) {
    return [`第 ${no} 段 ${s.title}`, ...STAGE_FIELDS.filter(([k]) => s[k]).map(([k, label]) => `${label}：${s[k]}`)].join('\n');
}

export const indexOfStage = (route, id) => (id ? (route?.stages || []).findIndex(s => s.id === id) : -1);

// ── 指令 ──

// 排航线 / 重排的指令，逐字使用。重排而且有保留的段时，在「- 还没回收的伏笔」之前插入 REPLAN_SEGMENT。
export const PLAN_TEMPLATE = `【排航线】
以下不是续写故事的请求。作者请你作为一起创作的同伴，排一条接下来的故事航线。

航线由若干「段」组成。一段是一个阶段，也就是一段局面，不是一件事；段数看素材而定，一般 4～8 段，不要凑数。平静的日常、关系的变化也可以单独成为一段，不必每段都有冲突。

每一段按下面的样子写，段与段之间空一行：

## 段标题
时间：这一段大概在什么时候，比如「接下来几天」「约一周后」
结果：这一段可能走到的局面
场景：可以推动的行动和场合
题记：一句话，不复述场景
思考：这一段为什么放在这里

- 还没回收的伏笔、停着的主线，可以写进相应段的结果或场景，写明「预计在这里收：……」。上面读不到的事不要编。
- 作者还没做的关键决定保持开放，不要写成既成事实。
- 只输出航线本身。不续写正文，不输出思维链，也不输出状态栏、摘要、选项这类只属于正文的附属内容。`;

const PLAN_ANCHOR = '- 还没回收的伏笔';
export const REPLAN_SEGMENT = `这次是重排。下面是已经走过、要保留的段，原样保留，不要改写，也不要重复写出来。请只写从现在这一段（第 {{n}} 段）起往后的部分，你写的第一段就是新的第 {{n}} 段。

已经走过、要保留的段：
{{kept}}

`;

/** kept：重排时保留的段（current 之前）；没有就是新排。单次拼接，段里的 {{user}} 之类原样保留。 */
export function buildPlanInstruction({ kept = [] } = {}) {
    if (!kept.length) return PLAN_TEMPLATE;
    const seg = REPLAN_SEGMENT.replace(/\{\{(n|kept)\}\}/g, (_, k) => (k === 'n' ? String(kept.length + 1) : kept.map(stageToFormat).join('\n\n')));
    const at = PLAN_TEMPLATE.indexOf(PLAN_ANCHOR);
    return PLAN_TEMPLATE.slice(0, at) + seg + PLAN_TEMPLATE.slice(at);
}

/**
 * 给下一步、聊天看的「当前段＋下一段」。没有航线或没有「现在」时返回 null。
 * 当前段给全部字段，下一段只给时间、标题、结果；再附上钉在这两段上、没用完的便签。
 */
export function routeBrief(route, notes = []) {
    const stages = route?.stages || [];
    const i = indexOfStage(route, route?.current);
    if (i < 0) return null;
    const cur = stages[i], nxt = stages[i + 1] || null;
    const lines = [`现在是第 ${i + 1} 段：${cur.title}`];
    for (const [k, label] of STAGE_FIELDS) if (cur[k]) lines.push(`${label}：${cur[k]}`);
    if (nxt) {
        lines.push('', `下一段是第 ${i + 2} 段：${nxt.title}`);
        if (nxt.time) lines.push(`时间：${nxt.time}`);
        if (nxt.result) lines.push(`结果：${nxt.result}`);
    } else lines.push('', `第 ${i + 1} 段是航线上的最后一段。`);
    const pinned = (notes || []).filter(n => n && !n.done && n.stage && (n.stage === cur.id || (nxt && n.stage === nxt.id)));
    if (pinned.length) {
        lines.push('', '作者钉在这两段上的便签：');
        for (const n of pinned) lines.push(`- （第 ${n.stage === cur.id ? i + 1 : i + 2} 段）${n.text}`);
    }
    return { text: lines.join('\n'), curNo: i + 1, nextNo: nxt ? i + 2 : null, current: cur.id, ids: stages.map(s => s.id) };
}

// ── 游标 ──

/** 某一楼当前显示版本（含 swipe）的正文指纹；这一楼不存在时返回 null。只读 ctx.chat。 */
export function floorSig(ctx, floor) {
    if (floor == null || !Number.isFinite(floor) || floor < 0) return null;
    let mes;
    try { const m = ctx.chat?.[floor]; if (!m) return null; mes = m.mes; } catch { return null; }
    return hashString(String(mes ?? ''));
}

/** 记一条游标移动（在 store.mutate 里调用）。只留最近 20 条。 */
export function pushMove(route, { to, floor, sig, by }) {
    route.moves.push({ to, floor: floor ?? null, sig: sig || '', by, at: Date.now() });
    while (route.moves.length > MAX_ROUTE_MOVES) route.moves.shift();
}

/** 把「现在」移到 id，并以当前楼为依据记一条 move（作者手动、钉住草稿时用）。 */
export function setCurrentByAuthor(route, id, ctx) {
    const floor = currentFloor(ctx);
    route.current = id;
    pushMove(route, { to: id, floor, sig: floorSig(ctx, floor), by: 'author' });
    route.updatedAt = Date.now();
}

/**
 * 依据消失：最近一次 move 的那一楼没了，或那一楼现在显示的版本指纹和记下的不同。
 * 只在这条 move 仍是「现在」的来由时判断（之后删了段、改了「现在」就不算）。
 * @returns {null | {n:number, m:number|null, back:string|null}} n 是那次移到的段号，m/back 是退回去的段号和 id
 */
export function lostBasis(route, ctx) {
    const moves = route?.moves || [];
    const last = moves[moves.length - 1];
    if (!last || last.to !== route.current || last.floor == null) return null;
    const n = indexOfStage(route, last.to);
    if (n < 0) return null;
    const sig = floorSig(ctx, last.floor);
    if (sig && sig === last.sig) return null;
    const prev = moves[moves.length - 2] || null;
    const m = prev ? indexOfStage(route, prev.to) : -1;
    return { n: n + 1, m: m >= 0 ? m + 1 : null, back: m >= 0 ? prev.to : null };
}

/** 顾问的「好像进入了第 N 段」：段还在、而且不是现在这段时才算。 */
export function activeAsk(route) {
    const a = route?.ask;
    if (!a || a.to === route.current) return null;
    const i = indexOfStage(route, a.to);
    return i < 0 ? null : { n: i + 1, title: route.stages[i].title };
}

/**
 * 解析下一步回复里的 `所在段：N`（严格：这一行只有这几个字和一个整数，可带加粗），取最后一行。
 * 返回 N 或 null。
 */
export function parseStageLine(text) {
    let n = null;
    for (const line of String(text ?? '').split('\n')) {
        const m = /^所在段\s*[:：]\s*(\d+)$/.exec(line.trim().replace(/^\*\*(.*)\*\*$/, '$1').trim());
        if (m) n = Number(m[1]);
    }
    return n;
}

/**
 * 「所在段：N」→ 要不要写 ask。N 在范围内、≠ 当前段号、并且（没点过「还没」，或者这批的楼号 ≥ 那时 + 5）才问。
 * @param {{n:number|null, count:number, curNo:number, floor:number|null, askNo:{floor:number}|null}} p
 */
export function shouldAsk({ n, count, curNo, floor, askNo }) {
    if (!Number.isInteger(n) || n < 1 || n > count || n === curNo) return false;
    if (!askNo) return true;
    return floor != null && floor >= askNo.floor + 5;
}
