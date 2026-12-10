// 代码块上的两个按钮（复制、钉到便签）是聊天、小剧场、下一步三个 app 共用的：
// renderMarkdown 的代码块按钮发出 data-action="<前缀>:copy-code" / "<前缀>:pin-code"，
// data-ref 是消息/番外/批次的 id，data-block 是第几个代码块。
import { extractCodeBlocks } from '../../core/markdown.js';
import { addNote } from '../notes/app.js';
import { T } from '../../ui/strings.js';

/**
 * @param {{source:string, findText:(api:object, ref:string)=>string|null|undefined}} opt
 *   source 是钉到便签时记的来源（chat / next / theater）；findText 按 ref 找回那段原文。
 */
export function makeCodeActions({ source, findText }) {
    const codeOf = (api, el) => {
        const text = findText(api, el.dataset.ref);
        if (text == null) return null;
        return extractCodeBlocks(text)[Number(el.dataset.block)] ?? null;
    };
    return {
        async 'copy-code'(el, api) {
            const code = codeOf(api, el);
            if (code != null) await api.copy(code, el);
        },
        'pin-code'(el, api) {
            const code = codeOf(api, el);
            if (code != null && addNote(api.store, { text: code, source })) api.toast(T.toast.pinned);
        },
    };
}
