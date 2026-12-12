// 便签 app：纯文本，不调模型，不参与任何生成。
import { escapeHtml } from '../../core/escape.js';
import { T } from '../../ui/strings.js';
import { ICON_BACK, ICON_COPY, ICON_EDIT, ICON_TRASH, ICON_UP, ICON_DOWN, ICON_CHECK, ICON_APP_NOTES } from '../../ui/icons.js';

export const NOTES_SKIN_URL = new URL('./skin.css', import.meta.url).href;

/** 加一条便签。聊天 app 的「钉到便签」也走这里，所以放在模块级导出。 */
export function addNote(store, { text, source = 'manual', stage = null }) {
    const t = String(text ?? '').trim();
    if (!t) return null;
    const now = Date.now();
    const note = { id: store.id(), text: t, done: false, createdAt: now, updatedAt: now, source };
    if (stage) note.stage = stage; // 航线 app「在这段加便签」：钉在这一段
    const ok = store.mutate(d => { d.notes.unshift(note); });
    return ok ? note : null;
}

/** 桌面小组件用：最前面三条没用完的。 */
export function frontNotes(store, n = 3) {
    return (store.data?.notes || []).filter(x => !x.done).slice(0, n);
}

function fmtTime(ts) {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

let editingId = null;

function ordered(store) {
    const all = store.data?.notes || [];
    return [...all.filter(n => !n.done), ...all.filter(n => n.done)];
}

/** 便签钉在航线的哪一段：{ n, title }；没钉、或那段已经删了返回 null。 */
function stageOf(route, n) {
    if (!n.stage) return null;
    const i = (route?.stages || []).findIndex(s => s.id === n.stage);
    return i < 0 ? null : { n: i + 1, title: route.stages[i].title };
}

function stageSelectHtml(route, n) {
    const stages = route?.stages || [];
    if (!stages.length) return '';
    const cur = stageOf(route, n) ? n.stage : '';
    return `<label class="pd-note-stage"><span>${T.notes.stageLabel}</span><select class="pd-note-stage-select">
        <option value=""${cur ? '' : ' selected'}>${T.notes.noStage}</option>
        ${stages.map((s, i) => `<option value="${escapeHtml(s.id)}"${s.id === cur ? ' selected' : ''}>${escapeHtml(T.notes.stageOption(i + 1, s.title))}</option>`).join('')}
    </select></label>`;
}

function cardHtml(n, list, route) {
    const same = list.filter(x => x.done === n.done);
    const i = same.indexOf(n);
    const src = T.notes.source[n.source] || T.notes.source.manual;
    const st = stageOf(route, n);
    if (editingId === n.id) {
        return `<li class="pd-note editing" data-id="${escapeHtml(n.id)}">
            <textarea class="pd-note-edit" data-oninput="notes:autosize" rows="3">${escapeHtml(n.text)}</textarea>
            ${stageSelectHtml(route, n)}
            <div class="pd-note-row">
                <button class="pd-btn ghost" data-action="notes:edit-cancel">${T.cancel}</button>
                <button class="pd-btn" data-action="notes:edit-save" data-id="${escapeHtml(n.id)}">${T.notes.editSave}</button>
            </div></li>`;
    }
    return `<li class="pd-note${n.done ? ' done' : ''}" data-id="${escapeHtml(n.id)}">
        <button class="pd-note-check" data-action="notes:toggle" data-id="${escapeHtml(n.id)}" aria-pressed="${n.done}" title="${n.done ? T.notes.undo : T.notes.markDone}">${n.done ? ICON_CHECK : ''}</button>
        <div class="pd-note-main">
            <div class="pd-note-text">${escapeHtml(n.text)}</div>
            <div class="pd-note-meta">${escapeHtml(src)} · ${fmtTime(n.createdAt)}${st ? ` · ${escapeHtml(T.notes.pinnedTo(st.n, st.title))}` : ''}${n.done ? ` · ${T.notes.done}` : ''}</div>
            <div class="pd-note-actions">
                <button class="pd-icon-btn" data-action="notes:copy" data-id="${escapeHtml(n.id)}" title="${T.copy}">${ICON_COPY}</button>
                <button class="pd-icon-btn" data-action="notes:edit" data-id="${escapeHtml(n.id)}" title="${T.edit}">${ICON_EDIT}</button>
                <button class="pd-icon-btn" data-action="notes:up" data-id="${escapeHtml(n.id)}" title="${T.notes.up}" ${i <= 0 ? 'disabled' : ''}>${ICON_UP}</button>
                <button class="pd-icon-btn" data-action="notes:down" data-id="${escapeHtml(n.id)}" title="${T.notes.down}" ${i >= same.length - 1 ? 'disabled' : ''}>${ICON_DOWN}</button>
                <button class="pd-icon-btn danger" data-action="notes:delete" data-id="${escapeHtml(n.id)}" title="${T.delete}">${ICON_TRASH}</button>
            </div>
        </div></li>`;
}

function listHtml(api) {
    const list = ordered(api.store);
    if (!list.length) return `<div class="pd-empty">${T.notes.empty}</div>`;
    return `<ul class="pd-note-list">${list.map(n => cardHtml(n, list, api.store.data?.route)).join('')}</ul>`;
}

export function createNotesApp() {
    const find = (api, id) => (api.store.data?.notes || []).find(n => n.id === id);
    const touch = (api, fn) => { api.store.mutate(fn); api.render(); };

    const actions = {
        add(el, api) {
            const input = api.shadow.querySelector('.pd-note-input');
            const text = input?.value.trim();
            if (!text) { api.toast(T.toast.emptyNote); return; }
            if (!addNote(api.store, { text, source: 'manual' })) { api.toast(T.toast.readFailed(api.store.status.readError || T.status.loading), 'error'); return; }
            input.value = ''; input.style.height = 'auto';
            api.render();
        },
        toggle(el, api) {
            const n = find(api, el.dataset.id); if (!n) return;
            touch(api, () => { n.done = !n.done; n.updatedAt = Date.now(); });
        },
        async copy(el, api) {
            const n = find(api, el.dataset.id); if (!n) return;
            await api.copy(n.text, el);
        },
        edit(el, api) {
            editingId = el.dataset.id; api.render();
            const ta = api.shadow.querySelector('.pd-note-edit');
            if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; }
        },
        'edit-cancel'(el, api) { editingId = null; api.render(); },
        'edit-save'(el, api) {
            const n = find(api, el.dataset.id); if (!n) { editingId = null; api.render(); return; }
            const text = api.shadow.querySelector('.pd-note-edit')?.value.trim();
            if (!text) { api.toast(T.toast.emptyNote); return; }
            const sel = api.shadow.querySelector('.pd-note-stage-select'); // 没有航线时没有这个框，stage 原样不动
            editingId = null;
            touch(api, () => {
                n.text = text; n.updatedAt = Date.now();
                if (sel) { if (sel.value) n.stage = sel.value; else delete n.stage; }
            });
        },
        async delete(el, api) {
            const n = find(api, el.dataset.id); if (!n) return;
            if (!(await api.confirm({ title: T.notes.deleteAsk, message: n.text.slice(0, 60), okText: T.delete, danger: true }))) return;
            touch(api, d => { d.notes = d.notes.filter(x => x.id !== n.id); api.store.tombstone(n.id); });
        },
        up(el, api) { move(api, el.dataset.id, -1); },
        down(el, api) { move(api, el.dataset.id, 1); },
    };

    return {
        id: 'notes',
        label: T.apps.notes,
        tone: 'lilac',
        icon: ICON_APP_NOTES,
        enabled: true,
        home: 'list',
        skinUrl: NOTES_SKIN_URL,
        reset() { editingId = null; },
        screens: {
            list: {
                render(_screen, api) {
                    return `<div class="pd-header"><button class="pd-icon-btn" data-action="back" title="${T.back}">${ICON_BACK}</button><div class="pd-header-title">${T.notes.title}</div></div>
                    <div class="pd-note-add">
                        <textarea class="pd-note-input" rows="1" data-oninput="notes:autosize" data-onkey="notes:add-key" placeholder="${T.notes.placeholder}"></textarea>
                        <button class="pd-btn" data-action="notes:add">${T.notes.add}</button>
                    </div>
                    <div class="pd-scroll pd-note-scroll">${listHtml(api)}</div>`;
                },
                refresh(el, _screen, api) {
                    const box = el.querySelector('.pd-note-scroll');
                    if (!box) return false;
                    const top = box.scrollTop;
                    box.innerHTML = listHtml(api);
                    box.scrollTop = top;
                    return true;
                },
            },
        },
        inputs: {
            autosize(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 160) + 'px'; },
        },
        keys: {
            'add-key'(ev, el, api) {
                if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229 && !matchMedia('(pointer: coarse)').matches) {
                    ev.preventDefault();
                    actions.add(el, api);
                }
            },
        },
        actions,
    };
}

function move(api, id, dir) {
    api.store.mutate(d => {
        const i = d.notes.findIndex(n => n.id === id);
        if (i < 0) return;
        const done = d.notes[i].done;
        let j = i + dir;
        while (j >= 0 && j < d.notes.length && d.notes[j].done !== done) j += dir;
        if (j < 0 || j >= d.notes.length) return;
        [d.notes[i], d.notes[j]] = [d.notes[j], d.notes[i]];
        // 两条的时间戳都刷新：合并时才不会被对端的旧顺序顶回去
        d.notes[i].updatedAt = d.notes[j].updatedAt = Date.now();
    });
    api.render();
}
