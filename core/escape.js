// 全插件唯一的 HTML 转义。属性值里的引号也必须转：话题名、便签文字、模型回复都会被拼进
// data-* 属性，一个引号就能提前闭合属性、往标签里塞新属性；Shadow DOM 只隔离样式，不隔离脚本执行。
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
}
