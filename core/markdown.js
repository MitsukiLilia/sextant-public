// 渲染与复制。先转义再渲染，只认这些：段落、标题（# 到 ###）、无序/有序列表、粗体、斜体、
// 行内代码、代码块、引用、分隔线、表格。别的 Markdown 语法一律当普通文字。
import { escapeHtml } from './escape.js';
import { ICON_COPY, ICON_PIN } from '../ui/icons.js';

const FENCE = /^\s{0,3}```/;

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const isTableRow = line => /^\s*\|.*\|\s*$/.test(line);
const splitRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

/** 把文本切成块。代码块在这里就取出原文，渲染和「按序号取回代码」共用同一套切分，序号才不会错位。 */
function tokenize(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (FENCE.test(line)) {
            const lang = (/^\s{0,3}```\s*([\w-]*)/.exec(line)?.[1] || '').toLowerCase();
            const buf = [];
            i++;
            while (i < lines.length && !FENCE.test(lines[i])) buf.push(lines[i++]);
            if (i < lines.length) i++; // 吃掉收尾围栏；没有收尾（模型被截断）就当作到文末
            blocks.push({ type: 'code', lang, text: buf.join('\n') });
            continue;
        }
        if (!line.trim()) { i++; continue; }
        let m;
        if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { blocks.push({ type: 'h', level: m[1].length, text: m[2] }); i++; continue; }
        if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ type: 'hr' }); i++; continue; }
        // 表格：一行表头 + 一行分隔（|---|:--:|），后面跟若干行。模型很爱用表格列伏笔，不认的话满屏都是竖线。
        if (isTableRow(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
            const head = splitRow(line);
            i += 2;
            const rows = [];
            while (i < lines.length && isTableRow(lines[i])) rows.push(splitRow(lines[i++]));
            blocks.push({ type: 'table', head, rows });
            continue;
        }
        if (/^\s{0,3}>/.test(line)) {
            const buf = [];
            while (i < lines.length && /^\s{0,3}>/.test(lines[i])) buf.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
            blocks.push({ type: 'quote', text: buf.join('\n') });
            continue;
        }
        if (/^\s*[-*+]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ''));
            blocks.push({ type: 'ul', items });
            continue;
        }
        if (/^\s*\d+[.)]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
            blocks.push({ type: 'ol', items });
            continue;
        }
        const buf = [];
        while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !/^(#{1,3})\s+/.test(lines[i])
            && !/^\s{0,3}>/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])
            && !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(lines[i])
            && !(isTableRow(lines[i]) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) buf.push(lines[i++]);
        if (!buf.length) { buf.push(lines[i++]); } // 兜底：保证每轮循环都前进
        blocks.push({ type: 'p', text: buf.join('\n') });
    }
    return blocks;
}

/** 按出现顺序返回消息里所有代码块的原文。 */
export function extractCodeBlocks(text) {
    return tokenize(text).filter(b => b.type === 'code').map(b => b.text);
}

function inline(raw) {
    const held = [];
    // 行内代码先摘出来，里面的星号不参与粗斜体。\u0000 是占位分隔符，先把输入里自带的清掉。
    let s = String(raw).replace(/\u0000/g, '');
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { held.push(`<code>${escapeHtml(c)}</code>`); return `\u0000${held.length - 1}\u0000`; });
    s = escapeHtml(s);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(?<!\*)\*(?!\*)(?!\s)(.+?)(?<!\s)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => held[Number(n)]);
    return s.replace(/\n/g, '<br>');
}

/**
 * @param {string} text
 * @param {{prefix?:string, ref?:string, codeBlock?:(code:{lang:string,text:string}, index:number)=>string|null}} [opt]
 *   prefix 是代码块按钮的动作前缀（"chat" → data-action="chat:copy-code"），ref 写进按钮的 data-ref，宿主据此找回这条消息。
 *   codeBlock 让宿主把某些代码块画成别的样子（聊天里的 ```route 画成航线草稿卡）；返回 null 就照普通代码块画。序号照常计数。
 */
export function renderMarkdown(text, { prefix = '', ref = '', codeBlock = null } = {}) {
    const act = name => `data-action="${prefix ? prefix + ':' : ''}${name}"`;
    let codeIdx = 0;
    const out = tokenize(text).map(b => {
        switch (b.type) {
            case 'h': return `<h${b.level + 2} class="pd-md-h">${inline(b.text)}</h${b.level + 2}>`;
            case 'hr': return '<hr class="pd-md-hr">';
            case 'quote': return `<blockquote class="pd-md-quote">${inline(b.text)}</blockquote>`;
            case 'ul': return `<ul>${b.items.map(it => `<li>${inline(it)}</li>`).join('')}</ul>`;
            case 'ol': return `<ol>${b.items.map(it => `<li>${inline(it)}</li>`).join('')}</ol>`;
            case 'table': {
                const n = b.head.length;
                const row = (cells, tag) => `<tr>${Array.from({ length: n }, (_, k) => `<${tag}>${inline(cells[k] ?? '')}</${tag}>`).join('')}</tr>`;
                return `<div class="pd-md-tablewrap"><table class="pd-md-table"><thead>${row(b.head, 'th')}</thead><tbody>${b.rows.map(r => row(r, 'td')).join('')}</tbody></table></div>`;
            }
            case 'code': {
                const idx = codeIdx++;
                const custom = codeBlock ? codeBlock({ lang: b.lang, text: b.text }, idx) : null;
                if (custom != null) return custom;
                const attrs = `data-ref="${escapeHtml(ref)}" data-block="${idx}"`;
                return `<div class="pd-code">`
                    + `<button type="button" class="pd-code-copy" ${act('copy-code')} ${attrs} title="复制" aria-label="复制代码">${ICON_COPY}</button>`
                    + `<pre><code>${escapeHtml(b.text)}</code></pre>`
                    + `<div class="pd-code-foot"><button type="button" class="pd-code-pin" ${act('pin-code')} ${attrs}>${ICON_PIN}<span>钉到便签</span></button></div>`
                    + `</div>`;
            }
            default: return `<p>${inline(b.text)}</p>`;
        }
    });
    return out.join('');
}

// ── 复制 ──

function legacyCopy(text) {
    // 用 http 的局域网地址打开酒馆时没有 navigator.clipboard，退回到临时 textarea + execCommand。
    // textarea 必须挂在 document.body 上（Shadow DOM 里的选区 execCommand 取不到）。
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.body.appendChild(ta);
    try {
        ta.focus({ preventScroll: true });
        ta.select();
        ta.setSelectionRange(0, text.length);
        return !!document.execCommand('copy');
    } catch {
        return false;
    } finally {
        ta.remove();
    }
}

/** @returns {Promise<boolean>} 是否复制成功 */
export async function copyText(text) {
    const t = String(text ?? '');
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(t);
            return true;
        }
    } catch { /* 权限或非安全上下文：落到下面的退路 */ }
    return legacyCopy(t);
}

/** 只渲染一行内的粗体、斜体、行内代码（先转义）。下一步里的「航线：」小卡用。 */
export { inline as renderInline };
