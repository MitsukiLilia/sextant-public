// 时间与楼层的显示格式，小剧场和下一步共用。
const p2 = n => String(n).padStart(2, '0');

/** 2026-12-10：导出 TXT 和文件名用。 */
export function isoDate(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/** 12月10日（不是今年就带上年份）：列表和阅读页用。 */
export function shortDate(ts) {
    const d = new Date(ts);
    const md = `${d.getMonth() + 1}月${d.getDate()}日`;
    return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

/** 12月10日 14:32 */
export function shortDateTime(ts) {
    const d = new Date(ts);
    return `${shortDate(ts)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** 发起生成时的酒馆楼层（从 0 起算）；取不到返回 null，界面就不显示「第 N 楼时」。只读 ctx.chat.length。 */
export function currentFloor(ctx) {
    let n;
    try { n = ctx.chat?.length; } catch { return null; }
    return Number.isFinite(n) && n > 0 ? n - 1 : null;
}
