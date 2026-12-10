// 下一步 app：作者暂时离开故事，请写手结合伏笔和主线给几条走法，并写明时间跨度。
// 每次要一批（一批四条），最多留 5 批，可以前后翻。生成只走 core/generate.js 的 runQuiet；
// 发给模型的只有下面这段指令（不带聊天 app 的讨论记录，不带便签，不带上一批的结果）。
import { escapeHtml } from '../../core/escape.js';
import { renderMarkdown } from '../../core/markdown.js';
import { shortDateTime, currentFloor } from '../../core/format.js';
import { MAX_NEXT_ROUNDS } from '../../core/store.js';
import { makeCodeActions } from '../shared/code-actions.js';
import { T } from '../../ui/strings.js';
import { ICON_BACK, ICON_CHEVRON, ICON_REGEN, ICON_ALERT, ICON_APP_NEXT } from '../../ui/icons.js';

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

/** 单次正则替换：方向里恰好有 {{user}} 之类的花括号，也不会被二次替换。 */
export function buildInstruction({ hint = '' } = {}) {
    const h = String(hint ?? '').trim();
    const tpl = h ? INSTRUCTION_TEMPLATE : INSTRUCTION_TEMPLATE.replace(HINT_SEGMENT, '');
    return tpl.replace(/\{\{hint\}\}/g, () => h);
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

    function resultHtml(api) {
        const list = rounds(api);
        const p = pendFor(api), e = errFor(api);
        let h = '';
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
        h += `<div class="pd-next-body pd-md">${renderMarkdown(r.text, { prefix: 'next', ref: r.id })}</div>`;
        return h;
    }

    const askLabel = api => (rounds(api).length ? T.next.again : T.next.ask);

    // ── 生成 ──

    async function generate(api, hint) {
        const chatId = api.store.chatId;
        const floor = currentFloor(api.ctx);
        const mine = { chatId };
        pending = mine;
        lastError = null;
        const run = api.generator.runQuiet({
            appId: 'next',
            instruction: buildInstruction({ hint }),
            onDone: text => {
                const now = Date.now();
                const round = { id: api.store.id(), hint, text, floor, createdAt: now, updatedAt: now };
                const ok = api.store.mutate(d => {
                    d.next.rounds.unshift(round);
                    // 只留 5 批：挤掉最旧的，并记墓碑，别的设备上的旧副本不会把它带回来
                    while (d.next.rounds.length > MAX_NEXT_ROUNDS) api.store.tombstone(d.next.rounds.pop().id);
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
                        <button type="button" class="pd-btn pd-next-go" data-action="next:ask" ${busy(api) ? 'disabled' : ''}>${askLabel(api)}</button>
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
                    if (go) { go.disabled = busy(api); go.textContent = askLabel(api); }
                    return true;
                },
            },
        },

        inputs: {
            input(el, api) {
                autosize(el);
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
