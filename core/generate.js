// 生成的统一入口。铁律：只走酒馆自己的 generateQuietPrompt，模型读到的就是主聊天下一次会发出去的
// 整份提示词，末尾加一段本插件的指令。这里不拼上下文，也不提供任何「读取范围」参数。
//
// 本期不流式：generateQuietPrompt 走的生成类型是 'quiet'，酒馆里流式的条件是 type !== 'quiet'。

/**
 * @param {{generateQuietPrompt:Function, getChatId:()=>string|undefined, isOffline?:()=>boolean}} env
 */
export function createGenerator(env) {
    const locks = new Map();        // appId -> true；每个 app 一把锁，互不影响
    const settledHooks = new Set(); // (appId, result) => void，shell 用来点亮悬浮按钮

    /**
     * @param {{appId:string, instruction:string, onDone?:(text:string)=>void}} opt
     * @returns {Promise<{ok:true,text:string}|{ok:false,error:string,discarded?:boolean,skipped?:string}>}
     */
    async function runQuiet({ appId, instruction, onDone }) {
        // 锁必须在第一个 await 之前就上，否则连点两下能双开两次生成。
        if (locks.get(appId)) return { ok: false, skipped: 'busy', error: '上一次生成还没结束' };
        locks.set(appId, true);
        const chatId = env.getChatId();
        let result;
        try {
            let text;
            try {
                text = await env.generateQuietPrompt({ quietPrompt: instruction });
            } catch (err) {
                // 请求本身失败：错误原话原样交给界面，手机上看不到酒馆后台，界面是唯一能看到报错的地方。
                console.error('[Sextant] 生成失败', err);
                result = { ok: false, error: describeError(err) };
            }
            if (!result) {
                text = typeof text === 'string' ? text.trim() : '';
                // 酒馆没连上 API 时 generateQuietPrompt 不报错、只回空串（沙盒酒馆里实测）；这时把真正的原因说出来
                if (!text) result = { ok: false, error: env.isOffline?.() ? '酒馆现在没有连上任何 API，先在酒馆里连接好再试' : '模型没有返回任何内容' };
                else if (env.getChatId() !== chatId) result = { ok: false, discarded: true, error: '聊天已切换，这次的回复没有保存' };
                else {
                    try { onDone?.(text); result = { ok: true, text }; }
                    catch (err) { console.error('[Sextant] 写入回复失败', err); result = { ok: false, error: `回复已生成，但写入失败：${describeError(err)}` }; }
                }
            }
        } finally {
            locks.delete(appId);
        }
        for (const cb of settledHooks) { try { cb(appId, result); } catch (e) { console.error('[Sextant]', e); } }
        return result;
    }

    return {
        runQuiet,
        isBusy: appId => !!locks.get(appId),
        onSettled(cb) { settledHooks.add(cb); return () => settledHooks.delete(cb); },
    };
}

function describeError(err) {
    if (!err) return '未知错误';
    if (typeof err === 'string') return err;
    return err.message || String(err);
}
