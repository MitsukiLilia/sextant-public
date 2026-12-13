// 下一步 app：作者暂时离开故事，请写手结合伏笔和主线给几条走法，并写明时间跨度。
// 每次要一批（一批四条），同一楼最多留 5 批，可以前后翻；换了楼再出一批时，之前别的楼的批次清掉。生成只走 core/generate.js 的 runQuiet；
// 发给模型的只有下面这段指令（不带聊天 app 的讨论记录，不带上一批的结果）。
// 有航线、而且标了「现在」时，指令里多一段「航线」（当前段＋下一段＋钉在这两段上的便签），见 ROUTE_SEGMENT。
import { escapeHtml } from '../../core/escape.js';
import { renderMarkdown, renderInline } from '../../core/markdown.js';
import { shortDateTime, currentFloor } from '../../core/format.js';
import { MAX_NEXT_ROUNDS } from '../../core/store.js';
import { makeCodeActions } from '../shared/code-actions.js';
import { routeBrief, floorSig, parseStageLine, shouldAsk, indexOfStage } from '../route/model.js';
import { routeBannerHtml } from '../route/app.js';
import { T } from '../../ui/strings.js';
import { ICON_BACK, ICON_CHEVRON, ICON_REGEN, ICON_ALERT, ICON_APP_NEXT, ICON_COMPASS } from '../../ui/icons.js';

export const NEXT_SKIN_URL = new URL('./skin.css', import.meta.url).href;

// 发给模型的指令，逐字使用。作者填了方向时带上「作者这次想要的方向」一段，没填就整段去掉（不留空段）。
export const INSTRUCTION_TEMPLATE = `【下一步】
以下不是续写故事的请求。作者暂时离开了故事，想请你帮忙看看接下来可以怎么走。

作者这次想要的方向：
{{hint}}

请给出四条不同的走法，每一条都按下面的样子写：

### 用一句话概括这条走法
**时间跨度**：从当前场景算起，故事里要过去多久（例如「接着当前场景」「当天夜里」「三天后」「一个月后」）。
用一两句话说明为什么这样走：会用到或回收哪条伏笔，推动哪条主线。
最后是一个代码块，里面只放作者可以直接发进故事里的那段引导文字，不加任何说明。

- 四条的时间跨度要拉开：至少一条紧接当前场景，至少一条明显跳过一段时间。要跳时间的，在引导文字里写清楚跳到什么时候。
- 建议以上面的故事内容和设定为依据，优先考虑还没回收的伏笔和停着没动的主线。上面读不到的事不要编。
- 作者给了方向时，四条都要照顾到这个方向。
- 引导文字照作者平时输入的口吻、人称和语言来写。
- 不续写正文，不输出思维链，也不输出状态栏、摘要、选项这类只属于正文的附属内容。说明部分用作者使用的语言，默认中文，保持简短。`;

const HINT_SEGMENT = '作者这次想要的方向：\n{{hint}}\n\n';
const ROUTE_ANCHOR = '请给出四条不同的走法';

// 有航线时插在「请给出四条不同的走法」之前，逐字使用。{{brief}} 是当前段＋下一段（见 route/model.js 的 routeBrief），
// {{cur}} {{next}} 是两段的段号。现在这段是最后一段时，标签那一条换成 ROUTE_TAG_LAST。
export const ROUTE_SEGMENT = `【航线】
作者给这个故事排了一条航线，按「段」划分，一段是一个阶段（一段局面）。下面是现在这一段和下一段：

{{brief}}

这一次请对照航线来写：
- 在四条走法之前，先单独写一行以「航线：」开头的话，说明现在的剧情和第 {{cur}} 段的关系。口吻像场记报备，不像查岗：在主线上，就说正在推进什么；在写支线，就写成「支线展开中：……；第 {{cur}} 段的『……』还留着，想回主线时随时能接」。不用「偏离」「还没发生」这类词。
{{tag}}
- 四条走法写完之后，最后单独一行写「所在段：N」，N 是你判断现在剧情所处的段号（可以等于 {{cur}}）。只有第 {{cur}} 段的「结果」已经达成，或者剧情已经明显处在另一段描述的局面里，才写别的段号；只是碰到了别的段的场景词、顺路经过，不算。拿不准就写 {{cur}}。

`;
export const ROUTE_TAG = '- 每条走法的标题行末尾加一个标签，写这条走完以后大概处在第几段：〔仍在第 {{cur}} 段〕或〔进入第 {{next}} 段〕。四条里至少一条进入下一段；但不要写「该推进了」，只说「如果想往下一段走，可以……」。';
export const ROUTE_TAG_LAST = '- 每条走法的标题行末尾加一个标签〔仍在第 {{cur}} 段〕（第 {{cur}} 段是航线上的最后一段）。';

/** 航线那一段（没有航线时是空串）。单次替换：段里、便签里的 {{user}} 之类原样保留。 */
export function buildRouteSegment(brief) {
    if (!brief) return '';
    const map = { brief: brief.text, cur: String(brief.curNo), next: String(brief.nextNo ?? '') };
    const seg = ROUTE_SEGMENT.replace('{{tag}}', brief.nextNo ? ROUTE_TAG : ROUTE_TAG_LAST);
    return seg.replace(/\{\{(brief|cur|next)\}\}/g, (_, k) => map[k]);
}

/** 单次正则替换：方向里恰好有 {{user}} 之类的花括号，也不会被二次替换。没有航线时和 v2.1.0 一字不差。 */
export function buildInstruction({ hint = '', brief = null } = {}) {
    const h = String(hint ?? '').trim();
    const tpl = h ? INSTRUCTION_TEMPLATE : INSTRUCTION_TEMPLATE.replace(HINT_SEGMENT, '');
    const at = tpl.indexOf(ROUTE_ANCHOR);
    const fill = part => part.replace(/\{\{hint\}\}/g, () => h);
    return fill(tpl.slice(0, at)) + buildRouteSegment(brief) + tpl.slice(at);
}

// ── 回复里和航线有关的三样：标题行末的〔……〕、「航线：」一行、「所在段：N」一行 ──

const FENCE = /^\s{0,3}```/;
const ROUTE_LINE = /^\s*(?:\*\*)?航线(?:\*\*)?\s*[:：]/;
const STAGE_LINE = /^\s*(?:\*\*)?所在段\s*[:：]\s*\d+\s*(?:\*\*)?\s*$/;

/**
 * 从回复里拿出「航线：」那一行（代码块外的第一行），并去掉它和「所在段：N」行。
 * @returns {{routeLine:string, body:string}}
 */
export function splitRouteReply(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let inFence = false, routeLine = '';
    for (const line of lines) {
        if (FENCE.test(line)) { inFence = !inFence; out.push(line); continue; }
        if (!inFence && !routeLine && ROUTE_LINE.test(line)) { routeLine = line.trim().replace(/^\*\*(航线)\*\*/, '$1').replace(/^\*\*(.*)\*\*$/, '$1'); continue; }
        if (!inFence && STAGE_LINE.test(line)) continue;
        out.push(line);
    }
    return { routeLine, body: out.join('\n') };
}

/** 标题行末的〔……〕换成小标签：「仍在……」藤紫，其余（进入下一段、跨段）水色。 */
export function tagHeadings(html) {
    return html.replace(/<h(\d) class="pd-md-h">([\s\S]*?)〔([^〔〕<>]{1,24})〕\s*<\/h\1>/g, (_, lv, title, tag) =>
        `<h${lv} class="pd-md-h pd-next-way"><span>${title.trim()}</span><span class="pd-next-tag ${/仍在/.test(tag) ? 'stay' : 'go'}">${tag.trim()}</span></h${lv}>`);
}

export function createNextApp() {
    let pending = null;     // { chatId }：正在想
    let lastError = null;   // { chatId, hint, message }
    let viewIndex = 0;      // 当前看第几批（0 = 最新）
    let scrollTop = false;  // 下次重画把结果区滚回顶部（出了新的一批、翻批次时）

    const rounds = api => api.store.data?.next?.rounds || [];
    const busy = api => api.generator.isBusy('next');
    const errFor = api => (lastError && lastError.chatId === api.store.chatId ? lastError : null);
    const pendFor = api => (pending && pending.chatId === api.store.chatId ? pending : null);
    const findRound = (api, id) => rounds(api).find(r => r.id === id);
    const hintDraft = api => api.store.data?.drafts?.next || '';

    // ── 渲染 ──

    function pagerHtml(n, idx) {
        // 位置从最旧的一批算起：最新的一批是 n / n
        return `<div class="pd-next-pager">
            <button type="button" class="pd-next-step" data-action="next:prev" ${idx >= n - 1 ? 'disabled' : ''}>${ICON_BACK}<span>${T.next.prev}</span></button>
            <span class="pd-next-pos" aria-live="polite">${n - idx} / ${n}</span>
            <button type="button" class="pd-next-step" data-action="next:next" ${idx <= 0 ? 'disabled' : ''}><span>${T.next.nextBatch}</span>${ICON_CHEVRON}</button>
        </div>`;
    }

    /** 结果区上方的航线细条：「现在：第 N 段 标题 → 下一段：标题」，点了进航线 app。没有「现在」就不显示。 */
    function stripHtml(api) {
        const route = api.store.data?.route;
        const i = indexOfStage(route, route?.current);
        if (i < 0) return '';
        const cur = route.stages[i], nxt = route.stages[i + 1];
        return `<button type="button" class="pd-next-strip" data-action="open-app" data-app="route" aria-label="${T.next.stripLabel}">
            ${ICON_COMPASS}<span class="pd-next-strip-text">${escapeHtml(T.next.strip(i + 1, cur.title, nxt?.title || ''))}</span>${ICON_CHEVRON}</button>`;
    }

    /** 这一批的正文。带航线出的一批：「航线：」那行画成小卡（可以「先逛着」折起），标题末的〔……〕画成小标签，「所在段」行不显示。 */
    function roundBodyHtml(r) {
        if (!r.routed) return `<div class="pd-next-body pd-md">${renderMarkdown(r.text, { prefix: 'next', ref: r.id })}</div>`;
        const { routeLine, body } = splitRouteReply(r.text);
        let h = '';
        if (routeLine) {
            const side = /支线/.test(routeLine) ? 'side' : 'main';
            h += r.routeFold
                ? `<button type="button" class="pd-next-routeline folded" data-action="next:unhold" data-id="${escapeHtml(r.id)}">${escapeHtml(routeLine.replace(/\*\*/g, ''))}</button>`
                : `<div class="pd-next-routeline ${side}"><div class="pd-next-routeline-text">${renderInline(routeLine)}</div>
                    <button type="button" class="pd-next-hold" data-action="next:hold" data-id="${escapeHtml(r.id)}">${T.next.hold}</button></div>`;
        }
        return h + `<div class="pd-next-body pd-md">${tagHeadings(renderMarkdown(body, { prefix: 'next', ref: r.id }))}</div>`;
    }

    function resultHtml(api) {
        const list = rounds(api);
        const p = pendFor(api), e = errFor(api);
        let h = routeBannerHtml(api) + stripHtml(api);
        if (e) {
            h += `<div class="pd-error" role="alert">
                <div class="pd-error-head">${ICON_ALERT}<b>${T.next.failed}</b></div>
                <div class="pd-error-text">${escapeHtml(e.message)}</div>
                <div class="pd-error-btns"><button type="button" class="pd-btn" data-action="next:retry">${ICON_REGEN}${T.retry}</button></div></div>`;
        }
        if (p) h += `<div class="pd-next-thinking" role="status"><span class="pd-wait-dots"><i></i><i></i><i></i></span>${T.next.thinking}</div>`;
        if (!list.length) {
            if (!p && !e) h += `<div class="pd-empty">${T.next.empty}</div>`;
            return h;
        }
        const idx = Math.min(Math.max(viewIndex, 0), list.length - 1);
        const r = list[idx];
        const when = [Number.isFinite(r.floor) && r.floor != null ? T.next.floorAt(r.floor) : '', shortDateTime(r.createdAt)].filter(Boolean).join(` ${T.theater.mid} `);
        h += pagerHtml(list.length, idx);
        h += `<div class="pd-next-meta"><span class="pd-next-dir">${T.next.hintLabel}${escapeHtml(r.hint || T.next.noHint)}</span><span class="pd-next-when">${escapeHtml(when)}</span></div>`;
        h += roundBodyHtml(r);
        return h;
    }

    /** 已有批次时：输入框里有方向叫「按这个方向出一批」，没有叫「换一批」；还没有批次时叫「给我几条」。 */
    const askLabel = (api, value) => {
        if (!rounds(api).length) return T.next.ask;
        const v = value ?? api.shadow?.querySelector('.pd-next-input')?.value ?? hintDraft(api);
        return String(v).trim() ? T.next.againHint : T.next.again;
    };

    // ── 生成 ──

    async function generate(api, hint) {
        const chatId = api.store.chatId;
        const floor = currentFloor(api.ctx);
        const sig = floorSig(api.ctx, floor);
        const brief = routeBrief(api.store.data?.route, api.store.data?.notes);
        const mine = { chatId };
        pending = mine;
        lastError = null;
        const run = api.generator.runQuiet({
            appId: 'next',
            instruction: buildInstruction({ hint, brief }),
            onDone: text => {
                const now = Date.now();
                const round = { id: api.store.id(), hint, text, floor, createdAt: now, updatedAt: now };
                if (brief) round.routed = true;
                const ok = api.store.mutate(d => {
                    // 换了楼再出一批时，别的楼出的旧批次都清掉（作者定：同一楼反复换才值得翻回去看）；同样记墓碑
                    d.next.rounds = d.next.rounds.filter(r => {
                        if (r.floor === floor && floor != null) return true;
                        api.store.tombstone(r.id); return false;
                    });
                    d.next.rounds.unshift(round);
                    // 只留 5 批：挤掉最旧的，并记墓碑，别的设备上的旧副本不会把它带回来
                    while (d.next.rounds.length > MAX_NEXT_ROUNDS) api.store.tombstone(d.next.rounds.pop().id);
                    // 「所在段：N」：按发出时的航线判断；这期间作者自己挪过「现在」就不问
                    if (brief && d.route.current === brief.current) {
                        const n = parseStageLine(text);
                        const to = n != null ? brief.ids[n - 1] : null;
                        if (to && indexOfStage(d.route, to) >= 0
                            && shouldAsk({ n, count: brief.ids.length, curNo: brief.curNo, floor, askNo: d.route.askNo })) {
                            d.route.ask = { to, floor, sig: sig || '', at: now };
                        }
                    }
                });
                if (!ok) throw new Error(T.next.notReady);
                viewIndex = 0; scrollTop = true; // 新的一批出来后自动显示最新的
            },
        });
        api.render(); // 锁已经上了，按钮禁用、「正在想…」出现；原来那一批仍然看得到
        const res = await run;
        if (pending === mine) pending = null;
        if (res.discarded) api.toast(T.toast.chatSwitched, 'error');
        else if (!res.ok && !res.skipped) lastError = { chatId, hint, message: res.error };
        api.render();
    }

    function ask(api) {
        const hint = api.shadow.querySelector('.pd-next-input')?.value.trim() ?? hintDraft(api).trim();
        if (busy(api)) { api.toast(T.next.busy); return; }
        if (api.store.status.loading || !api.store.chatId) { api.toast(T.next.notReady, 'error'); return; }
        generate(api, hint); // 方向发出后不清空：作者常常要在同一个方向上换一批
    }

    // ── 动作 ──

    const actions = {
        ask(el, api) { ask(api); },
        retry(el, api) {
            const e = errFor(api); if (!e) return;
            if (busy(api)) { api.toast(T.next.busy); return; }
            generate(api, e.hint);
        },
        /** 「先逛着」：这一批的「航线：」小卡折成一行小字（存在这一批上）。 */
        hold(el, api) {
            api.store.mutate(d => {
                const r = d.next.rounds.find(x => x.id === el.dataset.id);
                if (r) { r.routeFold = true; r.updatedAt = Date.now(); }
            });
            api.render();
        },
        /** 点折起来的那一行：恢复成小卡。 */
        unhold(el, api) {
            api.store.mutate(d => {
                const r = d.next.rounds.find(x => x.id === el.dataset.id);
                if (r) { delete r.routeFold; r.updatedAt = Date.now(); }
            });
            api.render();
        },
        prev(el, api) { viewIndex = Math.min(viewIndex + 1, rounds(api).length - 1); scrollTop = true; api.render(); },
        next(el, api) { viewIndex = Math.max(viewIndex - 1, 0); scrollTop = true; api.render(); },
        ...makeCodeActions({ source: 'next', findText: (api, id) => findRound(api, id)?.text }),
    };

    return {
        id: 'next',
        label: T.apps.next,
        tone: 'aqua',
        icon: ICON_APP_NEXT,
        enabled: true,
        home: 'main',
        skinUrl: NEXT_SKIN_URL,
        reset() { pending = null; lastError = null; viewIndex = 0; scrollTop = false; },

        screens: {
            main: {
                render(_s, api) {
                    scrollTop = false;
                    return `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.next.title}</div></div>
                    <div class="pd-next-ask">
                        <textarea class="pd-next-input" rows="1" data-oninput="next:input" data-onkey="next:key" aria-label="${escapeHtml(T.next.placeholder)}" placeholder="${escapeHtml(T.next.placeholder)}">${escapeHtml(hintDraft(api))}</textarea>
                        <button type="button" class="pd-btn pd-next-go" data-action="next:ask" ${busy(api) ? 'disabled' : ''}>${askLabel(api, hintDraft(api))}</button>
                    </div>
                    <div class="pd-scroll pd-next-result">${resultHtml(api)}</div>`;
                },
                mounted(el) { autosize(el.querySelector('.pd-next-input')); },
                /** 只换结果区和按钮，不动输入框（打字到一半时别丢焦点和内容）。 */
                refresh(el, _s, api) {
                    const box = el.querySelector('.pd-next-result'); if (!box) return false;
                    const keep = box.scrollTop;
                    box.innerHTML = resultHtml(api);
                    box.scrollTop = scrollTop ? 0 : keep;
                    scrollTop = false;
                    const go = el.querySelector('.pd-next-go');
                    if (go) { go.disabled = busy(api); go.textContent = askLabel(api, el.querySelector('.pd-next-input')?.value); }
                    return true;
                },
            },
        },

        inputs: {
            input(el, api) {
                autosize(el);
                const go = api.shadow.querySelector('.pd-next-go');
                if (go) go.textContent = askLabel(api, el.value);
                // 方向只存本机、不触发服务端保存；收起/切聊天/页面隐藏时的落盘会一并带上
                api.store.mutate(d => { d.drafts.next = el.value; }, { server: false });
            },
        },
        keys: {
            key(ev, el, api) {
                if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
                if (matchMedia('(pointer: coarse)').matches) return; // 手机上回车换行，点按钮发出
                ev.preventDefault();
                ask(api);
            },
        },
        actions,
    };
}

function autosize(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}
