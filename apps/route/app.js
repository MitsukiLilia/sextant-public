// 航线 app：一条按「段」排好的故事航线，标着「现在」在哪一段。只留在小手机里，不进主聊天。
// 排航线、重排只走 core/generate.js 的 runQuiet，指令见 route/model.js 的 PLAN_TEMPLATE；
// 结果先成为草稿（route.draft），作者看过点「钉住」才变成正式航线。
import { escapeHtml } from '../../core/escape.js';
import { currentFloor } from '../../core/format.js';
import { emptyRoute } from '../../core/store.js';
import { addNote } from '../notes/app.js';
import { T } from '../../ui/strings.js';
import {
    ICON_BACK, ICON_MORE, ICON_DOWN, ICON_UP, ICON_CLIP, ICON_EDIT, ICON_TRASH, ICON_COPY, ICON_PLUS,
    ICON_REGEN, ICON_ALERT, ICON_COMPASS, ICON_CHECK, ICON_PIN, ICON_APP_ROUTE,
} from '../../ui/icons.js';
import {
    parseRoute, buildPlanInstruction, stageToPlain, indexOfStage, floorSig, pushMove, setCurrentByAuthor,
    lostBasis, activeAsk,
} from './model.js';

export const ROUTE_SKIN_URL = new URL('./skin.css', import.meta.url).href;

/** 钉住草稿时保留哪些段：新排（keepUntil 为空）不留；重排留 keepUntil 那段之前的；那段已经不在了就全留。 */
export function keptFor(route, draft) {
    if (!draft || draft.keepUntil == null) return [];
    const i = indexOfStage(route, draft.keepUntil);
    return i >= 0 ? route.stages.slice(0, i) : route.stages.slice();
}

/** 顶部提示条：依据消失优先，其次是顾问的「好像进入了第 N 段」。航线 app 和下一步共用，按钮的动作都归航线 app。 */
export function routeBannerHtml(api) {
    const route = api.store.data?.route;
    if (!route) return '';
    const bar = (msg, yes, no) => `<div class="pd-route-banner" role="status">${ICON_COMPASS}<span class="pd-route-banner-text">${escapeHtml(msg)}</span>
        <span class="pd-route-banner-btns"><button type="button" class="pd-btn" data-action="route:${yes[0]}">${yes[1]}</button><button type="button" class="pd-btn line" data-action="route:${no[0]}">${no[1]}</button></span></div>`;
    const lost = lostBasis(route, api.ctx);
    if (lost) return bar(T.route.lost(lost.n, lost.m), ['lost-back', T.route.lostBack], ['lost-keep', T.route.lostKeep]);
    const a = activeAsk(route);
    if (a) return bar(T.route.ask(a.n, a.title), ['ask-yes', T.route.askYes], ['ask-no', T.route.askNo]);
    return '';
}

/** 聊天回复里的 ```route 代码块画成「航线草稿卡」；一段都解析不出就返回 null（照普通代码块画）。 */
export function routeCardHtml(code, { prefix, ref, block }) {
    const stages = parseRoute(code);
    if (!stages.length) return null;
    return `<div class="pd-route-card">
        <div class="pd-route-card-head">${ICON_COMPASS}<b>${T.route.draftCard}</b></div>
        <ol class="pd-route-card-list">${stages.map(s => `<li><span class="pd-route-card-title">${escapeHtml(s.title)}</span>${s.time ? `<span class="pd-route-card-time">${escapeHtml(s.time)}</span>` : ''}</li>`).join('')}</ol>
        <div class="pd-route-card-foot"><button type="button" class="pd-code-pin" data-action="${prefix}:route-draft" data-ref="${escapeHtml(ref)}" data-block="${block}">${ICON_CHECK}<span>${T.route.draftCardPin}</span></button></div>
    </div>`;
}

/** 聊天里点「钉成航线」：解析成草稿（from: 'chat'）。有「现在」时和重排一样，保留现在这段之前的段。 */
export function draftFromChat(api, code) {
    const stages = parseRoute(code, api.store.id);
    if (!stages.length) return false;
    return api.store.mutate(d => {
        d.route.draft = { stages, from: 'chat', base: d.route.updatedAt, keepUntil: d.route.current, at: Date.now() };
    });
}

const FORM_FIELDS = [['title', 'input'], ['time', 'input'], ['result', 'area'], ['scene', 'area'], ['motto', 'input'], ['why', 'area']];

export function createRouteApp() {
    let pending = null;     // { chatId }：顾问在排
    let lastError = null;   // { chatId, message }
    let armed = null;       // 已经提示过「航线在这期间改过」的草稿（draft.at），再点一次钉住才覆盖
    let open = new Map();   // 段 id → 是否展开（没记过的：「现在」那段展开，其余收起）
    let whyOpen = new Set();
    let branch = null;      // { chatId, main, state, route }：分支聊天读原聊天文件的结果
    let noteFor = null;     // 正在哪一段里写便签（段 id）

    const routeOf = api => api.store.data?.route || emptyRoute();
    const busy = api => api.generator.isBusy('route');
    const errFor = api => (lastError && lastError.chatId === api.store.chatId ? lastError : null);
    const pendFor = api => (pending && pending.chatId === api.store.chatId ? pending : null);
    const mutateRoute = (api, fn) => { const ok = api.store.mutate(d => fn(d.route)); api.render(); return ok; };

    // ── 分支：原聊天有航线时可以带过来 ──
    function branchSource(api) {
        const chatId = api.store.chatId;
        let main = null;
        try { main = api.ctx.chatMetadata?.main_chat || null; } catch { main = null; }
        if (!main || main === chatId) return null;
        if (!branch || branch.chatId !== chatId || branch.main !== main) {
            const mine = { chatId, main, state: 'loading', route: null };
            branch = mine;
            api.store.peek(main)
                .then(data => { mine.state = 'done'; mine.route = data?.route?.stages?.length ? data.route : null; })
                .catch(() => { mine.state = 'done'; })
                .finally(() => { if (branch === mine && mine.route) api.render(); });
        }
        return branch.state === 'done' && branch.route ? branch : null;
    }

    // ── 渲染 ──

    function fieldRows(s, keys) {
        return keys.filter(k => s[k]).map(k => `<div class="pd-stage-row"><b>${T.route.label[k]}：</b><span>${escapeHtml(s[k])}</span></div>`).join('');
    }

    function notesHtml(api, s) {
        const list = (api.store.data?.notes || []).filter(n => n.stage === s.id && !n.done);
        if (!list.length) return '';
        return `<div class="pd-stage-notes">${list.map(n => `<button type="button" class="pd-stage-note" data-action="open-app" data-app="notes"><span class="pd-stage-note-clip">${ICON_CLIP}</span><span class="pd-stage-note-text">${escapeHtml(n.text)}</span></button>`).join('')}</div>`;
    }

    function stageHtml(api, s, i, curIdx, count, editable) {
        const kind = curIdx < 0 ? 'later' : i < curIdx ? 'walked' : i === curIdx ? 'current' : i === curIdx + 1 ? 'next' : 'later';
        const isOpen = noteFor === s.id || (open.has(s.id) ? open.get(s.id) : kind === 'current');
        const id = escapeHtml(s.id);
        const chip = kind === 'current' ? `<span class="pd-stage-chip now">${T.route.now}</span>` : kind === 'next' ? `<span class="pd-stage-chip next">${T.route.next}</span>` : '';
        const showTime = s.time && (isOpen || kind === 'current' || kind === 'next' || kind === 'walked');
        const fold = kind === 'later' && !isOpen ? `<span class="pd-stage-fold">${ICON_DOWN}</span>` : '';
        const head = `<button type="button" class="pd-stage-head" data-action="route:toggle" data-id="${id}" aria-expanded="${isOpen}">
            <span class="pd-stage-title"><span class="pd-stage-no">${T.route.stageNo(i + 1)}</span>${escapeHtml(s.title)}</span>
            ${showTime ? `<span class="pd-stage-time">${escapeHtml(s.time)}</span>` : ''}</button>`;
        let body = '';
        if (isOpen) {
            const rows = fieldRows(s, ['result', 'scene']);
            const wOpen = whyOpen.has(s.id);
            body = `<div class="pd-stage-body">
                ${rows ? `<div class="pd-stage-rows">${rows}</div>` : ''}
                ${s.motto ? `<div class="pd-stage-motto">${escapeHtml(s.motto)}</div>` : ''}
                ${notesHtml(api, s)}
                ${noteFor === s.id && editable ? `<div class="pd-stage-noteform">
                    <textarea class="pd-stage-noteinput" rows="2" data-oninput="route:autosize" placeholder="${escapeHtml(T.route.notePlaceholder)}"></textarea>
                    <div class="pd-route-form-row"><button type="button" class="pd-btn ghost" data-action="route:note-cancel">${T.cancel}</button><button type="button" class="pd-btn" data-action="route:note-save" data-id="${id}">${T.route.noteSave}</button></div></div>` : ''}
                ${s.why ? `<button type="button" class="pd-stage-why-btn" data-action="route:why" data-id="${id}" aria-expanded="${wOpen}">${wOpen ? ICON_UP : ICON_DOWN}<span>${T.route.why}</span></button>
                    ${wOpen ? `<div class="pd-stage-why">${escapeHtml(s.why)}</div>` : ''}` : ''}
            </div>`;
        } else if (kind === 'next' && s.result) {
            body = `<div class="pd-stage-body"><div class="pd-stage-rows">${fieldRows(s, ['result'])}</div></div>`;
        }
        const item = (act, icon, label, extra = '') => `<button data-action="route:${act}" data-id="${id}" role="menuitem" ${extra}>${icon}${label}</button>`;
        const menu = editable ? `<button type="button" class="pd-icon-btn pd-stage-more" data-action="route:menu" title="${T.route.menu}" aria-label="${T.route.menu}" aria-haspopup="true">${ICON_MORE}</button>
            <div class="pd-menu" role="menu">
                ${item('set-current', ICON_COMPASS, T.route.setCurrent)}
                ${item('edit', ICON_EDIT, T.route.edit)}
                ${item('insert-above', ICON_PLUS, T.route.insertAbove)}
                ${item('insert-below', ICON_PLUS, T.route.insertBelow)}
                ${item('up', ICON_UP, T.route.up, i === 0 ? 'disabled' : '')}
                ${item('down', ICON_DOWN, T.route.down, i === count - 1 ? 'disabled' : '')}
                ${item('delete', ICON_TRASH, T.route.remove, 'class="danger"')}
                ${item('copy', ICON_COPY, T.route.copyStage)}
                ${item('add-note', ICON_PIN, T.route.addNote)}
            </div>` : '';
        return `<li class="pd-stage ${kind}${isOpen ? ' open' : ''}" data-id="${id}">
            <span class="pd-stage-rail" aria-hidden="true"><i class="pd-stage-dot"></i></span>
            <div class="pd-stage-card"><div class="pd-stage-top">${head}${chip}${fold}${menu}</div>${body}</div></li>`;
    }

    function timelineHtml(api, stages, curIdx, editable) {
        return `<ol class="pd-route-list">${stages.map((s, i) => stageHtml(api, s, i, curIdx, stages.length, editable)).join('')}</ol>`;
    }

    function statusHtml(api) {
        const p = pendFor(api), e = errFor(api);
        let h = '';
        if (e) {
            h += `<div class="pd-error" role="alert"><div class="pd-error-head">${ICON_ALERT}<b>${T.route.failed}</b></div>
                <div class="pd-error-text">${escapeHtml(e.message)}</div>
                <div class="pd-error-btns"><button type="button" class="pd-btn" data-action="route:retry">${ICON_REGEN}${T.retry}</button></div></div>`;
        }
        if (p) h += `<div class="pd-route-thinking" role="status"><span class="pd-wait-dots"><i></i><i></i><i></i></span>${T.route.thinking}</div>`;
        return h;
    }

    function mainHtml(api) {
        const route = routeOf(api);
        const header = `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.route.title}</div></div>`;
        const dr = route.draft;
        if (dr) {
            const kept = keptFor(route, dr);
            const conflict = dr.base !== route.updatedAt && armed === dr.at;
            const msg = conflict ? T.route.conflict : (dr.from === 'chat' ? T.route.draftFromChat : T.route.draftBanner);
            return `${header}<div class="pd-scroll pd-route-scroll">
                <div class="pd-route-draftbar${conflict ? ' warn' : ''}" role="status"><span class="pd-route-banner-text">${escapeHtml(msg)}</span>
                    <span class="pd-route-banner-btns"><button type="button" class="pd-btn" data-action="route:pin">${conflict ? T.route.pinAnyway : T.route.pin}</button><button type="button" class="pd-btn line" data-action="route:discard">${T.route.discard}</button></span></div>
                ${timelineHtml(api, [...kept, ...dr.stages], kept.length, false)}</div>`;
        }
        const st = api.store.status;
        if (!route.stages.length) {
            if (st.readFailed) return `${header}<div class="pd-empty">${T.chat.loadFailed}</div>`;
            const src = branchSource(api);
            return `${header}<div class="pd-scroll pd-route-scroll">${statusHtml(api)}
                <div class="pd-empty pd-route-empty">${T.route.empty}
                    <button type="button" class="pd-btn" data-action="route:plan" ${busy(api) ? 'disabled' : ''}>${T.route.plan}</button>
                    <button type="button" class="pd-btn line" data-action="route:add">${T.route.addStage}</button>
                    ${src ? `<button type="button" class="pd-btn line" data-action="route:from-main">${T.route.fromMain}</button>` : ''}
                </div></div>`;
        }
        const curIdx = indexOfStage(route, route.current);
        return `${header}<div class="pd-scroll pd-route-scroll">${routeBannerHtml(api)}${statusHtml(api)}${timelineHtml(api, route.stages, curIdx, true)}</div>
            <div class="pd-route-foot">
                <button type="button" class="pd-btn line" data-action="route:plan" ${busy(api) ? 'disabled' : ''}>${curIdx >= 0 ? T.route.replanFromNow : T.route.replan}</button>
                <button type="button" class="pd-btn" data-action="route:add">${T.route.addStage}</button>
            </div>`;
    }

    /** 编辑页：itemId 是段 id，或 new:<插入位置>。 */
    function editHtml(api, screen) {
        const route = routeOf(api);
        const isNew = String(screen.itemId).startsWith('new:');
        const s = isNew ? { title: '', time: '', result: '', scene: '', motto: '', why: '' } : route.stages.find(x => x.id === screen.itemId);
        const header = `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${isNew ? T.route.newTitle : T.route.editTitle}</div></div>`;
        if (!s) return `${header}<div class="pd-empty">${T.route.gone}</div>`;
        const field = ([k, kind]) => `<label class="pd-route-field"><span>${T.route.label[k]}</span>${kind === 'input'
            ? `<input type="text" data-field="${k}" value="${escapeHtml(s[k])}" placeholder="${escapeHtml(T.route.hint[k])}">`
            : `<textarea rows="2" data-field="${k}" data-oninput="route:autosize" placeholder="${escapeHtml(T.route.hint[k])}">${escapeHtml(s[k])}</textarea>`}</label>`;
        return `${header}<div class="pd-scroll pd-route-form">${FORM_FIELDS.map(field).join('')}
            <div class="pd-route-form-row"><button type="button" class="pd-btn ghost" data-action="back">${T.cancel}</button><button type="button" class="pd-btn" data-action="route:save">${T.route.save}</button></div></div>`;
    }

    // ── 生成 ──

    async function plan(api) {
        if (busy(api)) { api.toast(T.route.busy); return; }
        if (api.store.status.loading || !api.store.chatId) { api.toast(T.route.notReady, 'error'); return; }
        const route = routeOf(api);
        const i = indexOfStage(route, route.current);
        const kept = i > 0 ? route.stages.slice(0, i) : [];
        const keepUntil = i >= 0 ? route.current : null;
        const base = route.updatedAt;
        const chatId = api.store.chatId;
        const mine = { chatId };
        pending = mine;
        lastError = null;
        let nothing = false;
        const run = api.generator.runQuiet({
            appId: 'route',
            instruction: buildPlanInstruction({ kept }),
            onDone: text => {
                const stages = parseRoute(text, api.store.id);
                if (!stages.length) { nothing = true; return; }
                const ok = api.store.mutate(d => { d.route.draft = { stages, from: 'route', base, keepUntil, at: Date.now() }; });
                if (!ok) throw new Error(T.route.notReady);
            },
        });
        api.render();
        const res = await run;
        if (pending === mine) pending = null;
        if (res.discarded) api.toast(T.toast.chatSwitched, 'error');
        else if (!res.ok && !res.skipped) lastError = { chatId, message: res.error };
        else if (res.ok && nothing) lastError = { chatId, message: T.route.parseFailed };
        api.render();
    }

    // ── 动作 ──

    const stageAt = (api, id) => { const r = routeOf(api); const i = indexOfStage(r, id); return i < 0 ? null : { s: r.stages[i], i }; };

    const actions = {
        plan(el, api) { plan(api); },
        retry(el, api) { if (errFor(api)) plan(api); },
        toggle(el, api) {
            const id = el.dataset.id;
            const route = routeOf(api);
            const stages = route.draft ? [...keptFor(route, route.draft), ...route.draft.stages] : route.stages;
            const curId = route.draft ? route.draft.stages[0]?.id : route.current;
            const now = open.has(id) ? open.get(id) : id === curId;
            if (!stages.some(s => s.id === id)) return;
            open.set(id, !now);
            api.render();
        },
        why(el, api) { const id = el.dataset.id; if (whyOpen.has(id)) whyOpen.delete(id); else whyOpen.add(id); api.render(); },
        menu(el, api) {
            const m = el.parentElement.querySelector('.pd-menu');
            const was = m?.classList.contains('open');
            api.shadow.querySelectorAll('.pd-menu.open').forEach(x => x.classList.remove('open'));
            if (m && !was) m.classList.add('open');
        },
        /** 「在这段加便签」：在这段里展开一个小输入框。 */
        'add-note'(el, api) {
            if (!stageAt(api, el.dataset.id)) return;
            noteFor = el.dataset.id;
            api.render();
            api.shadow.querySelector('.pd-stage-noteinput')?.focus();
        },
        'note-cancel'(el, api) { noteFor = null; api.render(); },
        'note-save'(el, api) {
            const id = el.dataset.id;
            const text = api.shadow.querySelector('.pd-stage-noteinput')?.value.trim();
            if (!text) { api.toast(T.toast.emptyNote); return; }
            if (!stageAt(api, id)) { noteFor = null; api.render(); return; }
            if (!addNote(api.store, { text, source: 'route', stage: id })) { api.toast(T.route.notReady, 'error'); return; }
            noteFor = null;
            open.set(id, true); // 保存后这段保持展开，看得到新的便签条
            api.toast(T.route.notePinned);
            api.render();
        },
        'set-current'(el, api) {
            const id = el.dataset.id;
            if (!stageAt(api, id) || routeOf(api).current === id) return;
            mutateRoute(api, r => setCurrentByAuthor(r, id, api.ctx));
        },
        edit(el, api) { if (stageAt(api, el.dataset.id)) api.nav.push({ app: 'route', type: 'edit', itemId: el.dataset.id }); },
        'insert-above'(el, api) { const x = stageAt(api, el.dataset.id); if (x) api.nav.push({ app: 'route', type: 'edit', itemId: `new:${x.i}` }); },
        'insert-below'(el, api) { const x = stageAt(api, el.dataset.id); if (x) api.nav.push({ app: 'route', type: 'edit', itemId: `new:${x.i + 1}` }); },
        add(el, api) { api.nav.push({ app: 'route', type: 'edit', itemId: `new:${routeOf(api).stages.length}` }); },
        up(el, api) { move(api, el.dataset.id, -1); },
        down(el, api) { move(api, el.dataset.id, 1); },
        async delete(el, api) {
            const x = stageAt(api, el.dataset.id); if (!x) return;
            if (!(await api.confirm({ title: T.route.remove, message: T.route.deleteAsk(x.s.title), okText: T.delete, danger: true }))) return;
            mutateRoute(api, r => {
                r.stages = r.stages.filter(s => s.id !== x.s.id);
                if (r.current === x.s.id) r.current = null;
                r.updatedAt = Date.now();
            });
            open.delete(x.s.id);
        },
        async copy(el, api) { const x = stageAt(api, el.dataset.id); if (x) await api.copy(stageToPlain(x.s, x.i + 1)); },
        save(el, api) {
            const top = api.nav.top();
            const form = api.shadow.querySelector('.pd-route-form'); if (!form) return;
            const vals = {};
            for (const [k] of FORM_FIELDS) vals[k] = form.querySelector(`[data-field="${k}"]`)?.value.trim() || '';
            if (!vals.title) { api.toast(T.route.needTitle); return; }
            const key = String(top.itemId);
            const ok = api.store.mutate(d => {
                const r = d.route;
                if (key.startsWith('new:')) {
                    const at = Math.min(Math.max(Number(key.slice(4)) || 0, 0), r.stages.length);
                    r.stages.splice(at, 0, { id: api.store.id(), ...vals });
                } else {
                    const s = r.stages.find(x => x.id === key); if (!s) return;
                    Object.assign(s, vals);
                }
                r.updatedAt = Date.now();
            });
            if (!ok) { api.toast(T.route.notReady, 'error'); return; }
            api.nav.back();
        },
        pin(el, api) {
            const route = routeOf(api), dr = route.draft;
            if (!dr) return;
            if (dr.base !== route.updatedAt && armed !== dr.at) { armed = dr.at; api.render(); return; }
            mutateRoute(api, r => {
                const d = r.draft; if (!d) return;
                r.stages = [...keptFor(r, d), ...d.stages];
                setCurrentByAuthor(r, d.stages[0].id, api.ctx);
                r.draft = null;
            });
            armed = null;
            api.toast(T.route.pinned);
        },
        discard(el, api) { armed = null; mutateRoute(api, r => { r.draft = null; }); },
        'ask-yes'(el, api) {
            mutateRoute(api, r => {
                const a = r.ask;
                r.ask = null;
                if (!a || indexOfStage(r, a.to) < 0) return;
                r.current = a.to;
                pushMove(r, { to: a.to, floor: a.floor, sig: a.sig, by: 'confirm' });
                r.updatedAt = Date.now();
            });
        },
        'ask-no'(el, api) { mutateRoute(api, r => { r.ask = null; r.askNo = { floor: currentFloor(api.ctx) ?? 0 }; }); },
        'lost-back'(el, api) {
            mutateRoute(api, r => {
                const lost = lostBasis(r, api.ctx); if (!lost) return;
                r.moves.pop();
                r.current = lost.back;
                r.updatedAt = Date.now();
            });
        },
        'lost-keep'(el, api) {
            mutateRoute(api, r => {
                const last = r.moves[r.moves.length - 1]; if (!last) return;
                const sig = floorSig(api.ctx, last.floor);
                if (sig) last.sig = sig; else { last.floor = null; last.sig = ''; } // 那一楼没了：以后不再拿它比
                r.updatedAt = Date.now();
            });
        },
        'from-main'(el, api) {
            const b = branch;
            if (!b || b.chatId !== api.store.chatId || !b.route) return;
            const src = b.route;
            const ok = api.store.mutate(d => {
                if (d.route.stages.length) return;
                const stages = JSON.parse(JSON.stringify(src.stages));
                d.route = { ...emptyRoute(), stages, current: stages.some(s => s.id === src.current) ? src.current : null, updatedAt: Date.now() };
            });
            if (ok) api.toast(T.route.imported);
            api.render();
        },
    };

    function move(api, id, dir) {
        mutateRoute(api, r => {
            const i = indexOfStage(r, id), j = i + dir;
            if (i < 0 || j < 0 || j >= r.stages.length) return;
            [r.stages[i], r.stages[j]] = [r.stages[j], r.stages[i]];
            r.updatedAt = Date.now();
        });
    }

    return {
        id: 'route',
        label: T.apps.route,
        tone: 'lilac',
        icon: ICON_APP_ROUTE,
        enabled: true,
        home: 'main',
        skinUrl: ROUTE_SKIN_URL,
        reset() { pending = null; lastError = null; armed = null; open = new Map(); whyOpen = new Set(); branch = null; noteFor = null; },
        screens: {
            main: { render: (_s, api) => mainHtml(api) },
            edit: {
                render: (screen, api) => editHtml(api, screen),
                mounted(el) { el.querySelectorAll('.pd-route-form textarea').forEach(autosize); },
                /** 数据变了（别的设备合并进来、保存回来）不重画表单，免得把改到一半的字冲掉。 */
                refresh: el => !!el.querySelector('.pd-route-form [data-field]'),
            },
        },
        inputs: { autosize: el => autosize(el) },
        actions,
    };
}

function autosize(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 220) + 'px';
}
