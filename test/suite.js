// 试衣间的自动化检查：M0 任务书 §10 的十二条 + 几条补充，M1 任务书 §6 的十七条（M1-1 起），以及航线（H-1 起）。
// 页面加载后可以点「运行全部」，也可以由无头浏览器调用 window.runSuite()。
import { mock } from './mock-script.js';
import { fileNameFor, mergeData, normalizeData, emptyData, MAX_NEXT_ROUNDS, emptyRoute, normalizeRoute, hashString } from '../core/store.js';
import { buildInstruction, buildExport, INSTRUCTION_TEMPLATE, ROUTE_SEGMENT as ROUTE_SEGMENT_CHAT } from '../apps/chat/app.js';
import { parseRoute, stageToFormat, stageToPlain, PLAN_TEMPLATE, buildPlanInstruction, routeBrief, parseStageLine, shouldAsk, lostBasis } from '../apps/route/model.js';
import { buildInstruction as theaterInstruction, INSTRUCTION_TEMPLATE as THEATER_TEMPLATE, buildExport as theaterExport, splitTitle } from '../apps/theater/app.js';
import { buildInstruction as nextInstruction, INSTRUCTION_TEMPLATE as NEXT_TEMPLATE } from '../apps/next/app.js';

const H = () => globalThis.__PD_TEST__.handles;
const host = () => document.getElementById('pd-shadow-host');
const sh = () => host()?.shadowRoot;
const $ = s => sh()?.querySelector(s);
const $$ = s => [...(sh()?.querySelectorAll(s) || [])];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const text = el => (el?.textContent || '').trim();

async function until(pred, label, ms = 5000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
        try { const v = await pred(); if (v) return v; } catch { /* 还没就绪 */ }
        await sleep(25);
    }
    throw new Error(`等待超时：${label}`);
}
function ok(cond, msg) { if (!cond) throw new Error(`断言失败：${msg}`); }
const click = el => { ok(el, '要点的元素不存在'); el.click(); };
/** 真实点击：execCommand('copy') 只认带用户激活的点击，脚本合成的 click 不算。
 *  无头浏览器通过 CDP 的 Input.dispatchMouseEvent 送真点击；手动打开试衣间时没有这个绑定，就退回合成点击。 */
async function realClick(el) {
    ok(el, '要点的元素不存在');
    if (typeof window.__cdpClick !== 'function') { el.click(); return false; }
    const r = el.getBoundingClientRect();
    await new Promise(resolve => { window.__cdpClickDone = resolve; window.__cdpClick(JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 })); });
    return true;
}

// ── 环境复位 ──
async function clearIDB() {
    await new Promise((resolve, reject) => {
        const req = indexedDB.open('sextant', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('docs', { keyPath: 'chatId' });
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('docs', 'readwrite');
            tx.objectStore('docs').clear();
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
    });
}
function clearLegacy() { for (const k of Object.keys(localStorage)) if (k.startsWith('pd_history_')) localStorage.removeItem(k); }

let seq = 0;
async function setup(prefix = 't') {
    H().shell.close();
    mock.reset();
    await clearIDB(); clearLegacy();
    const id = `${prefix}-${++seq}-${Date.now().toString(36)}`;
    await mock.switchChat(id);
    await until(() => H().store.chatId === id && H().store.status.ready, '聊天数据就绪');
    return id;
}
async function openPhone() {
    if (!H().shell.isOpen()) H().shell.open();
    await until(() => $('.pd-phone'), '小手机出现');
    await sleep(60);
}
async function goDesktop() { H().shell.api.nav.reset(); H().shell.api.render(); await sleep(30); }
async function openApp(id) {
    await openPhone();
    await goDesktop();
    click($(`[data-action="open-app"][data-app="${id}"]`));
    await sleep(60);
}
async function newTopic() {
    await openApp('chat');
    // 只有一个话题时 openApp 会直接落在对话页，先退回话题列表
    if ($('.pd-composer-input')) { click($('[data-action="back"]')); await sleep(40); }
    // 没有话题时列表里有「开始第一个话题」，有话题时点右上角的「新建话题」；两个按钮同一个动作
    click($('[data-action="chat:new-topic"]'));
    await until(() => $('.pd-composer-input'), '进入对话页');
}
async function sendText(t, { wait = true } = {}) {
    const ta = $('.pd-composer-input');
    ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true }));
    const before = $$('.pd-msg.bot').length;
    click($('.pd-send'));
    if (wait) await until(() => $$('.pd-msg.bot').length > before && !$('.pd-wait'), '收到回复');
}
const doc = () => H().store.data;
const savedFile = chatId => { const f = mock.server.files.get(fileNameFor(chatId)); return f ? JSON.parse(f) : null; };
async function saved(chatId, pred, label) {
    return until(() => { const f = savedFile(chatId); return f && pred(f) ? f : null; }, label, 6000);
}

// ── 十二条 ──
const tests = [];
const T = (n, title, fn) => tests.push({ n, title, fn });

T(1, '打开、收起、再打开停在原页面；换聊天后回到桌面', async () => {
    await setup(); await newTopic();
    ok($('.pd-composer-input'), '先进到了对话页');
    H().shell.close(); await sleep(260);
    ok(host().style.display === 'none', '收起后宿主隐藏');
    click(document.getElementById('pd-toggle-btn'));
    await sleep(100);
    ok($('.pd-composer-input'), '再次打开仍停在对话页');
    await mock.switchChat('chat-other-' + Date.now());
    await until(() => H().store.status.ready, '新聊天就绪');
    ok($('.pd-desk'), '换聊天后回到桌面');
    ok(!$('.pd-composer-input'), '对话页不在了');
});

T(2, '两个话题各聊一轮，模型收到的指令里只有当前话题的记录', async () => {
    await setup(); await newTopic();
    await sendText('甲话题的问题：雨夜这场戏要不要写他们和好？');
    const replyA = text($$('.pd-msg.bot .pd-bubble').pop());
    await newTopic();
    await sendText('乙话题的问题：第三章的钥匙什么时候回收？');
    const callB = mock.gen.calls.at(-1);
    ok(callB.startsWith('【场外讨论】'), '指令以【场外讨论】开头');
    ok(callB.includes('乙话题的问题'), '含当前话题的问题');
    ok(!callB.includes('甲话题的问题'), '不含另一个话题的问题');
    ok(!callB.includes('模拟回复 1'), '不含另一个话题的回复');
    ok(callB.includes('林夏: 乙话题的问题') && callB.trimEnd().endsWith('沈砚:'), '末尾是「{{user}}: 这一句」和「{{char}}:」');
    ok(!callB.includes('{{'), '占位符都已替换');
    ok(callB.includes(INSTRUCTION_TEMPLATE.split('\n\n{{history}}')[0]), '指令头部逐字一致');
    // 同一话题再问一句，历史里要带上本话题上一轮、不带当前这句本身两次
    await sendText('乙话题的追问');
    const callB2 = mock.gen.calls.at(-1);
    ok(callB2.includes('林夏: 乙话题的问题') && callB2.includes('沈砚: （模拟回复 2）'), '追问时带上本话题上一轮');
    ok((callB2.match(/乙话题的追问/g) || []).length === 1, '当前这句只出现一次');
    ok(!callB2.includes('甲话题'), '依然不含另一个话题');
    ok(replyA.length > 0, '甲话题确实有过回复');
    // 话题名取第一句话的前 16 个字
    await openApp('chat');
    const names = $$('.pd-topic-name').map(text);
    ok(names.includes('甲话题的问题：雨夜这场戏要不要写他们和好？'.slice(0, 16)), `话题名是第一句的前 16 个字（实际：${names.join(' | ')}）`);
});

T(3, '生成期间收起面板，生成完悬浮按钮亮点，打开后回复在', async () => {
    await setup(); await newTopic();
    mock.gen.mode = 'hold';
    await sendText('收起面板的时候回复会不会丢？', { wait: false });
    await until(() => mock.gen.held, '生成已挂起');
    ok($('.pd-send').disabled, '生成中发送按钮禁用');
    H().shell.close(); await sleep(260);
    ok(document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '生成还没完成时没有圆点');
    mock.release('这是收起期间到的回复。');
    await until(() => !document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '悬浮按钮亮起小圆点');
    click(document.getElementById('pd-toggle-btn'));
    await sleep(120);
    ok(document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '打开后圆点消失');
    ok($$('.pd-msg.bot .pd-bubble').some(b => text(b).includes('收起期间到的回复')), '回复在对话里');
    ok(!$('.pd-send').disabled, '锁已释放');
});

T(4, '生成期间换聊天，回复被丢弃并有提示，两边的记录都没被污染', async () => {
    const A = await setup(); await newTopic();
    mock.gen.mode = 'hold';
    await sendText('这句发出去之后马上换聊天', { wait: false });
    await until(() => mock.gen.held, '生成已挂起');
    const B = 'chat-B-' + Date.now();
    await mock.switchChat(B);
    await until(() => H().store.chatId === B && H().store.status.ready, 'B 就绪');
    mock.release('这条回复属于旧聊天，不该被保存。');
    await until(() => text($('.pd-toast')).includes('聊天已切换，这次的回复没有保存'), '出现丢弃提示');
    ok(H().store.data.chat.topics.length === 0 && H().store.data.notes.length === 0, 'B 的记录是空的');
    await H().store.flush(); await sleep(300);
    const fileA = await saved(A, f => f.chat.topics.length === 1, 'A 的文件已保存');
    const msgs = fileA.chat.topics[0].messages;
    ok(msgs.length === 1 && msgs[0].role === 'user', `A 里只有作者那一句（实际 ${msgs.map(m => m.role)}）`);
    ok(!JSON.stringify(fileA).includes('不该被保存'), 'A 的文件里没有这条回复');
    const fileB = savedFile(B);
    ok(!fileB || !JSON.stringify(fileB).includes('不该被保存'), 'B 的文件里没有这条回复');
    mock.gen.mode = 'ok';
});

T(5, '生成失败、返回空：错误原话 + 重试，记录里没有假回复', async () => {
    await setup(); await newTopic();
    mock.gen.mode = 'fail';
    await sendText('这次会失败', { wait: false });
    await until(() => $('.pd-error'), '出现错误卡片');
    ok(text($('.pd-error-text')).includes('API 返回 429：请求过于频繁（模拟）'), '显示错误原话');
    ok($('.pd-error [data-action="chat:retry"]'), '有重试按钮');
    ok(doc().chat.topics[0].messages.length === 1, '记录里只有作者那一句');
    mock.gen.mode = 'empty';
    click($('.pd-error [data-action="chat:retry"]'));
    await until(() => text($('.pd-error-text')).includes('模型没有返回任何内容'), '返回空也算失败');
    ok(doc().chat.topics[0].messages.length === 1, '返回空后记录里依然没有假回复');
    ok(!$('.pd-send').disabled, '失败后锁释放，发送按钮可用');
    mock.gen.mode = 'ok';
    click($('.pd-error [data-action="chat:retry"]'));
    await until(() => !$('.pd-error') && !$('.pd-wait') && $$('.pd-msg.bot').length === 1, '重试成功');
    ok(doc().chat.topics[0].messages.length === 2, '重试成功后才多一条回复');
});

T(6, '保存失败：「未保存」标记；恢复后自动补存', async () => {
    const id = await setup(); await openPhone(); await openApp('notes');
    mock.server.failSave = true;
    const input = $('.pd-note-input'); input.value = '保存会失败的一条'; input.dispatchEvent(new Event('input', { bubbles: true }));
    click($('[data-action="notes:add"]'));
    await until(() => $$('.pd-tag.warn').some(t => text(t) === '未保存'), '状态栏出现「未保存」', 6000);
    await until(() => text($('.pd-toast')).includes('保存失败：') && text($('.pd-toast')).includes('No space left'), '提示条给出失败原因', 3000);
    ok(!savedFile(id), '服务端确实没有这份文件');
    mock.server.failSave = false;
    // 下次改动时重试
    const input2 = $('.pd-note-input'); input2.value = '恢复之后的一条'; click($('[data-action="notes:add"]'));
    await until(() => !$$('.pd-tag.warn').some(t => text(t) === '未保存'), '标记消失', 6000);
    const f = await saved(id, f => f.notes.length === 2, '服务端补存了两条');
    ok(f.notes.some(n => n.text === '保存会失败的一条'), '先前失败的那条也一起存上了');
    // 也可以点标记手动重试
    mock.server.failSave = 'network';
    click($('[data-action="notes:toggle"]'));
    await until(() => $$('.pd-tag.warn').some(t => text(t) === '未保存'), '网络错误也会挂标记', 6000);
    mock.server.failSave = false;
    click($('[data-action="retry-save"]'));
    await until(() => !$$('.pd-tag.warn').some(t => text(t) === '未保存'), '点标记重试后消失', 6000);
});

T(7, '读文件网络错误：不显示成空数据，也不覆盖服务端', async () => {
    const id = await setup(); await newTopic();
    await sendText('服务端上已经有的一段讨论');
    await H().store.flush(); await sleep(200);
    const before = await saved(id, f => f.chat.topics[0]?.messages.length === 2, '服务端已有这段讨论');
    const uploadsBefore = mock.server.uploads;
    // 情形一：本机副本也没有 → 读失败，界面不能当成空数据
    await clearIDB();
    mock.server.failRead = 'network';
    H().shell.api.nav.reset();
    await mock.switchChat('chat-elsewhere-' + Date.now());
    await mock.switchChat(id);
    await until(() => H().store.status.readFailed, '标记为读取失败');
    await openPhone();
    ok($$('.pd-tag.warn').some(t => text(t) === '读取失败'), '状态栏有「读取失败」');
    ok(text($('.pd-banner')).includes('读取服务端失败'), '有横幅说明');
    await openApp('chat');
    ok(!text($('.pd-topics')).includes('还没有话题'), '话题列表没有显示成「还没有话题」');
    ok(text($('.pd-topics')).includes('读取这个聊天的数据失败'), '话题列表说明是读取失败');
    // 这时候作者写一条便签，保存时必须先读服务端，读不到就不写
    await openApp('notes');
    const input = $('.pd-note-input'); input.value = '读失败期间写的一条'; click($('[data-action="notes:add"]'));
    await sleep(1400);
    ok(mock.server.uploads === uploadsBefore, '读失败期间没有向服务端写任何东西');
    ok($$('.pd-tag.warn').some(t => text(t) === '未保存'), '这条改动被标成「未保存」');
    ok(mock.server.files.get(fileNameFor(id)) === JSON.stringify(before), '服务端文件内容原样没动');
    // 恢复后重试：先合并再写，原来的话题不丢
    mock.server.failRead = false;
    click($('[data-action="retry-read"]'));
    const f = await saved(id, f => f.notes.length === 1 && f.chat.topics.length === 1, '恢复后合并保存');
    ok(f.chat.topics[0].messages.length === 2, '原来的讨论还在');
    ok(f.notes[0].text === '读失败期间写的一条', '读失败期间的那条便签也在');
    // 情形二：有本机副本 → 顶上，并提示
    await H().store.flush(); await sleep(300);
    mock.server.failRead = 'network';
    await mock.switchChat('chat-elsewhere2-' + Date.now());
    await mock.switchChat(id);
    await until(() => H().store.status.usingLocal, '使用本机副本');
    ok(H().store.data.chat.topics.length === 1, '本机副本里有这个话题');
    ok(text($('.pd-toast')).includes('正在使用本机副本') || $$('.pd-tag').some(t => text(t) === '本机副本'), '提示「正在使用本机副本」');
    mock.server.failRead = false;
});

T(8, '旧 pd_history_* 被导入成「以前的讨论」，旧 key 还在', async () => {
    const id = `chat-legacy-${Date.now()}`;
    await setup();
    const legacy = [
        { role: 'user', content: '旧版里的第一句', ts: 1700000000000 },
        { role: 'bot', content: '旧版里的第一句回复', ts: 1700000001000 },
        { role: 'user', content: '旧版里的第二句', ts: 1700000002000 },
    ];
    localStorage.setItem(`pd_history_${id}`, JSON.stringify(legacy));
    await mock.switchChat(id);
    await until(() => H().store.chatId === id && H().store.status.ready, '读入完成');
    await openPhone(); await openApp('chat');
    ok($('.pd-composer-input'), '只有一个话题时直接进对话');
    ok(text($('.pd-header-title')) === '以前的讨论', '话题名叫「以前的讨论」');
    ok($$('.pd-msg').length === 3, '三条消息都导入了');
    ok(localStorage.getItem(`pd_history_${id}`) === JSON.stringify(legacy), '旧 key 原样保留');
    await saved(id, f => f.chat.topics[0]?.name === '以前的讨论', '已存到服务端');
    click($('[data-action="back"]'));
    await sleep(50);
    ok($$('.pd-topic-name').map(text).includes('以前的讨论'), '返回是话题列表');
});

T(9, '代码块的复制在 navigator.clipboard 被拿掉时仍然成功', async () => {
    await setup(); await newTopic();
    const code = '你不必现在回答我。\n等雨停了再说也不迟。';
    mock.gen.reply = () => `可以这样写：\n\n\`\`\`\n${code}\n\`\`\`\n\n用在第七楼的结尾就够了。`;
    await sendText('给我一句台词');
    const desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard');
    const realExec = document.execCommand.bind(document);
    let copied = null, execResult = null;
    document.execCommand = cmd => {
        if (cmd === 'copy') copied = document.activeElement?.value ?? null;
        execResult = realExec(cmd);
        return execResult;
    };
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    try {
        ok(navigator.clipboard === undefined, 'navigator.clipboard 已被拿掉');
        const btn = $('.pd-code-copy');
        const size = btn.getBoundingClientRect();
        ok(size.width >= 40 && size.height >= 40, `复制按钮触控区 ≥ 40px（实际 ${size.width}×${size.height}）`);
        const real = await realClick(btn);
        await until(() => btn.classList.contains('copied') || text($('.pd-toast')).includes('复制失败'), '复制有结果');
        if (!real) console.warn('[试衣间] 第 9 条用的是合成点击，execCommand 可能因缺少用户激活而失败；请用真实点击复测');
        ok(copied === code, `退路复制了代码块原文（实际 ${JSON.stringify(copied)}）`);
        ok(btn.classList.contains('copied') && btn.querySelector('svg path[d^="M5 12.5"]'), '按钮变成对勾');
        await sleep(1600);
        ok(!btn.classList.contains('copied'), '约 1.5 秒后恢复');
        // 两种办法都失败 → 提示
        document.execCommand = () => false;
        click($('.pd-code-copy'));
        await until(() => text($('.pd-toast')).includes('复制失败，请长按文字手动复制'), '失败时的提示');
    } finally {
        document.execCommand = realExec;
        if (desc) delete navigator.clipboard;
    }
    const pre = $('.pd-code pre');
    ok(getComputedStyle(pre).whiteSpace === 'pre-wrap' && pre.scrollWidth <= pre.clientWidth + 1, '代码块自动换行、无横向滚动');
    ok($('.pd-code-foot [data-action="chat:pin-code"]'), '代码块下方有「钉到便签」');
});

T(10, '钉一条：便签 app 与桌面小组件都出现；切换用完、排序、删除后刷新仍在', async () => {
    const id = await setup(); await newTopic();
    mock.gen.reply = () => '先留着这一段设定：矛盾在第十楼爆发。\n\n```\n你不必现在回答我。\n```';
    await sendText('伏笔怎么收');
    click($('.pd-msg.bot [data-action="chat:pin"]'));
    await until(() => text($('.pd-toast')).includes('已钉到便签'), '提示「已钉到便签」');
    ok(H().store.data.notes.length === 1, '钉了一条');
    ok($('.pd-composer-input'), '钉完不跳转');
    click($('.pd-code-pin'));
    await sleep(60);
    ok(H().store.data.notes.length === 2 && H().store.data.notes[0].text === '你不必现在回答我。', '代码块只钉代码本身');
    // 手写第三条
    await openApp('notes');
    const input = $('.pd-note-input'); input.value = '手写的第三条'; click($('[data-action="notes:add"]'));
    await sleep(60);
    ok($$('.pd-note').length === 3, '便签 app 里三条');
    ok(text($$('.pd-note-meta')[0]).startsWith('手写') && text($$('.pd-note-meta')[1]).startsWith('聊天'), '来源标注：手写 / 聊天');
    await goDesktop();
    ok($$('.pd-widget-list li').length === 3, '桌面小组件显示三条');
    ok(text($('.pd-widget-list')).includes('手写的第三条'), '小组件里有这条');
    // 切换「用完」、排序、删除
    await openApp('notes');
    const firstId = $$('.pd-note')[0].dataset.id;
    click($$('.pd-note')[0].querySelector('[data-action="notes:toggle"]'));
    await sleep(60);
    ok($$('.pd-note')[2].dataset.id === firstId && $$('.pd-note')[2].classList.contains('done'), '用完的沉到下面并划线');
    ok(text($$('.pd-note')[0]).includes('你不必现在回答我。'), '没用完的还在上面');
    click($$('.pd-note')[1].querySelector('[data-action="notes:up"]'));
    await sleep(60);
    const orderAfterUp = $$('.pd-note').map(n => n.dataset.id);
    ok(text($$('.pd-note')[0]).includes('先留着这一段设定'), '上移生效');
    // 删除最后一条（已用完的那条）
    click($$('.pd-note')[2].querySelector('[data-action="notes:delete"]'));
    await until(() => $('.pd-dialog'), '删除要确认');
    click($('[data-dlg="ok"]'));
    await sleep(80);
    ok($$('.pd-note').length === 2, '删除后剩两条');
    await goDesktop();
    ok($$('.pd-widget-list li').length === 2, '小组件同步');
    // 刷新：只留服务端，清掉本机副本，重新读
    const expectIds = orderAfterUp.slice(0, 2);
    await H().store.flush(); await sleep(400);
    await clearIDB();
    await mock.switchChat('chat-else-' + Date.now());
    await mock.switchChat(id);
    await until(() => H().store.chatId === id && H().store.status.ready, '刷新后读入');
    ok(H().store.data.notes.map(n => n.id).join() === expectIds.join(), '刷新后顺序与内容一致');
    ok(H().store.data.notes.every(n => !n.done), '刷新后状态一致');
});

T(11, '导出的 TXT 与当前话题一致，不含别的话题', async () => {
    await setup(); await newTopic();
    await sendText('甲：第一个话题的内容');
    await newTopic();
    await sendText('乙：第二个话题的内容\n带一个换行');
    await sendText('乙：追问');
    const captured = [];
    const realCreate = URL.createObjectURL;
    URL.createObjectURL = b => { captured.push({ blob: b }); return realCreate.call(URL, b); };
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) captured.at(-1).filename = this.download; };
    try {
        click($('[data-action="chat:menu"]'));
        click($('[data-action="chat:export"]'));
        await until(() => captured.length && captured[0].filename, '触发了下载');
    } finally { URL.createObjectURL = realCreate; HTMLAnchorElement.prototype.click = realClick; }
    const out = await captured[0].blob.text();
    const topic = doc().chat.topics.find(t => t.messages[0].content.startsWith('乙'));
    const expected = topic.messages.map(m => `${m.role === 'user' ? '林夏' : '沈砚'}: ${m.content}`).join('\n\n');
    ok(out === expected, `导出内容与话题一致\n导出：${out}\n期望：${expected}`);
    ok(!out.includes('甲：'), '不含别的话题');
    ok(out.split('\n\n').length === 4, '一条一段');
    ok(/^讨论_沈砚_乙：第二个话题的内容 带一个换行_\d{4}-\d{2}-\d{2}\.txt$/.test(captured[0].filename), `文件名带角色名、话题名、日期（${captured[0].filename}）`);
    ok(out === buildExport(topic, { user: '林夏', char: '沈砚' }), '与 buildExport 一致');
});

// ── 补充 ──
T('补1', '多设备同时改：保存前先合并，不整份覆盖', async () => {
    const id = await setup(); await openPhone(); await openApp('notes');
    const add = t => { const i = $('.pd-note-input'); i.value = t; click($('[data-action="notes:add"]')); };
    add('本机的第一条');
    const f1 = await saved(id, f => f.notes.length === 1, '先存一份');
    // 另一台设备往服务端写了一条更新的内容（savedAt 更大）
    const other = JSON.parse(JSON.stringify(f1));
    other.savedAt = f1.savedAt + 5000;
    other.notes.push({ id: 'other-device-1', text: '另一台设备写的', done: false, createdAt: Date.now(), updatedAt: Date.now(), source: 'manual' });
    mock.server.files.set(fileNameFor(id), JSON.stringify(other));
    add('本机的第二条');
    const f2 = await saved(id, f => f.notes.length === 3, '合并后保存');
    ok(f2.notes.some(n => n.text === '另一台设备写的') && f2.notes.some(n => n.text === '本机的第二条'), '两边的条目都在');
    ok(H().store.data.notes.length === 3, '界面数据也合并了');
    // 删除不会被对端的旧数据复活
    click($$('.pd-note').find(n => text(n).includes('另一台设备写的')).querySelector('[data-action="notes:delete"]'));
    await until(() => $('.pd-dialog'), '确认框'); click($('[data-dlg="ok"]'));
    await saved(id, f => f.notes.length === 2, '删除已保存');
    const stale = JSON.parse(JSON.stringify(f2)); stale.savedAt = Date.now() + 60000;
    mock.server.files.set(fileNameFor(id), JSON.stringify(stale));
    add('触发一次合并');
    await saved(id, f => f.notes.some(n => n.text === '触发一次合并'), '再次合并');
    ok(!savedFile(id).notes.some(n => n.id === 'other-device-1'), '已删除的条目不会被旧副本复活');
    // 纯函数：同 id 取较新的
    const a = emptyData('x'); a.notes.push({ id: 'n', text: '旧', updatedAt: 1 });
    const b = emptyData('x'); b.notes.push({ id: 'n', text: '新', updatedAt: 2 });
    ok(mergeData(a, b).notes[0].text === '新' && mergeData(b, a).notes[0].text === '新', '同 id 取较新的');
    ok(normalizeData(null, 'x').chat.topics.length === 0, '坏数据补成空结构');
});

T('补2', '软键盘：输入区贴在键盘上方（模拟 visualViewport）', async () => {
    await setup(); await newTopic();
    await sendText('占位');
    const rootEl = $('.pd-root');
    const full = rootEl.getBoundingClientRect().height;
    H().shell.syncViewport({ height: Math.round(full * 0.55), offsetTop: 0, scale: 1 });
    await sleep(60);
    const r = rootEl.getBoundingClientRect();
    const foot = $('.pd-foot').getBoundingClientRect();
    const ph = $('.pd-phone').getBoundingClientRect();
    ok(Math.abs(r.height - full * 0.55) < 2, `面板高度收缩到可视区域（${r.height} / ${full}）`);
    ok(ph.bottom <= r.bottom + 1 && foot.bottom <= ph.bottom + 1 && foot.bottom > ph.bottom - 6, `输入区贴在机身底部、机身在可视区域内（foot.bottom=${foot.bottom}, phone.bottom=${ph.bottom}, 可视区域底=${r.bottom}）`);
    const box = $('.pd-msgs');
    ok(box.scrollHeight - box.scrollTop - box.clientHeight < 3, '最新消息保持可见');
    H().shell.syncViewport({ height: window.innerHeight, offsetTop: 0, scale: 1 });
    await sleep(40);
    ok(rootEl.style.height === '', '键盘收起后恢复');
});

T('补3', '编辑重发 / 重新生成 / 从这里起删除', async () => {
    await setup(); await newTopic();
    await sendText('第一句'); await sendText('第二句');
    ok(doc().chat.topics[0].messages.length === 4, '先有四条');
    click($$('.pd-msg.user')[0].querySelector('[data-action="chat:edit"]'));
    await sleep(50);
    const ta = $('.pd-edit-input'); ta.value = '改过的第一句'; click($('[data-action="chat:edit-save"]'));
    await until(() => !$('.pd-wait') && $$('.pd-msg.bot').length === 1, '编辑重发完成');
    const t = doc().chat.topics[0];
    ok(t.messages.length === 2 && t.messages[0].content === '改过的第一句', '编辑后后面的都被删掉、重新生成一条');
    ok(mock.gen.calls.at(-1).includes('林夏: 改过的第一句') && !mock.gen.calls.at(-1).includes('第二句'), '重发的指令里没有被删掉的内容');
    const nBefore = mock.gen.calls.length;
    click($('.pd-msg.bot [data-action="chat:regen"]'));
    await until(() => mock.gen.calls.length === nBefore + 1 && !$('.pd-wait'), '重新生成');
    ok(doc().chat.topics[0].messages.length === 2, '重新生成是替换，不是追加');
    click($$('.pd-msg')[0].querySelector('[data-action="chat:delete-from"]'));
    await until(() => $('.pd-dialog'), '确认框'); click($('[data-dlg="ok"]'));
    await sleep(80);
    ok(doc().chat.topics[0].messages.length === 0, '从第一条起删除，清空');
});

T('补4', '草稿按话题保存，收起再开还在；回车行为', async () => {
    await setup(); await newTopic();
    const ta = $('.pd-composer-input'); ta.value = '写到一半的话'; ta.dispatchEvent(new Event('input', { bubbles: true }));
    H().shell.close(); await sleep(260); H().shell.open(); await sleep(100);
    ok($('.pd-composer-input').value === '写到一半的话', '收起再开草稿还在');
    click($('[data-action="back"]')); await sleep(40);
    click($('[data-action="chat:open-topic"]')); await sleep(60);
    ok($('.pd-composer-input').value === '写到一半的话', '切走再回来草稿还在');
    const before = mock.gen.calls.length;
    $('.pd-composer-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await until(() => mock.gen.calls.length === before + 1, '桌面上回车发送');
    await until(() => !$('.pd-wait'), '等回复');
    const ta2 = $('.pd-composer-input'); ta2.value = '加一行';
    const ev = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    ta2.dispatchEvent(ev);
    ok(!ev.defaultPrevented, 'Shift+回车不发送');
});

T('补5', '没有聊天时桌面提示「先打开一个聊天」，图标不可点；有聊天后小剧场直接打开', async () => {
    await setup();
    await mock.switchChat(null);
    await until(() => H().store.chatId === null, '无聊天');
    await openPhone();
    ok(text($('.pd-desk-hint')) === '先打开一个聊天', '提示');
    ok($$('.pd-app').every(a => a.getAttribute('aria-disabled') === 'true'), '图标不可点');
    click($('.pd-app[data-app="chat"]')); await sleep(40);
    ok($('.pd-desk'), '点了也不进 app');
    await mock.switchChat('chat-back-' + Date.now());
    await until(() => H().store.status.ready, '回到有聊天');
    // M1 起四个 app 都已开放：点小剧场直接进去，不再弹「即将开放」
    click($('.pd-app[data-app="theater"]'));
    await until(() => $('.pd-th-scroll'), '小剧场打开了');
    ok(text($('.pd-header-title')) === '小剧场', '进到小剧场');
    ok(!/即将开放/.test(text($('.pd-toast'))), '没有「即将开放」提示');
});

T('补6', '长话题提示一次；转义；markdown 子集', async () => {
    await setup(); await newTopic();
    const topic = doc().chat.topics[0];
    H().store.mutate(() => { for (let i = 0; i < 42; i++) topic.messages.push({ id: 'm' + i, role: i % 2 ? 'bot' : 'user', content: '第 ' + i + ' 条', ts: Date.now() + i }); topic.updatedAt = Date.now(); });
    H().shell.api.render(); await sleep(60);
    ok(text($('.pd-notice')).includes('已经很长了'), '超过 40 条出现提示');
    click($('[data-action="chat:dismiss-long"]')); await sleep(40);
    ok(!text($('.pd-notice')), '关掉后不再出现');
    const evil = '<img src=x onerror=window.__xss=1> **粗** *斜* `代码` \n\n# 标题\n\n- 一\n- 二\n\n1. 甲\n2. 乙\n\n> 引用\n\n---\n\n```js\nlet a = "<b>";\n```';
    H().store.mutate(() => { topic.messages.push({ id: 'evil', role: 'bot', content: evil, ts: Date.now() + 99 }); });
    H().shell.api.render(); await sleep(60);
    ok(!window.__xss, '没有执行注入的脚本');
    const b = $$('.pd-bubble').pop();
    ok(!b.querySelector('img') && text(b).includes('<img src=x'), 'HTML 被转义成文字');
    ok(b.querySelector('strong') && b.querySelector('em') && b.querySelector('code') && b.querySelector('h3') && b.querySelector('ul li') && b.querySelector('ol li') && b.querySelector('blockquote') && b.querySelector('hr') && b.querySelector('.pd-code'), '子集都渲染出来了');
    ok(text(b.querySelector('.pd-code pre')) === 'let a = "<b>";', '代码块内容按原文');
});


// ══════════════ M1：小剧场、下一步、外壳 ══════════════

const p2 = n => String(n).padStart(2, '0');
const ymd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
function typeInto(el, v) { ok(el, '要输入的框不存在'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
const theaterIdle = () => !H().generator.isBusy('theater') && !$('.pd-th-card.writing');
const nextIdle = () => !H().generator.isBusy('next') && !$('.pd-next-thinking');

/** 从桌面进小剧场 → 点一篇 → 开始写。wait=false 时只发出，不等写完。 */
async function theaterOrder(order, { wait = true } = {}) {
    await openApp('theater');
    click($('[data-action="theater:new"]'));
    await until(() => $('.pd-compose-input'), '进入点单页');
    typeInto($('.pd-compose-input'), order);
    click($('[data-action="theater:start"]'));
    await until(() => $('.pd-th-scroll'), '回到列表');
    if (wait) await until(theaterIdle, '这一篇写完（或失败）');
}
/** 进下一步；hint 不是 undefined 就先填方向，再点「给我几条」。 */
async function nextAsk(hint, { wait = true } = {}) {
    await openApp('next');
    if (hint !== undefined) typeInto($('.pd-next-input'), hint);
    click($('[data-action="next:ask"]'));
    if (wait) await until(nextIdle, '这一批想完（或失败）');
}
/** 已经在下一步页面上时再要一批，不重新进入（不重置当前看的批次）。 */
async function nextAskAgain() {
    click($('[data-action="next:ask"]'));
    await until(nextIdle, '这一批想完（或失败）');
}
async function withClipboard(fn) {
    const got = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { got.push(t); } }, configurable: true });
    try { await fn(got); } finally { delete navigator.clipboard; }
}
async function captureDownload(trigger) {
    const captured = [];
    const realCreate = URL.createObjectURL;
    URL.createObjectURL = b => { captured.push({ blob: b }); return realCreate.call(URL, b); };
    const realAClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) captured.at(-1).filename = this.download; };
    try { await trigger(); await until(() => captured.length && captured[0].filename, '触发了下载'); }
    finally { URL.createObjectURL = realCreate; HTMLAnchorElement.prototype.click = realAClick; }
    return { filename: captured[0].filename, content: await captured[0].blob.text() };
}
async function openReader(i = 0) {
    await openApp('theater');
    click($$('.pd-th-card:not(.writing)')[i]);
    await until(() => $('.pd-read-body'), '进入阅读页');
}
const reload = async id => {
    await H().store.flush(); await sleep(400);
    await clearIDB();
    await mock.switchChat('chat-else-' + Date.now());
    await mock.switchChat(id);
    await until(() => H().store.chatId === id && H().store.status.ready, '重新读入');
};

T('M1-1', '小剧场：点单 → 生成 → 列表出现；阅读页正文与模型返回一致；清掉本机副本从服务端重读仍在', async () => {
    const id = await setup();
    const order = '五年后，当年的同伴们在酒馆里看转播';
    const body = '雨停之后，酒馆里挤满了人。\n\n沈砚没有抬头，只是把杯子推了过去。\n\n**第二天**，谁也没提起这件事。';
    mock.gen.reply = () => body;
    await theaterOrder(order);
    await until(() => text($('.pd-toast')).includes('番外写好了'), '停在列表页时提示「番外写好了」');
    ok(doc().theater.length === 1, '多了一篇');
    const it = doc().theater[0];
    ok(it.order === order && it.text === body && it.floor === 12, `存的是点单原话、模型返回原文、楼层 12（实际 floor=${it.floor}）`);
    const card = $('.pd-th-card:not(.writing)');
    ok(text(card.querySelector('.pd-th-title')) === order && !card.querySelector('.pd-th-order'), '模型没起标题时，卡片第一行用点单原话顶上');
    ok(text(card.querySelector('.pd-th-preview')).startsWith('雨停之后'), '第二行是正文开头');
    ok(/^第 12 楼时 · \d+月\d+日/.test(text(card.querySelector('.pd-th-meta'))), `第三行是「第 N 楼时 · 日期」（${text(card.querySelector('.pd-th-meta'))}）`);
    click(card);
    await until(() => $('.pd-read-body'), '阅读页');
    ok($$('.pd-read-body p').map(text).join('|') === '雨停之后，酒馆里挤满了人。|沈砚没有抬头，只是把杯子推了过去。|第二天，谁也没提起这件事。', '阅读页正文与模型返回一致');
    ok($('.pd-read-body strong'), '粗体被渲染');
    ok(text($('.pd-read-order')).includes(order) && /第 12 楼时/.test(text($('.pd-read-meta'))), '顶部有点单原话和楼层日期');
    await reload(id);
    ok(H().store.data.theater.length === 1 && H().store.data.theater[0].text === body, '从服务端重读后仍在');
    const f = savedFile(id);
    ok(f.theater[0].text === body && f.theater[0].floor === 12, '服务端文件里有这一篇');
    await openApp('theater');
    ok(text($('.pd-th-title')) === order, '重读后列表里还有');
});

T('M1-2', '小剧场：指令里有点单原话，不含聊天话题和别的番外；点单里的 {{user}} 不被替换', async () => {
    await setup(); await newTopic();
    await sendText('聊天话题里独有的一句：钥匙到底谁拿着？');
    mock.gen.reply = () => '这是第一篇番外的正文，独有记号乙乙乙。';
    await theaterOrder('第一篇：雨夜后的清晨');
    mock.gen.reply = null;
    const order = '让{{user}}和{{char}}碰杯，顺便 $& 和 $1 都别被替换';
    await theaterOrder(order);
    const call = mock.gen.calls.at(-1);
    ok(call.startsWith('【番外点单】\n以下不是续写故事的请求。作者想看一篇独立的番外，它不进入正文，也不影响主线。'), '指令头部');
    ok(call.includes(`作者点的是：\n${order}\n\n- 以上面的故事内容`), '点单原话原样在里面（{{user}}、$& 都没被动）');
    ok(call === theaterInstruction({ order }), '与 buildInstruction 一致');
    const [head, tail] = THEATER_TEMPLATE.split('{{order}}');
    ok(call.startsWith(head) && call.endsWith(tail), '模板其余部分逐字使用');
    ok(!call.includes('聊天话题里独有') && !call.includes('钥匙到底谁拿着') && !call.includes('林夏:') && !call.includes('沈砚:'), '不含聊天话题');
    ok(!call.includes('乙乙乙') && !call.includes('第一篇：雨夜后的清晨'), '不含别的番外的点单和正文');
    ok(!call.includes('{{order}}'), '占位符已替换');
});

T('M1-3', '小剧场：失败、返回空 → 错误原话 + 重试，列表不多出一篇；「改一改点单」原话还在；重试成功才多一篇', async () => {
    await setup();
    const order = '五年后，当年的同伴们在酒馆里看转播';
    mock.gen.mode = 'fail';
    await theaterOrder(order);
    ok($('.pd-error') && text($('.pd-error-text')).includes('API 返回 429：请求过于频繁（模拟）'), '错误卡显示错误原话');
    ok($('[data-action="theater:retry"]') && $('[data-action="theater:edit-order"]'), '有「重试」「改一改点单」');
    ok(doc().theater.length === 0 && !$('.pd-th-card:not(.writing)'), '失败不产生番外条目');
    ok(theaterIdle(), '失败后锁释放');
    mock.gen.mode = 'empty';
    click($('[data-action="theater:retry"]'));
    await until(() => text($('.pd-error-text')).includes('模型没有返回任何内容'), '返回空也算失败');
    ok(doc().theater.length === 0, '返回空后依然没有番外');
    click($('[data-action="theater:edit-order"]'));
    await until(() => $('.pd-compose-input'), '回到点单页');
    ok($('.pd-compose-input').value === order, `点单原话还在（${$('.pd-compose-input').value}）`);
    mock.gen.mode = 'fail';
    click($('[data-action="theater:start"]'));
    await until(() => $('.pd-error'), '再失败一次');
    mock.gen.mode = 'ok';
    click($('[data-action="theater:retry"]'));
    await until(() => doc().theater.length === 1 && theaterIdle(), '重试成功');
    ok(doc().theater[0].order === order && !$('.pd-error'), '重试成功后才多一篇，错误卡消失');
});

T('M1-4', '小剧场：生成期间收起面板亮点；生成期间换聊天丢弃并提示，两个聊天的文件里都没有', async () => {
    await setup();
    mock.gen.mode = 'hold';
    await theaterOrder('收起面板时写的一篇', { wait: false });
    await until(() => mock.gen.held, '生成已挂起');
    ok($('.pd-th-card.writing') && text($('.pd-th-card.writing')).includes('正在写…') && text($('.pd-th-card.writing')).includes('收起面板时写的一篇'), '列表最上面有「正在写…」卡，带点单原话');
    H().shell.close(); await sleep(260);
    ok(document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '还没写完时没有圆点');
    mock.release('收起期间写好的番外正文。');
    await until(() => !document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '悬浮按钮亮起小圆点');
    click(document.getElementById('pd-toggle-btn'));
    await sleep(120);
    ok(document.querySelector('#pd-toggle-btn .pd-fab-dot').hidden, '打开后圆点消失');
    ok(doc().theater.length === 1 && $$('.pd-th-card:not(.writing)').some(c => text(c).includes('收起面板时写的一篇')), '新的一篇在列表里');
    // 换聊天
    const A = await setup();
    mock.gen.mode = 'hold';
    await theaterOrder('这一篇会因为换聊天被丢掉', { wait: false });
    await until(() => mock.gen.held, '生成已挂起');
    const B = 'chat-B-' + Date.now();
    await mock.switchChat(B);
    await until(() => H().store.chatId === B && H().store.status.ready, 'B 就绪');
    mock.release('属于旧聊天的番外，不该被保存。');
    await until(() => text($('.pd-toast')).includes('聊天已切换，这次的回复没有保存'), '出现丢弃提示');
    ok(H().store.data.theater.length === 0, 'B 里没有');
    await H().store.flush(); await sleep(300);
    const fa = savedFile(A), fb = savedFile(B);
    ok(!fa || (fa.theater.length === 0 && !JSON.stringify(fa).includes('不该被保存')), 'A 的文件里没有');
    ok(!fb || (fb.theater.length === 0 && !JSON.stringify(fb).includes('不该被保存')), 'B 的文件里没有');
    ok(!H().generator.isBusy('theater'), '锁已释放');
});

T('M1-5', '小剧场：重写——篇数、id、位置不变，正文和点单是新的；失败时旧稿原样还在', async () => {
    await setup();
    mock.gen.reply = p => (p.includes('甲') ? '甲的旧正文。' : '乙的旧正文。');
    await theaterOrder('甲：雨夜的酒馆');
    await theaterOrder('乙：清晨的码头');
    ok(doc().theater.map(x => x.order[0]).join('') === '乙甲', '列表新的在前');
    const ids = doc().theater.map(x => x.id);
    const old = { ...doc().theater[1] };
    await openReader(1);
    click($('[data-action="theater:menu"]')); click($('[data-action="theater:rewrite"]'));
    await until(() => $('.pd-compose-input'), '进入重写页');
    ok($('.pd-compose-input').value === '甲：雨夜的酒馆', '预填原来的点单');
    ok(text($('.pd-compose-hint')).includes('写好后会替换原来那一篇'), '有一行说明「写好后会替换原来那一篇」');
    typeInto($('.pd-compose-input'), '甲改：换成雪夜的酒馆');
    mock.chat.floors = 20;
    mock.gen.reply = () => '甲的新正文。';
    await sleep(5);
    click($('[data-action="theater:start"]'));
    await until(() => $('.pd-th-scroll'), '回到列表');
    await until(theaterIdle, '重写完成');
    ok(doc().theater.length === 2 && doc().theater.map(x => x.id).join() === ids.join(), '篇数、id、位置都不变');
    const now = doc().theater[1];
    ok(now.order === '甲改：换成雪夜的酒馆' && now.text === '甲的新正文。' && now.floor === 19 && now.updatedAt > old.updatedAt && now.createdAt === old.createdAt, '点单、正文、楼层、updatedAt 是新的，createdAt 不变');
    ok(text($$('.pd-th-card:not(.writing)')[1].querySelector('.pd-th-title')) === '甲改：换成雪夜的酒馆', '列表里第二张卡是新点单');
    // 失败：旧稿原样
    await openReader(1);
    click($('[data-action="theater:menu"]')); click($('[data-action="theater:rewrite"]'));
    await until(() => $('.pd-compose-input'), '再次进入重写页');
    typeInto($('.pd-compose-input'), '甲再改：这一版会失败');
    mock.gen.mode = 'fail';
    click($('[data-action="theater:start"]'));
    await until(() => $('.pd-error'), '出现错误卡');
    ok(doc().theater[1].text === '甲的新正文。' && doc().theater[1].order === '甲改：换成雪夜的酒馆', '重写失败，旧稿原样留着');
    click($('[data-action="theater:edit-order"]'));
    await until(() => $('.pd-compose-input'), '回到重写页');
    ok($('.pd-compose-input').value === '甲再改：这一版会失败' && text($('.pd-compose-hint')).includes('替换'), '「改一改点单」回到重写页，原话还在');
    mock.gen.mode = 'ok';
    mock.gen.reply = () => '甲的第三版正文。';
    click($('[data-action="theater:start"]'));
    await until(() => doc().theater[1].text === '甲的第三版正文。' && theaterIdle(), '这次成功');
    ok(doc().theater[1].order === '甲再改：这一版会失败', '点单也换成了新的');
    ok(doc().theater.length === 2 && doc().theater[1].id === ids[1], '成功后依然是替换');
});

T('M1-18', '小剧场：模型起标题——列表、阅读页、导出、复制都用标题；点单很长也不挤；拆不出标题时正文一个字不丢', async () => {
    await setup();
    const order = '想看很多年以后，林夏已经搬去了别的城市，某个下雨的晚上忽然收到沈砚寄来的一把旧钥匙，她一个人坐在窗边想起酒馆里的那些夜晚，最好带一点没说出口的话';
    const body = '钥匙是用牛皮纸包着的。\n\n“你来晚了。”她对着空屋子说。';
    mock.gen.reply = () => `旧钥匙\n\n${body}`;
    await theaterOrder(order);
    await until(() => doc().theater.length === 1, '写好了');
    const it = doc().theater[0];
    ok(it.title === '旧钥匙' && it.text === body && it.order === order, `标题和正文分开存（title=${it.title}）`);
    const card = $('.pd-th-card:not(.writing)');
    ok(text(card.querySelector('.pd-th-title')) === '旧钥匙', '卡片第一行是标题');
    ok(text(card.querySelector('.pd-th-order')).includes(order), '点单原话在第二行');
    ok(card.querySelector('.pd-th-order').scrollWidth <= card.clientWidth, '很长的点单没有撑破卡片');
    await openReader(0);
    ok(text($('.pd-read-title')) === '旧钥匙' && text($('.pd-read-order')).includes(order), '阅读页有标题和点单原话');
    ok(!text($('.pd-read-body')).includes('旧钥匙'), '正文里不重复标题');
    await withClipboard(async got => {
        click($('[data-action="theater:menu"]')); click($('[data-action="theater:copy"]'));
        await until(() => got.length, '复制到了');
        ok(got[0] === `旧钥匙\n\n${body}`, '复制全文带标题');
    });
    const { filename, content } = await captureDownload(async () => { click($('[data-action="theater:menu"]')); click($('[data-action="theater:export"]')); });
    const date = ymd(it.updatedAt);
    ok(filename === `番外_沈砚_旧钥匙_${date}.txt`, `文件名用标题（${filename}）`);
    ok(content === `旧钥匙\n点单：${order}\n第 12 楼时 · ${date}\n\n${body}`, `导出第一行是标题\n${content}`);
    // 拆标题的规矩
    const eq = (raw, title, txt) => { const r = splitTitle(raw); ok(r.title === title && r.text === txt, `splitTitle(${JSON.stringify(raw)}) → ${JSON.stringify(r)}`); };
    eq('# 《雪夜》\n\n正文。', '雪夜', '正文。');
    eq('**标题：雪夜**\n正文。', '标题：雪夜', '正文。');
    eq('标题：雪夜\n正文。', '雪夜', '正文。');
    eq('“你来晚了。”\n\n他没有抬头。', '', '“你来晚了。”\n\n他没有抬头。');
    eq('雨停之后，酒馆里挤满了人。\n\n第二段。', '', '雨停之后，酒馆里挤满了人。\n\n第二段。');
    eq('只有一行正文', '', '只有一行正文');
    eq('这一行实在太长了已经超过三十个字所以它不可能是标题而是正文的第一段没有标点\n第二段', '', '这一行实在太长了已经超过三十个字所以它不可能是标题而是正文的第一段没有标点\n第二段');
});

T('M1-19', '渲染：表格（模型爱用表格列伏笔）；表格里的 HTML 仍被转义；不是表格的竖线照常当文字', async () => {
    const { renderMarkdown } = await import('../core/markdown.js');
    const box = document.createElement('div');
    box.innerHTML = renderMarkdown('先看这张表：\n\n| 序号 | 伏笔 | 状态 |\n|---|:--:|---|\n| **1** | 旧钥匙 | 还在口袋里 |\n| 2 | <img src=x onerror=alert(1)> | 没收 |\n\n表后面的一段。\n\n这一行有 | 竖线 | 但不是表格。');
    const t = box.querySelector('table.pd-md-table');
    ok(t, '渲染出了表格');
    ok([...t.querySelectorAll('th')].map(x => x.textContent).join(',') === '序号,伏笔,状态', '表头三列');
    ok(t.querySelectorAll('tbody tr').length === 2 && t.querySelector('tbody strong')?.textContent === '1', '两行，单元格里的粗体生效');
    ok(!box.querySelector('img') && t.textContent.includes('<img'), '单元格里的 HTML 被转义');
    const ps = [...box.querySelectorAll('p')].map(x => x.textContent);
    ok(ps[0] === '先看这张表：' && ps[1] === '表后面的一段。' && ps[2].includes('| 竖线 |'), `表格前后的段落没被吞，普通竖线照常显示（${JSON.stringify(ps)}）`);
});

T('M1-6', '小剧场：导出 TXT 的内容和文件名符合规格；复制全文拿到的是正文原文', async () => {
    await setup();
    const order = '五年后：同伴们/在酒馆里看转播，顺便聊聊当年的事';
    const body = '第一段 **加粗** 的正文。\n\n第二段。';
    mock.gen.reply = () => body;
    await theaterOrder(order);
    await openReader(0);
    await withClipboard(async got => {
        click($('[data-action="theater:menu"]')); click($('[data-action="theater:copy"]'));
        await until(() => got.length, '复制到了');
        ok(got[0] === body, `复制的是正文原文（含 ** 标记），不是渲染后的（${JSON.stringify(got[0])}）`);
    });
    const it = doc().theater[0];
    const { filename, content } = await captureDownload(async () => { click($('[data-action="theater:menu"]')); click($('[data-action="theater:export"]')); });
    const date = ymd(it.updatedAt);
    ok(content === `点单：${order}\n第 12 楼时 · ${date}\n\n${body}`, `内容符合规格\n${content}`);
    const head = Array.from(order).slice(0, 16).join('').replace(/[\\/:*?"<>|]/g, '_');
    ok(filename === `番外_沈砚_${head}_${date}.txt`, `文件名符合规格（${filename}）`);
    ok(!/[\\/:*?"<>|]/.test(filename), '文件名里没有非法字符');
    ok(content === theaterExport(it), '与 buildExport 一致');
    // 取不到楼层时：只有日期
    H().store.mutate(() => { it.floor = null; });
    const second = await captureDownload(async () => { click($('[data-action="theater:menu"]')); click($('[data-action="theater:export"]')); });
    ok(second.content.split('\n')[1] === date, '楼层取不到时第二行只有日期');
});

T('M1-7', '小剧场：删除要确认；删除后另一台设备的旧副本合并进来不会复活', async () => {
    const id = await setup();
    mock.gen.reply = () => '会被删掉的一篇。';
    await theaterOrder('这一篇要被删掉');
    await H().store.flush();
    const f = await saved(id, f => f.theater.length === 1, '服务端有这一篇');
    await openReader(0);
    click($('[data-action="theater:menu"]')); click($('[data-action="theater:delete"]'));
    await until(() => $('.pd-dialog'), '删除要确认');
    click($('[data-dlg="cancel"]')); await sleep(60);
    ok(doc().theater.length === 1 && $('.pd-read-body'), '取消后还在');
    click($('[data-action="theater:menu"]')); click($('[data-action="theater:delete"]'));
    await until(() => $('.pd-dialog'), '再次确认');
    click($('[data-dlg="ok"]')); await sleep(100);
    ok(doc().theater.length === 0, '确认后删掉');
    ok($('.pd-th-scroll') && !$('.pd-read-body'), '删除后回到列表');
    await saved(id, x => x.theater.length === 0, '删除已保存');
    const stale = JSON.parse(JSON.stringify(f)); stale.savedAt = Date.now() + 60000;
    mock.server.files.set(fileNameFor(id), JSON.stringify(stale));
    H().store.mutate(d => { d.notes.push({ id: 'trigger-1', text: '触发一次合并', done: false, createdAt: Date.now(), updatedAt: Date.now(), source: 'manual' }); });
    await saved(id, x => x.notes.some(n => n.id === 'trigger-1'), '合并后保存');
    ok(doc().theater.length === 0 && savedFile(id).theater.length === 0, '旧副本里的这一篇没有复活');
    ok(mergeData(f, H().store.data).theater.length === 0, '纯函数同样不复活');
});

T('M1-8', '小剧场：点单草稿写一半收起再开还在；发出后清空', async () => {
    const id = await setup();
    await openApp('theater'); click($('[data-action="theater:new"]'));
    await until(() => $('.pd-compose-input'), '点单页');
    typeInto($('.pd-compose-input'), '写到一半的点单');
    H().shell.close(); await sleep(260); H().shell.open(); await sleep(100);
    ok($('.pd-compose-input') && $('.pd-compose-input').value === '写到一半的点单', '收起再开草稿还在');
    await saved(id, f => f.drafts?.theater === '写到一半的点单', '收起时草稿随落盘一起存到服务端');
    await openApp('chat'); await openApp('theater');
    click($('[data-action="theater:new"]')); await until(() => $('.pd-compose-input'), '点单页');
    ok($('.pd-compose-input').value === '写到一半的点单', '切到别的 app 再回来草稿还在');
    ok(doc().drafts.theater === '写到一半的点单', '数据里有草稿');
    click($('[data-action="theater:start"]'));
    await until(() => $('.pd-th-scroll'), '回到列表');
    await until(theaterIdle, '写完');
    ok(doc().drafts.theater === '', '发出后草稿清空');
    click($('[data-action="theater:new"]')); await until(() => $('.pd-compose-input'), '点单页');
    ok($('.pd-compose-input').value === '', '再开点单页是空的');
    ok($('.pd-compose-input').getAttribute('placeholder') === '五年后，当年的同伴们在酒馆里看转播', '占位字是虚构的例子');
});

T('M1-9', '聊天正在生成（挂起）时，小剧场和下一步照常生成，各落各的地方', async () => {
    await setup(); await newTopic();
    mock.gen.reply = p => (p.startsWith('【番外点单】') ? '番外那边的正文' : p.startsWith('【下一步】') ? '### 下一步的一条\n**时间跨度**：当天夜里\n\n```\n去敲门\n```' : '聊天那边的回复');
    mock.gen.mode = 'hold';
    await sendText('聊天先开一个挂起的生成', { wait: false });
    await until(() => mock.gen.held, '聊天的生成挂起了');
    ok(H().generator.isBusy('chat'), '聊天的锁在');
    mock.gen.mode = 'ok';
    await theaterOrder('趁聊天还在等的时候写一篇');
    ok(doc().theater.length === 1 && doc().theater[0].text === '番外那边的正文', '小剧场照常写完');
    ok(H().generator.isBusy('chat'), '聊天那把锁没受影响');
    await nextAsk('');
    ok(doc().next.rounds.length === 1 && doc().next.rounds[0].text.includes('去敲门'), '下一步也照常出结果');
    mock.release('聊天那边的回复');
    await until(() => !H().generator.isBusy('chat') && doc().chat.topics[0].messages.length === 2, '聊天那边也落下了');
    const msgs = doc().chat.topics[0].messages;
    ok(msgs[1].role === 'bot' && msgs[1].content === '聊天那边的回复', '聊天回复落在聊天里');
    ok(!JSON.stringify(doc().chat).includes('番外那边的正文') && !JSON.stringify(doc().chat).includes('去敲门'), '番外和建议没有串进聊天');
    ok(!JSON.stringify(doc().theater).includes('聊天那边') && !JSON.stringify(doc().next).includes('聊天那边'), '聊天回复没有串进番外和建议');
});

T('M1-10', '下一步：不填方向时指令里没有那一段也没有空段；填了方向那一段和原话都在', async () => {
    await setup(); await newTopic();
    await sendText('聊天里独有的一句：灯塔的钥匙');
    H().store.mutate(d => { d.notes.push({ id: 'n-x', text: '便签里独有的一条设定', done: false, createdAt: Date.now(), updatedAt: Date.now(), source: 'manual' }); });
    await nextAsk('');
    let call = mock.gen.calls.at(-1);
    ok(call.startsWith('【下一步】\n以下不是续写故事的请求。作者暂时离开了故事，想请你帮忙看看接下来可以怎么走。\n\n请给出四条不同的走法'), '没填方向：「帮忙看看…」后面直接是「请给出四条」');
    ok(!call.includes('作者这次想要的方向') && !call.includes('\n\n\n') && !call.includes('{{'), '没有方向那一段、没有空段、没有残留占位符');
    ok(call === nextInstruction({ hint: '' }), '与 buildInstruction 一致');
    ok(!call.includes('聊天里独有') && !call.includes('便签里独有') && !call.includes('模拟回复'), '不含聊天记录、便签、上一批的结果');
    const hint = '想往悬疑走一点，{{user}} 别被替换 $&';
    await nextAsk(hint);
    call = mock.gen.calls.at(-1);
    ok(call.includes(`作者这次想要的方向：\n${hint}\n\n请给出四条不同的走法`), '填了方向：那一段和原话都在，{{user}}、$& 原样');
    ok(call === nextInstruction({ hint }), '与 buildInstruction 一致');
    const [head, tail] = NEXT_TEMPLATE.split('{{hint}}');
    ok(call.startsWith(head) && call.endsWith(tail), '模板其余部分逐字使用');
    ok(!call.includes('模拟回复'), '不带上一批的结果');
    ok(doc().next.rounds[0].hint === hint && doc().next.rounds[1].hint === '', '每批记着自己的方向');
});

T('M1-11', '下一步：带四个代码块的回复——复制第二块拿到第二块原文；钉到便签后来源是「下一步」', async () => {
    await setup();
    const blocks = ['先在门口停一下，什么都别说。', '“钥匙还在你那儿吗？”他问。', '第二天清晨，雨停了。\n她把伞靠在门边。', '一个月后，酒馆重新开张。'];
    const spans = ['接着当前场景', '当天夜里', '三天后', '一个月后'];
    const F = '```';
    mock.gen.reply = () => blocks.map((b, i) => `### 第${i + 1}条走法\n**时间跨度**：${spans[i]}\n说明一句。\n\n${F}\n${b}\n${F}`).join('\n\n');
    await nextAsk('');
    ok($$('.pd-next-body .pd-code').length === 4, '渲染出四个代码块');
    await withClipboard(async got => {
        click($('[data-action="next:copy-code"][data-block="1"]'));
        await until(() => got.length === 1, '复制了第二块');
        ok(got[0] === blocks[1], `拿到的正好是第二块原文（${JSON.stringify(got[0])}）`);
        click($('[data-action="next:copy-code"][data-block="2"]'));
        await until(() => got.length === 2, '复制了第三块');
        ok(got[1] === blocks[2], '第三块（含换行）也是原文');
    });
    click($$('[data-action="next:pin-code"]')[1]);
    await until(() => text($('.pd-toast')).includes('已钉到便签'), '提示已钉');
    ok(doc().notes.length === 1 && doc().notes[0].text === blocks[1] && doc().notes[0].source === 'next', '便签里是第二块，来源 next');
    await openApp('notes');
    ok(text($('.pd-note-text')) === blocks[1] && text($('.pd-note-meta')).startsWith('下一步'), `便签 app 里出现，来源「下一步」（${text($('.pd-note-meta'))}）`);
});

T('M1-12', '下一步：换一批不丢上一批；上一批/下一批可翻；最多五批，挤掉的不会被旧副本带回', async () => {
    const id = await setup();
    let n = 0;
    const F = '```';
    mock.gen.reply = () => { n++; return `### 第${n}批的走法\n**时间跨度**：当天夜里\n\n${F}\n第${n}批的引导\n${F}`; };
    await nextAsk('');
    const r1 = { ...doc().next.rounds[0] };
    ok(text($('.pd-next-pos')) === '1 / 1' && text($('.pd-next-go')) === '换一批', '一批时位置 1 / 1，按钮变成「换一批」');
    ok($('[data-action="next:prev"]').disabled && $('[data-action="next:next"]').disabled, '只有一批时两个箭头都不能点');
    await nextAskAgain();
    ok(doc().next.rounds.length === 2 && text($('.pd-next-pos')) === '2 / 2' && text($('.pd-next-body')).includes('第2批的走法'), '出第二批后默认显示第二批');
    click($('[data-action="next:prev"]')); await sleep(40);
    ok(text($('.pd-next-pos')) === '1 / 2' && text($('.pd-next-body')).includes('第1批的走法'), '点「上一批」看到第一批');
    ok($('[data-action="next:prev"]').disabled && !$('[data-action="next:next"]').disabled, '到头了「上一批」不可点');
    click($('[data-action="next:next"]')); await sleep(40);
    ok(text($('.pd-next-pos')) === '2 / 2', '点「下一批」回到第二批');
    click($('[data-action="next:prev"]')); await sleep(40);
    await nextAskAgain();
    ok(text($('.pd-next-pos')) === '3 / 3' && text($('.pd-next-body')).includes('第3批的走法'), '在看旧批次时要新的一批：自动显示最新的');
    for (let i = 0; i < 3; i++) await nextAskAgain();
    ok(n === 6 && doc().next.rounds.length === MAX_NEXT_ROUNDS, `要到第六批时只剩 ${MAX_NEXT_ROUNDS} 批（实际 ${doc().next.rounds.length}）`);
    ok(!doc().next.rounds.some(r => r.id === r1.id), '最旧的一批没了');
    ok(doc().next.rounds.map(r => r.text.match(/第(\d)批的走法/)[1]).join('') === '65432', '新的在前');
    ok(text($('.pd-next-pos')) === '5 / 5' && text($('.pd-next-body')).includes('第6批'), '位置 5 / 5，显示最新');
    ok(H().store.data.tomb[r1.id] >= r1.updatedAt, '挤掉的那一批记了墓碑');
    await H().store.flush();
    await saved(id, f => f.next.rounds.length === 5, '服务端也只有五批');
    const stale = JSON.parse(JSON.stringify(savedFile(id)));
    stale.next.rounds.push(r1); stale.savedAt = Date.now() + 60000;
    mock.server.files.set(fileNameFor(id), JSON.stringify(stale));
    H().store.mutate(d => { d.notes.push({ id: 'trigger-2', text: '触发一次合并', done: false, createdAt: Date.now(), updatedAt: Date.now(), source: 'manual' }); });
    await saved(id, f => f.notes.some(x => x.id === 'trigger-2'), '合并后保存');
    ok(doc().next.rounds.length === 5 && !doc().next.rounds.some(r => r.id === r1.id), '带着旧批次的旧副本合并进来，它没有回来');
    ok(savedFile(id).next.rounds.length === 5 && !savedFile(id).next.rounds.some(r => r.id === r1.id), '服务端文件里也没有');
    // 纯函数：并集超过五批时只留最新五批，多出来的记墓碑
    const a = emptyData('x');
    for (let i = 1; i <= 7; i++) a.next.rounds.push({ id: `r${i}`, text: `${i}`, createdAt: i, updatedAt: i });
    const merged = mergeData(emptyData('x'), a);
    ok(merged.next.rounds.map(r => r.id).join() === 'r7,r6,r5,r4,r3' && merged.tomb.r1 && merged.tomb.r2, '纯函数：留最新五批，挤掉的记墓碑');
    ok(normalizeData({ next: {} }, 'x').next.rounds.length === 0 && normalizeData({ next: {}, theater: [{ text: '没有 id' }] }, 'x').theater.length === 0, '旧文件里的 next:{} 补成 rounds:[]，没有 id 的番外被过滤');
});

T('M1-13', '下一步：失败、返回空、换聊天都不产生新的一批，原来的批次都在，错误原话和重试都有', async () => {
    const A = await setup();
    await nextAsk('先要一批好的');
    const before = doc().next.rounds.map(r => r.id);
    ok(before.length === 1, '先有一批');
    mock.gen.mode = 'fail';
    await nextAskAgain();
    ok($('.pd-error') && text($('.pd-error-text')).includes('API 返回 429：请求过于频繁（模拟）') && $('[data-action="next:retry"]'), '失败：错误原话 + 重试');
    ok(doc().next.rounds.map(r => r.id).join() === before.join(), '没有新的一批，原来的在');
    ok($('.pd-next-body') && text($('.pd-next-body')).length > 0, '原来那一批仍然看得到');
    ok(!$('.pd-next-go').disabled, '失败后按钮可用');
    mock.gen.mode = 'empty';
    click($('[data-action="next:retry"]'));
    await until(() => text($('.pd-error-text')).includes('模型没有返回任何内容'), '返回空也算失败');
    ok(doc().next.rounds.length === 1, '返回空：没有新的一批');
    mock.gen.mode = 'ok';
    click($('[data-action="next:retry"]'));
    await until(() => doc().next.rounds.length === 2 && nextIdle(), '重试成功');
    ok(!$('.pd-error'), '成功后错误卡消失');
    // 换聊天
    mock.gen.mode = 'hold';
    click($('[data-action="next:ask"]'));
    await until(() => mock.gen.held, '生成挂起');
    ok($('.pd-next-thinking') && $('.pd-next-go').disabled && $('.pd-next-body'), '生成中：按钮禁用、有「正在想…」，原来那一批还在');
    const B = 'chat-B-' + Date.now();
    await mock.switchChat(B);
    await until(() => H().store.chatId === B && H().store.status.ready, 'B 就绪');
    mock.release('### 属于旧聊天\n不该被保存。');
    await until(() => text($('.pd-toast')).includes('聊天已切换，这次的回复没有保存'), '出现丢弃提示');
    ok(H().store.data.next.rounds.length === 0, 'B 里没有批次');
    await H().store.flush(); await sleep(300);
    ok(savedFile(A).next.rounds.length === 2 && !JSON.stringify(savedFile(A)).includes('不该被保存'), 'A 的文件里还是原来的两批');
    ok(!savedFile(B) || (savedFile(B).next.rounds.length === 0), 'B 的文件里没有');
    mock.gen.mode = 'ok';
});

T('M1-14', '下一步：方向输入框的字发出后还在；收起再开、切走再回来也在', async () => {
    const id = await setup();
    await openApp('next');
    typeInto($('.pd-next-input'), '想往悬疑走一点');
    click($('[data-action="next:ask"]'));
    await until(nextIdle, '出结果');
    ok($('.pd-next-input').value === '想往悬疑走一点' && doc().drafts.next === '想往悬疑走一点', '发出后方向还在');
    ok(doc().next.rounds[0].hint === '想往悬疑走一点', '这一批记着方向');
    ok(text($('.pd-next-dir')) === '方向：想往悬疑走一点' && /第 12 楼时/.test(text($('.pd-next-when'))), '结果上方一行小字：方向、楼层、时间');
    H().shell.close(); await sleep(260); H().shell.open(); await sleep(100);
    ok($('.pd-next-input').value === '想往悬疑走一点', '收起再开还在');
    await saved(id, f => f.drafts?.next === '想往悬疑走一点', '随落盘存到服务端');
    await openApp('notes'); await openApp('next');
    ok($('.pd-next-input').value === '想往悬疑走一点', '切走再回来还在');
    typeInto($('.pd-next-input'), '');
    await nextAskAgain();
    ok(doc().next.rounds[0].hint === '' && text($('.pd-next-dir')) === '方向：没有限定方向', '清空后再要，写「没有限定方向」');
    ok($('.pd-next-input').getAttribute('placeholder') === '想往哪个方向走？可以不填', '占位字');
});

T('M1-15', '下一步：多设备各要一批，合并后两批都在，新的在前', async () => {
    const id = await setup();
    mock.gen.reply = () => '### 本机这一批\n**时间跨度**：当天夜里';
    await nextAsk('');
    await H().store.flush();
    const f1 = await saved(id, f => f.next.rounds.length === 1, '先存一份');
    const mine = f1.next.rounds[0];
    const other = JSON.parse(JSON.stringify(f1));
    other.savedAt = f1.savedAt + 5000;
    other.next.rounds.unshift({ id: 'other-round-1', hint: '另一台设备', text: '### 另一台设备那一批', floor: 3, createdAt: mine.createdAt + 1, updatedAt: mine.createdAt + 1 });
    mock.server.files.set(fileNameFor(id), JSON.stringify(other));
    mock.gen.reply = () => '### 本机的第二批\n**时间跨度**：三天后';
    await nextAskAgain();
    const f2 = await saved(id, f => f.next.rounds.length === 3, '合并后保存');
    const order = f2.next.rounds.map(r => r.text.slice(4, 8)).join('|');
    ok(f2.next.rounds.length === 3 && H().store.data.next.rounds.length === 3, '三批都在，界面数据也合并了');
    ok(f2.next.rounds[0].text.includes('本机的第二批') && f2.next.rounds[1].id === 'other-round-1' && f2.next.rounds[2].id === mine.id, `新的在前：本机第二批、另一台、本机第一批（${order}）`);
    ok(text($('.pd-next-pos')) === '3 / 3' && text($('.pd-next-body')).includes('本机的第二批'), '界面显示最新的');
    const a = emptyData('x'); a.next.rounds.push({ id: 'p', text: 'p', createdAt: 5, updatedAt: 5 });
    const b = emptyData('x'); b.next.rounds.push({ id: 'q', text: 'q', createdAt: 9, updatedAt: 9 });
    ok(mergeData(b, a).next.rounds.map(r => r.id).join() === 'q,p' && mergeData(a, b).next.rounds.map(r => r.id).join() === 'q,p', '纯函数：两边各一批，合并后两批都在，新的在前');
    const c = emptyData('x'); c.theater.push({ id: 't1', createdAt: 1, updatedAt: 1 }, { id: 't2', createdAt: 3, updatedAt: 3 });
    const d = emptyData('x'); d.theater.push({ id: 't3', createdAt: 2, updatedAt: 2 });
    ok(mergeData(d, c).theater.map(x => x.id).join() === 't2,t3,t1', '纯函数：番外按 createdAt 新的在前');
    c.drafts = { theater: '本地草稿', next: '' }; d.drafts = { theater: '远端草稿', next: '远端方向' };
    ok(mergeData(d, c).drafts.theater === '本地草稿', '草稿取本地那份');
});

T('M1-16', '外壳：桌面五个图标（v2.2.0 加了航线）都能点进去；返回路径是 各 app → 桌面 → 收起', async () => {
    await setup(); await openPhone(); await goDesktop();
    ok($$('.pd-app').map(a => a.dataset.app).join() === 'chat,theater,next,route,notes', '顺序：聊天、小剧场、下一步、航线、便签');
    ok($$('.pd-app-label').map(text).join() === '聊天,小剧场,下一步,航线,便签', '标签');
    ok($$('.pd-app.soon').length === 0 && $$('.pd-app').every(a => a.getAttribute('aria-disabled') !== 'true'), '没有「即将开放」，五个都可点');
    const marks = { chat: '.pd-topics', theater: '.pd-th-scroll', next: '.pd-next-ask', route: '.pd-route-scroll', notes: '.pd-note-add' };
    const titles = { chat: '聊天', theater: '小剧场', next: '下一步', route: '航线', notes: '便签' };
    for (const id of ['chat', 'theater', 'next', 'route', 'notes']) {
        await openApp(id);
        ok($(marks[id]) && text($('.pd-header-title')) === titles[id], `${titles[id]}打开了`);
        click($('[data-action="back"]')); await sleep(60);
        ok($('.pd-desk') && !$(marks[id]), `${titles[id]}：返回到桌面`);
    }
    // 小剧场深一层：阅读页、点单页
    H().store.mutate(d => { const t = Date.now(); d.theater.unshift({ id: 'seed-1', order: '预置的一篇', text: '预置的正文。', floor: 5, createdAt: t, updatedAt: t }); });
    await openReader(0);
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-th-scroll') && !$('.pd-read-body'), '阅读页返回到列表');
    click($('[data-action="theater:new"]')); await until(() => $('.pd-compose-input'), '点单页');
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-th-scroll') && !$('.pd-compose-input'), '点单页返回到列表');
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-desk'), '列表返回到桌面');
    click($('.pd-dock-btn')); await sleep(300);
    ok(host().style.display === 'none' && !H().shell.isOpen(), '桌面上再收起');
    // 下一步：返回桌面再收起
    H().shell.open(); await sleep(100);
    await openApp('next');
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-desk'), '下一步返回到桌面');
    H().shell.api.nav.back(); await sleep(300);
    ok(!H().shell.isOpen(), '桌面上再按返回就是收起');
});

T('M1-17', '版式：阅读页字号行高留白、纯色底；五个场景无溢出、无 emoji、无渐变、无文字投影（截图由 shots.mjs 拍）', async () => {
    await window.__scenes.seed('m1');
    const phone = () => $('.pd-phone').getBoundingClientRect();
    const emoji = /\p{Extended_Pictographic}/u;
    for (const scene of ['desktop', 'theater-list', 'theater-compose', 'theater-read', 'next']) {
        await window.__scenes.show(scene);
        const pr = phone();
        const all = $$('.pd-phone *');
        const offenders = all.filter(el => {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return false;
            if (el.closest('.pd-menu:not(.open)') || el.closest('.pd-grid-bg')) return false;
            return r.right > pr.right + 1 || r.left < pr.left - 1;
        });
        ok(!offenders.length, `${scene}：没有元素伸出机身（${offenders.slice(0, 3).map(e => e.className || e.tagName).join(', ')}）`);
        const overflow = all.filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.children.length === 0 && el.clientWidth > 0 && !el.closest('.pd-grid-bg'));
        ok(!overflow.length, `${scene}：文字没有横向溢出（${overflow.slice(0, 3).map(e => e.className || e.tagName).join(', ')}）`);
        ok(!emoji.test(sh().textContent), `${scene}：没有 emoji`);
        ok(all.every(el => { const cs = getComputedStyle(el); return !cs.backgroundImage.includes('gradient') && cs.textShadow === 'none'; }), `${scene}：没有渐变、没有文字投影`);
    }
    await window.__scenes.show('theater-read');
    const body = $('.pd-read-body'), cs = getComputedStyle(body), rd = getComputedStyle($('.pd-read'));
    ok(parseFloat(cs.fontSize) >= 16, `正文字号 ≥ 16px（${cs.fontSize}）`);
    ok(parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) >= 1.8, `行高 ≥ 1.8（${cs.lineHeight}）`);
    ok(parseFloat(rd.paddingLeft) <= 16 && parseFloat(rd.paddingRight) <= 16, `左右留白不超过 16px（${rd.paddingLeft} / ${rd.paddingRight}）`);
    ok(rd.backgroundImage === 'none' && rd.backgroundColor !== 'rgba(0, 0, 0, 0)', `阅读区是纯色底（${rd.backgroundColor}）`);
    const m = window.__scenes.measure();
    ok(m.readBody > 0 && m.ratio.readBody > 0.3, `量到了阅读页正文宽度（${m.readBody}px，占 ${(m.ratio.readBody * 100).toFixed(1)}%）`);
    await window.__scenes.show('next');
    ok($$('.pd-next-body .pd-code').length === 4 && $('.pd-next-pos'), '下一步场景里有四个代码块和位置');
});

// ── 航线（v2.2.0，任务书-航线 §E） ──
const RS = () => [
    { id: 's1', title: '初到小镇', time: '第一周', result: '林夏在小镇住下，认识了酒馆里的人', scene: '搬家、第一次推开酒馆的门', motto: '雨下了一整周。', why: '先让她落脚，读者跟着她认识小镇。' },
    { id: 's2', title: '屋檐下的钥匙', time: '接下来几天', result: '林夏开始信任沈砚', scene: '借伞、还钥匙、雨停之前的长谈\n预计在这里收：后门的锁', motto: '“雨还没停，你不必现在回答我。”', why: '信任要先在小事上建立，后面矛盾爆发才有分量。' },
    { id: 's3', title: '雨夜的酒馆', time: '约一周后', result: '矛盾爆发', scene: '暴雨、打烊后的柜台', motto: '', why: '' },
    { id: 's4', title: '停电的那一晚', time: '再过几天', result: '两人被迫待在同一间屋里，把话说开', scene: '停电、蜡烛', motto: '', why: '' },
    { id: 's5', title: '春天之前', time: '一个月后', result: '小镇的雨季结束', scene: '转播之夜', motto: '', why: '' },
];
function seedRoute(extra = {}) {
    const ok2 = H().store.mutate(d => { d.route = { ...emptyRoute(), stages: RS(), current: 's2', updatedAt: Date.now() - 1000, ...extra }; });
    ok(ok2, '航线写入成功');
}
const PLAN_REPLY = `## 初到小镇
时间：第一周
结果：林夏在小镇住下
场景：搬家
题记：雨下了一整周。
思考：先落脚

## 屋檐下的钥匙
时间：接下来几天
结果：林夏开始信任沈砚
场景：借伞、还钥匙

## 雨夜的酒馆
时间：约一周后
结果：矛盾爆发`;
const routeIdle = () => !H().generator.isBusy('route') && !$('.pd-route-thinking');
const stageEl = id => $(`.pd-stage[data-id="${id}"]`);
async function stageMenu(id, act) {
    click(stageEl(id).querySelector('[data-action="route:menu"]'));
    ok(stageEl(id).querySelector('.pd-menu.open'), `第 ${id} 段的菜单打开了`);
    click(stageEl(id).querySelector(`[data-action="route:${act}"]`));
    await sleep(40);
}
async function confirmDialog(yes = true) {
    await until(() => sh().querySelector('.pd-dialog-mask'), '出现确认框');
    click(sh().querySelector(`.pd-dialog-mask [data-dlg="${yes ? 'ok' : 'cancel'}"]`));
    await sleep(40);
}
const sigOf = s => hashString(String(s));

T('H-1', '航线格式解析：## 前后空白、全半角冒号、乱序、加粗、缺题记和思考、续行；没有标题或结果的段丢掉；空输入', async () => {
    let n = 0; const mk = () => `p${++n}`;
    const txt = `好的，下面是航线。\n\n  ##  第 1 段：初到小镇 \n时间: 第一周\n结果：林夏在小镇住下\n场景：搬家\n题记：雨下了一整周。\n思考：先让她落脚\n\n##屋檐下的钥匙\n**结果**：林夏开始信任沈砚\n- 时间：接下来几天\n场景：借伞、还钥匙\n预计在这里收：后门的锁\n\n## 没有结果的一段\n时间：之后\n场景：随便\n\n### 《雨夜的酒馆》\n结果：矛盾爆发\n下一行接着写结果\n\n这行是空行之后的闲话，不属于任何字段\n\n## \n结果：没有标题的一段`;
    const st = parseRoute(txt, mk);
    ok(st.length === 3, `解析出三段（实际 ${st.length}：${st.map(s => s.title).join('|')}）`);
    ok(st.map(s => s.title).join('|') === '初到小镇|屋檐下的钥匙|雨夜的酒馆', '标题去掉了「第 1 段：」和书名号');
    ok(st[0].time === '第一周' && st[0].result === '林夏在小镇住下' && st[0].motto === '雨下了一整周。' && st[0].why === '先让她落脚', '半角冒号、全部字段');
    ok(st[1].time === '接下来几天' && st[1].result === '林夏开始信任沈砚' && st[1].motto === '' && st[1].why === '', '乱序、加粗、列表符号、缺题记和思考');
    ok(st[1].scene === '借伞、还钥匙\n预计在这里收：后门的锁', `「预计在这里收」照字留在场景里（${JSON.stringify(st[1].scene)}）`);
    ok(st[2].result === '矛盾爆发\n下一行接着写结果' && !JSON.stringify(st).includes('闲话'), '续行接上，空行之后的闲话不收');
    ok(st.map(s => s.id).join() === 'p1,p2,p3', '每段都发了 id');
    ok(parseRoute('').length === 0 && parseRoute(null).length === 0 && parseRoute('随便聊聊，没有航线。').length === 0, '空输入、没有段：空数组');
    ok(parseRoute('## 只有标题\n时间：明天').length === 0, '只有标题没有结果：丢掉');
    ok(parseRoute('```route\n## 甲\n结果：乙\n```').length === 1, '带着围栏也认');
    ok(stageToFormat(st[1]) === '## 屋檐下的钥匙\n时间：接下来几天\n结果：林夏开始信任沈砚\n场景：借伞、还钥匙\n预计在这里收：后门的锁', 'D1 格式写回（空字段不写）');
    ok(stageToPlain(st[0], 1).startsWith('第 1 段 初到小镇\n时间：第一周\n结果：'), '复制用的纯文字');
});

T('H-2', '旧数据文件（没有 route）读入正常；normalize 补齐、过滤坏字段；合并按 updatedAt 整体取较新', async () => {
    const old = { version: 1, chatId: 'x', savedAt: 5, chat: { topics: [] }, notes: [{ id: 'n1', text: '旧便签', done: false, createdAt: 1, updatedAt: 1, source: 'manual' }], theater: [], next: { rounds: [] }, drafts: { theater: '', next: '' }, tomb: {} };
    const d = normalizeData(old, 'x');
    ok(JSON.stringify(d.route) === JSON.stringify(emptyRoute()), '没有 route：补成空航线');
    ok(d.notes.length === 1 && d.notes[0].stage === undefined, '便签原样');
    const r = normalizeRoute({ stages: [{ id: 'a', title: '甲', result: '乙' }, { title: '没有 id' }, null], current: 'zzz', moves: Array.from({ length: 25 }, (_, i) => ({ to: 'a', floor: i, sig: 'x', by: 'author', at: i })), ask: { floor: 3 }, askNo: { floor: 'abc' }, draft: { stages: [] }, updatedAt: '7' });
    ok(r.stages.length === 1 && r.stages[0].scene === '' && r.current === null, '没有 id 的段丢掉，缺的字段补空，current 指向不存在的段时清空');
    ok(r.moves.length === 20 && r.moves[0].floor === 5, 'moves 只留最近 20 条');
    ok(r.ask === null && r.askNo === null && r.draft === null && r.updatedAt === 7, '坏的 ask / askNo / 空草稿都清掉');
    // 合并：整体取较新；一样新取本地
    const a = emptyData('x'), b = emptyData('x');
    a.route = { ...emptyRoute(), stages: [{ id: 'a1', title: '本地', result: '一' }], updatedAt: 10 };
    b.route = { ...emptyRoute(), stages: [{ id: 'b1', title: '远端', result: '二' }], updatedAt: 20 };
    ok(mergeData(b, a).route.stages[0].id === 'b1' && mergeData(a, b).route.stages[0].id === 'b1', '远端较新就取远端，不逐段合并');
    b.route.updatedAt = 10;
    ok(mergeData(b, a).route.stages[0].id === 'a1', '一样新时取本地');
    ok(mergeData(emptyData('x'), normalizeData(old, 'x')).route.stages.length === 0, '两边都没有航线也不出错');
    // 真走一遍读文件：服务端上是一份没有 route 的旧文件
    const id = 'old-' + Date.now();
    mock.reset(); await clearIDB();
    mock.server.files.set(fileNameFor(id), JSON.stringify({ ...old, chatId: id }));
    await mock.switchChat(id);
    await until(() => H().store.chatId === id && H().store.status.ready, '旧文件读入');
    ok(doc().notes.length === 1 && doc().route.stages.length === 0 && !H().store.status.readFailed, '读进来了，便签在，航线是空的');
    await openApp('route');
    ok(text($('.pd-route-empty')).includes('不会影响主聊天') && $('[data-action="route:plan"]') && !$('[data-action="route:from-main"]'), '航线 app 是空状态：一句说明 + 「和顾问排一条航线」');
    ok(text($('[data-action="route:plan"]')) === '和顾问排一条航线', '按钮文字');
});

T('H-3', '排航线：指令逐字；草稿预览（这是草稿、钉住、放弃）；钉住后 current 指向第一段并记一条 move；解析不出时报错不留草稿', async () => {
    await setup();
    mock.gen.reply = () => PLAN_REPLY;
    await openApp('route');
    click($('[data-action="route:plan"]'));
    await until(() => $('.pd-route-draftbar') && routeIdle(), '出了草稿');
    const call = mock.gen.calls.at(-1);
    ok(call === PLAN_TEMPLATE && call === buildPlanInstruction(), '新排：指令就是 PLAN_TEMPLATE 原文');
    ok(!call.includes('重排'), '没有重排那一段');
    const R = () => doc().route;
    ok(R().stages.length === 0 && R().draft.stages.length === 3 && R().draft.from === 'route' && R().draft.keepUntil === null && R().draft.base === 0, '草稿存在 draft 里，正式航线没动');
    ok(text($('.pd-route-draftbar')).includes('这是草稿') && $('[data-action="route:pin"]') && $('[data-action="route:discard"]'), '草稿条：这是草稿 + 钉住 + 放弃');
    ok(!$('.pd-route-foot') && !$('.pd-stage-more'), '草稿预览里没有底部按钮、没有「⋯」');
    ok($$('.pd-stage').length === 3 && $('.pd-stage.current .pd-stage-chip') && text($('.pd-stage.current .pd-stage-chip')) === '现在' && text($('.pd-stage.next .pd-stage-chip')) === '下一段', '和正式航线一样的样子：第一段标「现在」，第二段标「下一段」');
    // 放弃
    click($('[data-action="route:discard"]')); await sleep(40);
    ok(R().draft === null && R().stages.length === 0 && $('.pd-route-empty'), '放弃：草稿没了，回到空状态');
    // 再排一次并钉住
    click($('[data-action="route:plan"]'));
    await until(() => $('.pd-route-draftbar') && routeIdle(), '又出了草稿');
    const draftIds = R().draft.stages.map(s => s.id);
    click($('[data-action="route:pin"]')); await sleep(40);
    ok(R().draft === null && R().stages.map(s => s.id).join() === draftIds.join() && R().current === draftIds[0], '钉住：段就是草稿，current 指向第一段');
    const mv = R().moves;
    ok(mv.length === 1 && mv[0].by === 'author' && mv[0].to === draftIds[0] && mv[0].floor === 12 && mv[0].sig === sigOf('第 12 楼'), `记了一条 move（by author、第 12 楼、那一楼的指纹）`);
    ok(R().updatedAt > 0 && text($('.pd-toast')).includes('已钉成航线'), 'updatedAt 更新、提示已钉');
    ok($('.pd-route-foot') && text($$('.pd-route-foot .pd-btn')[0]) === '从现在这段起重排' && text($$('.pd-route-foot .pd-btn')[1]) === '手动加一段', '底部两个按钮');
    ok(!$('[data-action="route:copy-current"]') && !$$('.pd-route-foot .pd-btn').some(b => text(b).includes('复制')), '没有「复制当前段」主按钮');
    ok(text($('.pd-stage.current .pd-stage-title')).includes('初到小镇') && text($('.pd-stage.current')).includes('雨下了一整周'), '「现在」那段默认展开');
    // 解析不出
    seedRoute();
    mock.gen.reply = () => '我觉得可以先这样：让他们多待一会儿。';
    const before = JSON.stringify(R());
    click($('[data-action="route:plan"]'));
    await until(() => $('.pd-error') && routeIdle(), '出现错误卡');
    ok(text($('.pd-error-text')).includes('没有读出任何一段') && $('[data-action="route:retry"]'), '解析不出：报错 + 重试');
    ok(JSON.stringify(R()) === before, '航线和草稿都没动');
    mock.gen.mode = 'fail';
    click($('[data-action="route:retry"]'));
    await until(() => text($('.pd-error-text')).includes('API 返回 429'), '请求失败：错误原话');
    mock.gen.mode = 'ok';
});

T('H-4', '重排：保留的段原样交给模型、只写从「现在」起的段；钉住 = 保留的段 + 草稿段，current 指向草稿第一段', async () => {
    await setup(); seedRoute({ current: 's3' });
    mock.gen.reply = () => '## 新的雨夜\n时间：三天后\n结果：误会说开\n\n## 新的春天\n时间：一个月后\n结果：雨季结束';
    await openApp('route');
    click($('[data-action="route:plan"]'));
    await until(() => $('.pd-route-draftbar') && routeIdle(), '出了草稿');
    const call = mock.gen.calls.at(-1);
    const kept = RS().slice(0, 2);
    ok(call === buildPlanInstruction({ kept }), '指令 = buildPlanInstruction（保留前两段）');
    ok(call.includes('这次是重排') && call.includes('第 3 段') && call.includes(stageToFormat(kept[0])) && call.includes(stageToFormat(kept[1])), '保留的两段按 D1 格式原样给出，写明从第 3 段起');
    ok(!call.includes('雨夜的酒馆') && !call.includes('停电的那一晚'), '「现在」及之后的旧段不给');
    ok(call.startsWith(PLAN_TEMPLATE.slice(0, PLAN_TEMPLATE.indexOf('- 还没回收的伏笔'))) && call.endsWith(PLAN_TEMPLATE.slice(PLAN_TEMPLATE.indexOf('- 还没回收的伏笔'))), '模板其余部分逐字');
    ok($$('.pd-stage').length === 4 && $$('.pd-stage.walked').length === 2 && text($('.pd-stage.current .pd-stage-title')).includes('新的雨夜'), '预览：保留的两段是走过的样子，草稿第一段是「现在」');
    const d = doc().route.draft;
    ok(d.keepUntil === 's3' && d.from === 'route', 'keepUntil 是原来的「现在」');
    click($('[data-action="route:pin"]')); await sleep(40);
    const R = doc().route;
    ok(R.stages.length === 4 && R.stages[0].id === 's1' && R.stages[1].id === 's2' && R.stages[2].title === '新的雨夜' && R.stages[3].title === '新的春天', '钉住：s1 s2 + 两段新段');
    ok(R.current === R.stages[2].id && R.moves.at(-1).by === 'author' && R.moves.at(-1).to === R.current, 'current 指向草稿第一段，记了 move');
    // 没有「现在」时叫「和顾问重排」，整条重排
    H().store.mutate(x => { x.route.current = null; x.route.updatedAt = Date.now(); }); H().shell.api.render(); await sleep(30);
    ok(text($$('.pd-route-foot .pd-btn')[0]) === '和顾问重排', '没有「现在」时按钮叫「和顾问重排」');
    click($('[data-action="route:plan"]'));
    await until(() => $('.pd-route-draftbar') && routeIdle(), '出了草稿');
    ok(mock.gen.calls.at(-1) === PLAN_TEMPLATE && doc().route.draft.keepUntil === null, '没有「现在」：按新排发指令，不保留');
});

T('H-5', '钉住前航线被改过（base ≠ updatedAt）：先提示「航线在这期间改过，钉住会覆盖」，再点一次才覆盖', async () => {
    await setup(); seedRoute({ current: 's2' });
    mock.gen.mode = 'hold';
    await openApp('route');
    click($('[data-action="route:plan"]'));
    await until(() => mock.gen.held, '生成挂起');
    ok($('.pd-route-thinking') && $('[data-action="route:plan"]').disabled, '排的时候：「顾问在排航线…」，按钮禁用');
    // 排的期间作者改了一段
    await stageMenu('s4', 'edit');
    await until(() => $('.pd-route-form'), '编辑页');
    typeInto($('[data-field="title"]'), '停电的那一晚（改）');
    click($('[data-action="route:save"]')); await sleep(40);
    const editedAt = doc().route.updatedAt;
    mock.release('## 新段甲\n结果：甲\n\n## 新段乙\n结果：乙');
    await until(() => $('.pd-route-draftbar') && routeIdle(), '出了草稿');
    ok(doc().route.draft.base < editedAt, 'base 是发出时的 updatedAt');
    click($('[data-action="route:pin"]')); await sleep(40);
    ok(text($('.pd-route-draftbar')).includes('航线在这期间改过，钉住会覆盖') && text($('[data-action="route:pin"]')) === '仍然钉住', '第一次点：提示会覆盖');
    ok(doc().route.draft && doc().route.stages.length === 5 && doc().route.updatedAt === editedAt, '还没有覆盖');
    click($('[data-action="route:pin"]')); await sleep(40);
    const R = doc().route;
    ok(!R.draft && R.stages.map(s => s.title).join('|') === '初到小镇|新段甲|新段乙', '再点一次：覆盖（保留 s1，从 s2 起换成草稿）');
    ok(!$('.pd-route-draftbar'), '草稿条没了');
    mock.gen.mode = 'ok';
});

T('H-6', '每段的「⋯」：设为现在（记 move）/ 编辑 / 上方下方插入 / 上移下移 / 删除 / 复制这一段；走过的段可以点开；创作思考默认折叠；钉在这段的便签', async () => {
    await setup(); seedRoute({ current: 's2' });
    H().store.mutate(d => {
        const t = Date.now();
        d.notes.push({ id: 'pn1', text: '到这里让他发现那封信', done: false, createdAt: t, updatedAt: t, source: 'manual', stage: 's2' },
            { id: 'pn2', text: '已经用完的一条', done: true, createdAt: t, updatedAt: t, source: 'manual', stage: 's2' });
    });
    await openApp('route');
    ok($$('.pd-stage').map(e => e.className.split(' ')[1]).join() === 'walked,current,next,later,later', '走过 / 现在 / 下一段 / 后面的');
    ok(text(stageEl('s3')).includes('约一周后') && text(stageEl('s3')).includes('矛盾爆发') && !text(stageEl('s3')).includes('暴雨'), '下一段：时间和结果');
    ok(!stageEl('s4').querySelector('.pd-stage-body') && stageEl('s4').querySelector('.pd-stage-fold'), '后面的段折成一行');
    ok(!stageEl('s1').querySelector('.pd-stage-body'), '走过的段默认不展开');
    click(stageEl('s1').querySelector('[data-action="route:toggle"]')); await sleep(30);
    ok(text(stageEl('s1')).includes('搬家、第一次推开酒馆的门') && text(stageEl('s1')).includes('雨下了一整周'), '走过的段可以点开看全部字段');
    ok(text(stageEl('s2')).includes('预计在这里收：后门的锁'), '「预计在这里收」照字显示');
    ok(stageEl('s2').querySelector('[data-action="route:why"]') && !stageEl('s2').querySelector('.pd-stage-why'), '创作思考默认折叠');
    click(stageEl('s2').querySelector('[data-action="route:why"]')); await sleep(30);
    ok(text(stageEl('s2').querySelector('.pd-stage-why')).includes('信任要先在小事上建立'), '点开创作思考');
    const slips = stageEl('s2').querySelectorAll('.pd-stage-note');
    ok(slips.length === 1 && text(slips[0]) === '到这里让他发现那封信', '钉在这段、没用完的便签以便签条显示');
    click(slips[0]); await sleep(60);
    ok($('.pd-note-add') && text($('.pd-header-title')) === '便签', '点便签条跳到便签 app');
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-route-scroll'), '返回回到航线');
    // 设为现在
    await stageMenu('s4', 'set-current');
    let R = doc().route;
    ok(R.current === 's4' && R.moves.length === 1 && R.moves[0].by === 'author' && R.moves[0].floor === 12 && R.moves[0].sig === sigOf('第 12 楼'), '设为现在：current 变了，记一条 by author 的 move');
    ok(text($('.pd-stage.current .pd-stage-title')).includes('停电的那一晚'), '界面上「现在」移过去了');
    // 编辑
    await stageMenu('s5', 'edit');
    await until(() => $('.pd-route-form'), '编辑页');
    ok(['title', 'time', 'result', 'scene', 'motto', 'why'].every(k => $(`[data-field="${k}"]`)) && $('[data-field="title"]').value === '春天之前', '六个字段，预填原值');
    typeInto($('[data-field="title"]'), '');
    click($('[data-action="route:save"]')); await sleep(30);
    ok(text($('.pd-toast')).includes('先写段标题') && $('.pd-route-form'), '标题空着不能保存');
    typeInto($('[data-field="title"]'), '春天来之前');
    typeInto($('[data-field="why"]'), '收尾要轻');
    click($('[data-action="route:save"]')); await sleep(40);
    R = doc().route;
    ok(R.stages[4].title === '春天来之前' && R.stages[4].why === '收尾要轻' && R.stages[4].id === 's5', '保存：同一段 id 不变');
    // 上方 / 下方插入
    await stageMenu('s3', 'insert-above');
    typeInto($('[data-field="title"]'), '插在雨夜之前'); typeInto($('[data-field="result"]'), '甲');
    click($('[data-action="route:save"]')); await sleep(40);
    await stageMenu('s3', 'insert-below');
    typeInto($('[data-field="title"]'), '插在雨夜之后'); typeInto($('[data-field="result"]'), '乙');
    click($('[data-action="route:save"]')); await sleep(40);
    ok(doc().route.stages.map(s => s.title).slice(1, 5).join('|') === '屋檐下的钥匙|插在雨夜之前|雨夜的酒馆|插在雨夜之后', '上方、下方插入的位置对');
    // 手动加一段（末尾）
    click($('[data-action="route:add"]')); await until(() => $('.pd-route-form'), '编辑页');
    ok(text($('.pd-header-title')) === '加一段', '新的一段的标题');
    typeInto($('[data-field="title"]'), '尾声'); click($('[data-action="route:save"]')); await sleep(40);
    ok(doc().route.stages.at(-1).title === '尾声' && doc().route.stages.length === 8, '加在末尾');
    // 上移 / 下移
    await stageMenu('s1', 'down');
    ok(doc().route.stages[0].id === 's2' && doc().route.stages[1].id === 's1', '下移');
    await stageMenu('s1', 'up');
    ok(doc().route.stages[0].id === 's1', '上移');
    ok(stageEl('s1').querySelector('[data-action="route:up"]').disabled, '第一段不能上移');
    // 复制这一段
    await withClipboard(async got => {
        await stageMenu('s3', 'copy');
        await until(() => got.length === 1, '复制了');
        ok(got[0] === stageToPlain(doc().route.stages.find(s => s.id === 's3'), 4) && got[0].startsWith('第 4 段 雨夜的酒馆\n时间：约一周后'), `纯文字（${JSON.stringify(got[0].slice(0, 30))}）`);
    });
    // 删除：取消不删；确认删；删的是「现在」那段时 current 清空
    await stageMenu('s4', 'delete'); await confirmDialog(false);
    ok(doc().route.stages.some(s => s.id === 's4'), '取消：还在');
    await stageMenu('s4', 'delete'); await confirmDialog(true);
    ok(!doc().route.stages.some(s => s.id === 's4') && doc().route.current === null, '确认：删了，删的是「现在」那段时没有「现在」了');
    ok(text($$('.pd-route-foot .pd-btn')[0]) === '和顾问重排', '没有「现在」：按钮叫「和顾问重排」');
    ok(H().store.data.route.updatedAt > 0 && mock.gen.calls.length === 0, '整个过程没有调模型');
    await H().store.flush();
    await saved(H().store.chatId, f => f.route?.stages?.length === 7, '存到了服务端');
});

T('H-7', '下一步接上航线：指令里只给当前段＋下一段和钉在上面的便签；〔……〕标签、「航线：」小卡、「所在段」不显示；写 ask 后两处提示条；移过去记 confirm', async () => {
    await setup(); seedRoute({ current: 's2' });
    H().store.mutate(d => {
        const t = Date.now();
        const n = (id, text, stage, done = false) => ({ id, text, done, createdAt: t, updatedAt: t, source: 'manual', ...(stage ? { stage } : {}) });
        d.notes.push(n('a', '钉在第二段的便签', 's2'), n('b', '钉在第三段的便签', 's3'), n('c', '钉在第四段的便签', 's4'), n('d', '钉在第二段但用完了', 's2', true), n('e', '没钉在段上的便签'));
    });
    const F = '```';
    const reply = `航线：支线展开中：林夏在小镇集市闲逛；第 2 段的『还钥匙』还留着，想回主线时随时能接。

### 雨停前把钥匙还回去〔进入第 3 段〕
**时间跨度**：接着当前场景
把集市的戏收住。

${F}
林夏低头翻了翻口袋，才发现钥匙还在。
${F}

### 当天夜里，他一个人回到酒馆〔仍在第 2 段〕
**时间跨度**：当天夜里

${F}
收工之后，沈砚没有回家。
${F}

所在段：3`;
    mock.gen.reply = () => reply;
    await nextAsk('想往悬疑走一点');
    const call = mock.gen.calls.at(-1);
    const brief = routeBrief(doc().route, doc().notes);
    ok(call === nextInstruction({ hint: '想往悬疑走一点', brief }), '指令 = buildInstruction（方向 + 航线）');
    ok(call.includes('【航线】') && call.indexOf('【航线】') < call.indexOf('请给出四条不同的走法') && call.indexOf('作者这次想要的方向') < call.indexOf('【航线】'), '航线一段在方向之后、「请给出四条」之前');
    ok(['现在是第 2 段：屋檐下的钥匙', '时间：接下来几天', '结果：林夏开始信任沈砚', '场景：借伞、还钥匙', '题记：“雨还没停', '思考：信任要先在小事上建立'].every(x => call.includes(x)), '当前段全部字段');
    ok(call.includes('下一段是第 3 段：雨夜的酒馆\n时间：约一周后\n结果：矛盾爆发') && !call.includes('暴雨、打烊后的柜台'), '下一段只给时间、标题、结果');
    ok(!call.includes('停电的那一晚') && !call.includes('春天之前') && !call.includes('初到小镇'), '别的段不给');
    ok(call.includes('钉在第二段的便签') && call.includes('钉在第三段的便签') && !call.includes('钉在第四段') && !call.includes('用完了') && !call.includes('没钉在段上'), '只带钉在这两段上、没用完的便签');
    ok(call.includes('〔仍在第 2 段〕或〔进入第 3 段〕') && call.includes('「所在段：N」') && call.includes('「航线：」开头') && call.includes('不用「偏离」「还没发生」这类词'), '三条要求都在');
    // 渲染
    const tags = $$('.pd-next-tag');
    ok(tags.length === 2 && text(tags[0]) === '进入第 3 段' && tags[0].classList.contains('go') && text(tags[1]) === '仍在第 2 段' && tags[1].classList.contains('stay'), '〔……〕画成小标签：进入水色、仍在藤紫');
    ok(!text($('.pd-next-body')).includes('〔') && text($$('.pd-next-way')[0]).startsWith('雨停前把钥匙还回去'), '标题里不再留着〔〕');
    const card = $('.pd-next-routeline');
    ok(card && card.classList.contains('side') && text(card).includes('支线展开中') && $('[data-action="next:hold"]'), '「航线：」一行画成小卡（支线：浅水色）+「先逛着」');
    ok(!text($('.pd-next-body')).includes('所在段') && !text($('.pd-next-body')).includes('航线：'), '「所在段」那一行和「航线：」那一行不在正文里');
    ok(text($('.pd-next-strip')) === '现在：第 2 段 屋檐下的钥匙 → 下一段：雨夜的酒馆', `航线细条（${text($('.pd-next-strip'))}）`);
    // 代码块序号不受影响
    await withClipboard(async got => {
        click($('[data-action="next:copy-code"][data-block="1"]'));
        await until(() => got.length === 1, '复制');
        ok(got[0] === '收工之后，沈砚没有回家。', '复制第二块拿到第二块原文');
    });
    // ask
    const R = () => doc().route;
    ok(R().ask && R().ask.to === 's3' && R().ask.floor === 12 && R().ask.sig === sigOf('第 12 楼'), '所在段：3 ≠ 当前段 → 写了 ask（第 3 段的 id、这批的楼号、指纹）');
    ok(R().current === 's2', '「现在」本身没动');
    ok(text($('.pd-route-banner')).includes('好像已经进入第 3 段《雨夜的酒馆》了，要移过去吗？') && $('.pd-route-banner [data-action="route:ask-yes"]'), '下一步页面上有提示条');
    // 先逛着
    click($('[data-action="next:hold"]')); await sleep(40);
    ok(doc().next.rounds[0].routeFold === true && $('.pd-next-routeline.folded') && !$('[data-action="next:hold"]'), '先逛着：折成一行小字，存在这一批上');
    // 细条进航线 app，提示条也在
    click($('.pd-next-strip')); await sleep(60);
    ok($('.pd-route-scroll') && text($('.pd-route-banner')).includes('好像已经进入第 3 段'), '点细条进航线 app，顶部也有提示条');
    click($('[data-action="route:ask-yes"]')); await sleep(40);
    const mv = R().moves.at(-1);
    ok(R().current === 's3' && R().ask === null && mv.by === 'confirm' && mv.to === 's3' && mv.floor === 12 && mv.sig === sigOf('第 12 楼'), '移过去：current = s3，记一条 confirm（用 ask 的楼号和指纹），清掉 ask');
    ok(!$('.pd-route-banner') && text($('.pd-stage.current .pd-stage-title')).includes('雨夜的酒馆'), '提示条没了，「现在」在第 3 段');
    // 「换一批」按钮文字
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-next-input').value === '想往悬疑走一点' && text($('.pd-next-go')) === '按这个方向出一批', '输入框里有方向：「按这个方向出一批」');
    typeInto($('.pd-next-input'), '');
    ok(text($('.pd-next-go')) === '换一批', '清空方向：照旧「换一批」');
    typeInto($('.pd-next-input'), '换个方向');
    ok(text($('.pd-next-go')) === '按这个方向出一批', '边打字边变');
});

T('H-8', '「所在段：N」：严格只认整数；越界、等于当前段不问；点「还没」后不满 5 楼不问，满了再问；可以往回跳', async () => {
    ok(parseStageLine('一\n所在段：3') === 3 && parseStageLine('**所在段：2**') === 2 && parseStageLine('所在段: 4 ') === 4, '认：全角、加粗、半角冒号');
    ok(parseStageLine('所在段：第3段') === null && parseStageLine('所在段：2～3') === null && parseStageLine('我觉得所在段：3') === null && parseStageLine('') === null, '不认：带字、范围、不在行首');
    ok(parseStageLine('所在段：2\n所在段：4') === 4, '多行取最后一行');
    ok(!shouldAsk({ n: 0, count: 5, curNo: 2, floor: 12, askNo: null }) && !shouldAsk({ n: 6, count: 5, curNo: 2, floor: 12, askNo: null }) && !shouldAsk({ n: 2, count: 5, curNo: 2, floor: 12, askNo: null }), '纯函数：越界、等于当前不问');
    ok(!shouldAsk({ n: 3, count: 5, curNo: 2, floor: 14, askNo: { floor: 10 } }) && shouldAsk({ n: 3, count: 5, curNo: 2, floor: 15, askNo: { floor: 10 } }), '纯函数：askNo + 5 楼');
    await setup(); seedRoute({ current: 's2' });
    let n = '2';
    mock.gen.reply = () => `航线：在主线上，正在推进还钥匙。\n\n### 一条〔仍在第 2 段〕\n**时间跨度**：接着当前场景\n\n所在段：${n}`;
    await nextAsk('');
    ok(doc().route.ask === null, '等于当前段：不问');
    ok($('.pd-next-routeline.main'), '主线：浅藤紫的小卡');
    n = '9'; await nextAskAgain();
    ok(doc().route.ask === null, '越界：不问');
    n = '第3段'; await nextAskAgain();
    ok(doc().route.ask === null, '不是整数：不问');
    n = '3'; await nextAskAgain();
    ok(doc().route.ask?.to === 's3', '进入第 3 段：问');
    click($('[data-action="route:ask-no"]')); await sleep(40);
    ok(doc().route.ask === null && doc().route.askNo?.floor === 12 && doc().route.current === 's2', '还没：清掉 ask，记 askNo（当前楼号 12），现在不动');
    ok(!$('.pd-route-banner'), '提示条没了');
    mock.chat.floors = 17; // 第 16 楼：只过了 4 楼
    await nextAskAgain();
    ok(doc().route.ask === null, '不满 5 楼：不问');
    mock.chat.floors = 18; // 第 17 楼
    await nextAskAgain();
    ok(doc().route.ask?.to === 's3' && doc().route.ask.floor === 17, '满 5 楼：再问');
    // 往回跳
    H().store.mutate(d => { d.route.ask = null; d.route.askNo = null; });
    n = '1'; await nextAskAgain();
    ok(doc().route.ask?.to === 's1' && text($('.pd-route-banner')).includes('第 1 段《初到小镇》'), '可以往回：第 1 段');
    // 生成期间作者自己挪了「现在」：这一批不问
    H().store.mutate(d => { d.route.ask = null; });
    mock.gen.mode = 'hold';
    click($('[data-action="next:ask"]'));
    await until(() => mock.gen.held, '挂起');
    H().store.mutate(d => { d.route.current = 's4'; d.route.updatedAt = Date.now(); });
    mock.release(`### 一条〔仍在第 2 段〕\n\n所在段：3`);
    await until(nextIdle, '出结果');
    ok(doc().route.ask === null, '发出后「现在」被挪过：不问');
    mock.gen.mode = 'ok';
});

T('H-9', '没有航线（或没有「现在」）时：下一步指令和 v2.1.0 一字不差、没有细条；聊天指令不带航线', async () => {
    await setup();
    await nextAsk('想往悬疑走一点');
    let call = mock.gen.calls.at(-1);
    ok(call === nextInstruction({ hint: '想往悬疑走一点' }) && !call.includes('【航线】') && !call.includes('所在段'), '没有航线：和原来一样');
    const [head, tail] = NEXT_TEMPLATE.split('{{hint}}');
    ok(call === head + '想往悬疑走一点' + tail, '逐字等于 v2.1.0 的模板');
    ok(!$('.pd-next-strip') && !$('.pd-route-banner') && !$('.pd-next-routeline'), '没有细条、提示条、小卡');
    seedRoute({ current: null });
    await nextAskAgain();
    call = mock.gen.calls.at(-1);
    ok(call === nextInstruction({ hint: '想往悬疑走一点' }) && !$('.pd-next-strip'), '有段但没有「现在」：也和原来一样');
    // 这一批不是带航线出的：〔〕和「航线：」照字显示
    mock.gen.reply = () => '航线：这一行照字显示\n\n### 标题〔进入第 3 段〕';
    await nextAskAgain();
    ok(!$('.pd-next-tag') && !$('.pd-next-routeline') && text($('.pd-next-body')).includes('航线：这一行照字显示'), '不是带航线出的一批：原样显示');
    // 聊天
    await newTopic();
    await sendText('雨夜那场戏怎么收？');
    call = mock.gen.calls.at(-1);
    ok(!call.includes('【航线】') && call.includes('语言标记为 route 的代码块'), '没有「现在」：聊天指令不带航线，但有排航线的那一句');
});

T('H-10', '依据消失：move 的那一楼被删、被 swipe 后指纹变了 → 提示「退回」「不用」；「不用」后不再问；「退回」回到上一段', async () => {
    await setup(); seedRoute({ current: null });
    await openApp('route');
    await stageMenu('s1', 'set-current');               // 第 12 楼
    mock.chat.floors = 15;
    await stageMenu('s2', 'set-current');               // 第 14 楼
    const R = () => doc().route;
    ok(R().moves.length === 2 && R().moves[1].floor === 14 && !$('.pd-route-banner'), '两条 move，没有提示');
    // swipe：那一楼显示的版本变了
    mock.chat.mes[14] = '第 14 楼（换了一个 swipe）';
    H().shell.api.render(); await sleep(30);
    ok(text($('.pd-route-banner')) .includes('把「现在」移到第 2 段的那一楼已经变了，要退回到第 1 段吗？') && $('[data-action="route:lost-back"]') && $('[data-action="route:lost-keep"]'), 'swipe 后：提示退回到第 1 段');
    // 下一步页面也看得到
    await openApp('next');
    ok(text($('.pd-route-banner')).includes('那一楼已经变了'), '下一步页面上也有');
    await openApp('route');
    click($('[data-action="route:lost-keep"]')); await sleep(40);
    ok(R().moves[1].sig === sigOf('第 14 楼（换了一个 swipe）') && R().current === 's2' && !$('.pd-route-banner'), '不用：指纹更新成现在的，「现在」不动，不再问');
    H().shell.api.render(); await sleep(30);
    ok(!$('.pd-route-banner'), '重画后也不问');
    // 那一楼被删了
    mock.chat.floors = 14;
    H().shell.api.render(); await sleep(30);
    ok(text($('.pd-route-banner')).includes('退回到第 1 段'), '楼被删：提示');
    click($('[data-action="route:lost-back"]')); await sleep(40);
    ok(R().current === 's1' && R().moves.length === 1 && !$('.pd-route-banner'), '退回：「现在」回到第 1 段，那条 move 撤掉；第 12 楼没变，不再提示');
    // 只有一条 move 时：退回到没有「现在」
    mock.chat.mes[12] = '第 12 楼（重写过）';
    H().shell.api.render(); await sleep(30);
    ok(text($('.pd-route-banner')).includes('要退回到还没有「现在」的时候吗？'), '没有上一条：退回到没有「现在」');
    click($('[data-action="route:lost-back"]')); await sleep(40);
    ok(R().current === null && R().moves.length === 0, '退回后没有「现在」');
    // 楼没了时点「不用」：以后不再拿它比
    mock.chat.mes = {}; mock.chat.floors = 13;
    await stageMenu('s3', 'set-current');
    mock.chat.floors = 5;
    H().shell.api.render(); await sleep(30);
    ok($('.pd-route-banner'), '楼没了：提示');
    click($('[data-action="route:lost-keep"]')); await sleep(40);
    mock.chat.floors = 30; H().shell.api.render(); await sleep(30);
    ok(!$('.pd-route-banner') && R().moves.at(-1).floor === null, '不用：不再问（这条 move 不再有楼号）');
    // 纯函数：最近一次 move 不是「现在」的来由（之后删了那段）时不判断
    const r = { ...emptyRoute(), stages: RS(), current: null, moves: [{ to: 's2', floor: 99, sig: 'x', by: 'author', at: 1 }] };
    ok(lostBasis(r, { chat: [] }) === null, 'current 已经不是那次移到的段：不判断');
});

T('H-11', '分支聊天：原聊天有航线时多一个「从原聊天带过来」，复制 stages 和 current、moves 清空；读不到就不显示', async () => {
    const main = await setup('main');
    seedRoute({ current: 's3', moves: [{ to: 's3', floor: 10, sig: 'abc', by: 'author', at: 1 }], askNo: { floor: 3 } });
    await H().store.flush();
    await saved(main, f => f.route?.stages?.length === 5, '原聊天的航线存到服务端');
    const br = 'branch-' + Date.now();
    mock.chat.meta = { main_chat: main };
    await mock.switchChat(br);
    await until(() => H().store.chatId === br && H().store.status.ready, '分支就绪');
    await openApp('route');
    await until(() => $('[data-action="route:from-main"]'), '出现「从原聊天带过来」');
    ok(text($('[data-action="route:from-main"]')) === '从原聊天带过来' && $('[data-action="route:plan"]'), '和「和顾问排一条航线」并排');
    click($('[data-action="route:from-main"]')); await sleep(40);
    const R = doc().route;
    ok(R.stages.map(s => s.id).join() === 's1,s2,s3,s4,s5' && R.current === 's3' && R.moves.length === 0 && R.askNo === null && R.ask === null && R.draft === null && R.updatedAt > 0, '复制了 stages 和 current，moves 清空');
    ok(text($('.pd-stage.current .pd-stage-title')).includes('雨夜的酒馆') && !$('[data-action="route:from-main"]'), '界面显示带过来的航线');
    ok(JSON.parse(mock.server.files.get(fileNameFor(main))).route.moves.length === 1, '原聊天的文件没有被改');
    // 原聊天没有航线 / 文件不存在：不显示
    const br2 = 'branch2-' + Date.now();
    mock.chat.meta = { main_chat: 'no-such-chat-' + Date.now() };
    await mock.switchChat(br2);
    await until(() => H().store.chatId === br2 && H().store.status.ready, '分支 2 就绪');
    await openApp('route'); await sleep(200); H().shell.api.render(); await sleep(30);
    ok($('.pd-route-empty') && !$('[data-action="route:from-main"]'), '读不到原聊天：不显示');
    // 不是分支：不显示
    mock.chat.meta = {};
    await mock.switchChat('plain-' + Date.now());
    await until(() => H().store.status.ready, '普通聊天就绪');
    await openApp('route'); await sleep(200); H().shell.api.render(); await sleep(30);
    ok(!$('[data-action="route:from-main"]'), '不是分支：不显示');
});

T('H-12', '聊天：指令多一句 route 代码块；有「现在」时附当前段＋下一段；```route 画成草稿卡，钉成航线进航线 app 的草稿预览；解析不出照普通代码块', async () => {
    ok(INSTRUCTION_TEMPLATE.includes('作者请你排航线、重排航线时，把航线放进一个语言标记为 route 的代码块'), '模板里有那一句');
    await setup(); seedRoute({ current: 's2' });
    const F = '```';
    mock.gen.reply = () => `可以这样排：\n\n${F}route\n## 雨夜的酒馆\n时间：三天后\n结果：误会说开\n\n## 春天之前\n时间：一个月后\n结果：雨季结束\n${F}\n\n这句可以直接用：\n\n${F}\n雨还没停。\n${F}\n\n${F}route\n这里写坏了，一段也没有\n${F}`;
    await newTopic();
    await sendText('从现在这段起帮我重排航线');
    const call = mock.gen.calls.at(-1);
    const brief = routeBrief(doc().route, doc().notes);
    ok(call.includes(ROUTE_SEGMENT_CHAT.replace('{{brief}}', brief.text)) && call.indexOf('【航线】') < call.indexOf('林夏: 从现在这段起'), '附了当前段＋下一段，在对话之前');
    ok(!call.includes('所在段') && !call.includes('〔仍在'), '聊天里不要求标签和所在段');
    ok(call === buildInstruction({ history: [], message: '从现在这段起帮我重排航线', user: '林夏', char: '沈砚', brief }), '与 buildInstruction 一致');
    const cards = $$('.pd-route-card');
    ok(cards.length === 1 && $$('.pd-route-card li').length === 2 && text(cards[0]).includes('雨夜的酒馆') && text(cards[0]).includes('三天后') && text(cards[0]).includes('钉成航线'), '草稿卡：各段标题和时间 + 钉成航线');
    ok($$('.pd-msg.bot .pd-code').length === 2 && text($$('.pd-msg.bot .pd-code')[1]).includes('这里写坏了'), '解析不出的 route 块照普通代码块显示');
    await withClipboard(async got => {
        click($('.pd-msg.bot [data-action="chat:copy-code"][data-block="1"]'));
        await until(() => got.length === 1, '复制');
        ok(got[0] === '雨还没停。', '普通代码块的序号没乱');
    });
    click($('[data-action="chat:route-draft"]')); await sleep(60);
    ok($('.pd-route-draftbar') && text($('.pd-route-draftbar')).includes('从聊天里带来的草稿'), '进了航线 app 的草稿预览');
    const d = doc().route.draft;
    ok(d.from === 'chat' && d.keepUntil === 's2' && d.stages.length === 2, '草稿 from chat，保留「现在」之前的段');
    click($('[data-action="route:pin"]')); await sleep(40);
    ok(doc().route.stages.map(s => s.title).join('|') === '初到小镇|雨夜的酒馆|春天之前' && doc().route.current === doc().route.stages[1].id, '钉住：s1 + 草稿两段');
    click($('[data-action="back"]')); await sleep(60);
    ok($('.pd-composer-input'), '返回回到聊天');
});

T('H-13', '版式：航线（空 / 有航线 / 草稿 / 提示条）、下一步（有航线）无溢出、无 emoji、无渐变、无文字投影；只用变量色', async () => {
    await window.__scenes.seed('h');
    const emoji = /\p{Extended_Pictographic}/u;
    for (const scene of ['desktop', 'route-empty', 'route', 'route-draft', 'route-ask', 'next-route']) {
        await window.__scenes.show(scene);
        const pr = $('.pd-phone').getBoundingClientRect();
        const all = $$('.pd-phone *');
        const offenders = all.filter(el => {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return false;
            if (el.closest('.pd-menu:not(.open)') || el.closest('.pd-grid-bg')) return false;
            return r.right > pr.right + 1 || r.left < pr.left - 1;
        });
        ok(!offenders.length, `${scene}：没有元素伸出机身（${offenders.slice(0, 3).map(e => e.className || e.tagName).join(', ')}）`);
        const overflow = all.filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.children.length === 0 && el.clientWidth > 0 && !el.closest('.pd-grid-bg'));
        ok(!overflow.length, `${scene}：文字没有横向溢出（${overflow.slice(0, 3).map(e => e.className || e.tagName).join(', ')}）`);
        ok(!emoji.test(sh().textContent), `${scene}：没有 emoji`);
        ok(all.every(el => { const cs = getComputedStyle(el); return !cs.backgroundImage.includes('gradient') && cs.textShadow === 'none'; }), `${scene}：没有渐变、没有文字投影`);
    }
    await window.__scenes.show('route');
    ok($('.pd-stage.current') && $('.pd-stage.next') && $$('.pd-stage.later').length === 2 && $('.pd-stage-note'), '有航线：现在、下一段、后面两段、便签条');
    await window.__scenes.show('next-route');
    ok($('.pd-next-strip') && $('.pd-next-routeline') && $$('.pd-next-tag').length === 4, '下一步：细条、小卡、四个标签');
    const css = await (await fetch(new URL('../apps/route/skin.css', import.meta.url).href)).text() + await (await fetch(new URL('../apps/next/skin.css', import.meta.url).href)).text();
    ok(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), '两个皮肤里没有写死的色值');
});

T('H-14', '便签钉到段：「⋯」里「在这段加便签」→ 段里小输入框 → 新便签 stage = 这段、来源「航线」；便签 app 显示「钉在第 N 段 标题」，编辑时可改；段删了当没钉；别处钉过来的不带 stage', async () => {
    await setup(); seedRoute({ current: 's2' });
    await openApp('route');
    await stageMenu('s4', 'add-note');
    ok(stageEl('s4').querySelector('.pd-stage-noteinput') && stageEl('s4').querySelector('[data-action="route:note-cancel"]'), '后面折着的段也展开了，有输入框和保存 / 取消');
    click($('[data-action="route:note-cancel"]')); await sleep(30);
    ok(!$('.pd-stage-noteinput') && doc().notes.length === 0, '取消：输入框收起，没有新便签');
    await stageMenu('s4', 'add-note');
    click($('[data-action="route:note-save"]')); await sleep(30);
    ok(text($('.pd-toast')).includes('先写点什么') && doc().notes.length === 0, '空的不能保存');
    typeInto($('.pd-stage-noteinput'), '停电那晚让蜡烛先灭');
    click($('[data-action="route:note-save"]')); await sleep(40);
    const n = doc().notes[0];
    ok(doc().notes.length === 1 && n.text === '停电那晚让蜡烛先灭' && n.stage === 's4' && n.source === 'route', `新便签：stage = s4，来源 route（${JSON.stringify(n)}）`);
    ok(!$('.pd-stage-noteinput') && text(stageEl('s4').querySelector('.pd-stage-note')) === '停电那晚让蜡烛先灭', '输入框收起，便签条出现在这一段');
    // 便签 app
    await openApp('notes');
    ok(text($('.pd-note-meta')).startsWith('航线 · ') && text($('.pd-note-meta')).includes('钉在第 4 段 停电的那一晚'), `meta：来源「航线」+ 钉在第 4 段（${text($('.pd-note-meta'))}）`);
    click($('[data-action="notes:edit"]')); await sleep(30);
    const sel = $('.pd-note-stage-select');
    ok(sel && sel.tagName === 'SELECT' && sel.value === 's4' && sel.options.length === 6 && sel.options[0].textContent === '不钉在段上' && sel.options[2].textContent === '第 2 段 屋檐下的钥匙', '编辑态有原生下拉框，选中第 4 段');
    sel.value = 's2';
    click($('[data-action="notes:edit-save"]')); await sleep(30);
    ok(doc().notes[0].stage === 's2' && text($('.pd-note-meta')).includes('钉在第 2 段 屋檐下的钥匙'), '改钉到第 2 段');
    click($('[data-action="notes:edit"]')); await sleep(30);
    $('.pd-note-stage-select').value = '';
    click($('[data-action="notes:edit-save"]')); await sleep(30);
    ok(!('stage' in doc().notes[0]) && !text($('.pd-note-meta')).includes('钉在'), '选「不钉在段上」：stage 去掉');
    // 段删了：当没钉
    H().store.mutate(d => { d.notes[0].stage = 's5'; d.route.stages = d.route.stages.filter(s => s.id !== 's5'); });
    H().shell.api.render(); await sleep(30);
    ok(!text($('.pd-note-meta')).includes('钉在'), '段已删除：meta 不显示');
    click($('[data-action="notes:edit"]')); await sleep(30);
    ok($('.pd-note-stage-select').value === '', '下拉框里是「不钉在段上」');
    click($('[data-action="notes:edit-cancel"]')); await sleep(30);
    // 没有航线：没有下拉框，保存不动 stage
    H().store.mutate(d => { d.route = emptyRoute(); });
    H().shell.api.render(); await sleep(30);
    click($('[data-action="notes:edit"]')); await sleep(30);
    ok(!$('.pd-note-stage-select'), '没有航线：编辑态没有下拉框');
    click($('[data-action="notes:edit-save"]')); await sleep(30);
    ok(doc().notes[0].stage === 's5', '没有下拉框时保存不动 stage');
    // 别处钉过来的不带 stage
    seedRoute({ current: 's2' });
    mock.gen.reply = () => '这句可以直接用：\n\n```\n雨还没停。\n```';
    await newTopic(); await sendText('给一句');
    click($('.pd-msg.bot [data-action="chat:pin-code"]')); await sleep(30);
    click($('.pd-msg.bot [data-action="chat:pin"]')); await sleep(30);
    ok(doc().notes.length === 3 && doc().notes.slice(0, 2).every(x => !('stage' in x) && x.source === 'chat'), '聊天里钉过来的两条都不带 stage');
    // 手写的也不带
    await openApp('notes');
    typeInto($('.pd-note-input'), '手写一条'); click($('[data-action="notes:add"]')); await sleep(30);
    ok(doc().notes[0].text === '手写一条' && !('stage' in doc().notes[0]), '手写的不带 stage');
});

T('H-15', '「先逛着」折起来的那一行可以点开，恢复成小卡', async () => {
    await setup(); seedRoute({ current: 's2' });
    mock.gen.reply = () => '航线：在主线上，正在推进还钥匙。\n\n### 一条〔仍在第 2 段〕\n**时间跨度**：接着当前场景\n\n所在段：2';
    await nextAsk('');
    click($('[data-action="next:hold"]')); await sleep(30);
    ok($('.pd-next-routeline.folded') && doc().next.rounds[0].routeFold === true, '先折起来');
    ok($('.pd-next-routeline.folded').tagName === 'BUTTON' && $('.pd-next-routeline.folded').dataset.action === 'next:unhold', '折起来的那一行可以点');
    click($('.pd-next-routeline.folded')); await sleep(30);
    ok(!$('.pd-next-routeline.folded') && $('.pd-next-routeline.main') && $('[data-action="next:hold"]') && !doc().next.rounds[0].routeFold, '点开：恢复成小卡，routeFold 取消');
});

T('H-16', '航线空状态：「和顾问排一条航线」下面有描边的「手动加一段」，走编辑表单', async () => {
    await setup();
    await openApp('route');
    const btns = $$('.pd-route-empty .pd-btn');
    ok(btns.length === 2 && text(btns[0]) === '和顾问排一条航线' && text(btns[1]) === '手动加一段' && btns[1].classList.contains('line'), '两个按钮，第二个是描边的「手动加一段」');
    click(btns[1]); await until(() => $('.pd-route-form'), '编辑页');
    ok(text($('.pd-header-title')) === '加一段', '编辑表单：加一段');
    typeInto($('[data-field="title"]'), '初到小镇'); typeInto($('[data-field="result"]'), '林夏在小镇住下');
    click($('[data-action="route:save"]')); await sleep(40);
    const R = doc().route;
    ok(R.stages.length === 1 && R.stages[0].title === '初到小镇' && R.current === null && R.updatedAt > 0 && mock.gen.calls.length === 0, '加了第一段，没有「现在」，没调模型');
    ok($$('.pd-stage').length === 1 && text($$('.pd-route-foot .pd-btn')[0]) === '和顾问重排', '回到航线，显示这一段');
});

T('H-17', '下一步：同一楼反复换一批都留着；换了楼再出一批，别的楼的旧批次清掉并记墓碑', async () => {
    await setup();
    let n = 0;
    const F = '```';
    mock.gen.reply = () => { n++; return `### 第${n}批的走法\n**时间跨度**：当天夜里\n\n${F}\n第${n}批的引导\n${F}`; };
    mock.chat.floors = 10;
    await nextAsk('');
    await nextAskAgain();
    const old = doc().next.rounds.map(r => r.id);
    ok(old.length === 2 && text($('.pd-next-pos')) === '2 / 2', '第 10 楼换了两批，都留着');
    mock.chat.floors = 12; // 作者采用了一条、故事往下走了两楼
    await nextAskAgain();
    ok(doc().next.rounds.length === 1 && doc().next.rounds[0].floor === 11 && text($('.pd-next-pos')) === '1 / 1', '到第 12 楼再出一批：只剩这一批');
    ok(old.every(id => H().store.data.tomb[id]), '清掉的旧批次记了墓碑');
    await nextAskAgain();
    ok(doc().next.rounds.length === 2, '第 12 楼再换一批：两批都在');
});

// ── 运行 ──
export async function runSuite(only) {
    const results = [];
    const box = document.getElementById('results');
    if (box) box.innerHTML = '';
    for (const t of tests) {
        if (only && String(t.n) !== String(only)) continue;
        let r;
        try { await t.fn(); r = { n: t.n, title: t.title, pass: true }; }
        catch (e) { r = { n: t.n, title: t.title, pass: false, detail: String(e.message || e) }; }
        results.push(r);
        if (box) {
            const d = document.createElement('div');
            d.className = r.pass ? 'pass' : 'fail';
            d.innerHTML = `<b>${r.pass ? '通过' : '未通过'}</b> ${r.n}. ${r.title}${r.detail ? `<small></small>` : ''}`;
            if (r.detail) d.querySelector('small').textContent = r.detail;
            box.appendChild(d);
        }
    }
    H().shell.close();
    return results;
}
window.runSuite = runSuite;

// ── 截图用的场景（由无头浏览器调用）──
window.__scenes = {
    async seed(prefix = 'shot') {
        const id = await setup(prefix);
        const now = Date.now();
        const m = (role, content, i) => ({ id: `s${i}`, role, content, ts: now - (100 - i) * 60000 });
        H().store.mutate(d => {
            d.chat.topics.push({
                id: 't1', name: '雨夜那场戏怎么收', named: true, draft: '', createdAt: now - 7200000, updatedAt: now - 600000,
                messages: [
                    m('user', '雨夜那一场，我想让两个人都没把话说破，但又要让读者觉得已经说完了。有办法吗？', 1),
                    m('bot', '可以把真正想说的话让给一个动作。比如：\n\n- 她替他把伞往里推了一寸\n- 他没接，也没松手\n\n这样**话没说出口**，但距离已经变了。', 2),
                    m('user', '给我一句她递伞时可以用的台词，别太直白。', 3),
                    m('bot', '这句可以直接放进去：\n\n```\n“雨还没停，你不必现在回答我。”\n```\n\n放在她转身之前，说完不要写他的反应，留一拍。', 4),
                ],
            });
            d.chat.topics.push({ id: 't2', name: '第三章的伏笔回收', named: true, draft: '', createdAt: now - 86400000, updatedAt: now - 3600000, messages: [m('user', '钥匙那条线什么时候收？', 5), m('bot', '建议放在第十楼之后，先让他们错开一天。', 6)] });
            d.chat.topics.push({ id: 't3', name: '结尾要不要留白', named: true, draft: '', createdAt: now - 172800000, updatedAt: now - 7200000, messages: [m('user', '结尾留白会不会太冷？', 7)] });
            const n = (text, done, src, i) => ({ id: `n${i}`, text, done, createdAt: now - i * 3600000, updatedAt: now - i * 3600000, source: src });
            d.notes.push(n('十楼之后让矛盾爆发', false, 'manual', 1), n('留着后面用的一句台词：“雨还没停，你不必现在回答我。”', false, 'chat', 2), n('第七楼写一次停电，让两人被迫待在同一间屋里', false, 'manual', 3), n('雨停之前别让两人碰面', true, 'manual', 4));
        });
        // M1：小剧场三篇、下一步两批（都是虚构内容）
        const F = '```';
        const th = (i, order, floor, text, hoursAgo) => ({ id: `th${i}`, order, text, floor, createdAt: now - hoursAgo * 3600000, updatedAt: now - hoursAgo * 3600000 });
        const way = (title, span, why, code) => `### ${title}\n**时间跨度**：${span}\n${why}\n\n${F}\n${code}\n${F}`;
        const roundText = [
            way('让两人被迫在屋檐下多待一会儿', '接着当前场景', '回收第三楼的那把钥匙：沈砚想还，林夏借口没带伞，两人只能留在原地。', '林夏低头翻了翻口袋，才发觉钥匙一直在她手里。屋檐外的雨比刚才更密了。'),
            way('当天夜里，他一个人回到酒馆', '当天夜里', '把停着没动的「谁在锁门」那条线推一步，让沈砚发现有人动过柜台。', '收工之后，沈砚没有回家。他在柜台前坐了很久，直到听见后门的锁轻轻响了一下。'),
            way('先跳过三天，写两人刻意躲着对方', '三天后', '用时间冷却矛盾，为第十楼的爆发留出空间。', '三天后，林夏照常去了酒馆，却特意挑了离柜台最远的位置。'),
            way('一个月后，转播之夜', '一个月后', '回收前面反复提到的转播，把全部同伴聚到一起。', '一个月后，酒馆的老电视终于修好了，所有人都挤在门口等开场。'),
        ];
        {
            H().store.mutate(d => {
                d.theater.push(
                    Object.assign(th(1, '五年后，当年的同伴们在酒馆里看转播，想看大家已经各自有了生活、但坐下来还是老样子的感觉', 12, '五年后的那个夜晚，酒馆比从前更旧了，门口的铃铛换成了新的，声音却和当年一样。\n\n林夏推门进来的时候，里面已经坐满了人。电视机还是那一台，屏幕上跳着雪花，沈砚站在柜台后面，一只手按着遥控器，另一只手擦着杯子。\n\n“你来晚了。”他没有抬头。\n\n“路上下雨。”她把伞靠在门边，像很多年前那样。\n\n**转播开始的时候，谁也没有说话。**屏幕亮起来，酒馆里安静得能听见杯子里冰块慢慢化开的声音。\n\n再后来，有人先笑了。', 1), { title: '雪花屏' }),
                    Object.assign(th(2, '如果那天林夏没有把伞递出去', 9, '那天的雨下得很大，林夏站在屋檐下，把伞握得很紧。\n\n沈砚走过来的时候，她只是往旁边让了让。两个人谁也没有开口，雨声把所有没说出口的话都盖住了。', 6), { title: '没递出去的伞' }),
                    Object.assign(th(3, '沈砚第一次一个人守店的夜晚', 4, '打烊之后，沈砚把椅子一把一把倒扣在桌上。\n\n他数了三遍钥匙，每一遍都是同一个数。', 30), { title: '三遍钥匙' }),
                );
                d.next.rounds.push(
                    { id: 'nx2', hint: '想往悬疑走一点', text: roundText.join('\n\n'), floor: 12, createdAt: now - 1800000, updatedAt: now - 1800000 },
                    { id: 'nx1', hint: '', text: roundText.slice(0, 2).join('\n\n'), floor: 12, createdAt: now - 5400000, updatedAt: now - 5400000 },
                );
                d.drafts.next = '想往悬疑走一点';
            });
        }
        H().shell.api.render();
        return id;
    },
    async show(scene) {
        await openPhone();
        const api = H().shell.api;
        api.nav.reset();
        if (scene === 'desktop') { api.render(); }
        if (scene === 'topics') { await openApp('chat'); api.nav.reset(); api.nav.push({ app: 'chat', type: 'topics' }); }
        if (scene === 'chat') { api.nav.reset(); api.nav.pushMany([{ app: 'chat', type: 'topics' }, { app: 'chat', type: 'chat', topicId: 't1' }]); }
        if (scene === 'notes') { api.nav.reset(); api.nav.push({ app: 'notes', type: 'list' }); }
        if (scene === 'theater-list') { api.nav.reset(); api.nav.push({ app: 'theater', type: 'list' }); }
        if (scene === 'theater-compose') { api.nav.reset(); api.nav.pushMany([{ app: 'theater', type: 'list' }, { app: 'theater', type: 'compose' }]); }
        if (scene === 'theater-read') { api.nav.reset(); api.nav.pushMany([{ app: 'theater', type: 'list' }, { app: 'theater', type: 'read', itemId: 'th1' }]); }
        if (scene === 'next') { api.nav.reset(); api.nav.push({ app: 'next', type: 'main' }); }
        // 航线的几个场景：每个场景先把航线摆成要拍的样子（虚构内容）
        if (scene.startsWith('route') || scene === 'next-route') {
            const base = { ...emptyRoute(), stages: RS(), current: 's2', updatedAt: Date.now() - 60000, moves: [] };
            H().store.mutate(d => {
                if (!d.notes.some(n => n.id === 'route-note')) d.notes.unshift({ id: 'route-note', text: '到这里让他发现那封信', done: false, createdAt: Date.now(), updatedAt: Date.now(), source: 'manual', stage: 's2' });
                if (scene === 'route-empty') d.route = emptyRoute();
                else if (scene === 'route-draft') d.route = { ...base, draft: { stages: [
                    { id: 'dr1', title: '雨夜之后', time: '三天后', result: '误会说开，两人重新坐回同一张桌子', scene: '酒馆重新开张、后门的锁换了新的', motto: '雨停了，伞还在门边。', why: '' },
                    { id: 'dr2', title: '转播之夜', time: '约两周后', result: '所有人都聚到酒馆里', scene: '老电视修好了', motto: '', why: '' },
                    { id: 'dr3', title: '春天之前', time: '一个月后', result: '小镇的雨季结束', scene: '', motto: '', why: '' },
                ], from: 'route', base: base.updatedAt, keepUntil: 's2', at: Date.now() } };
                else if (scene === 'route-ask') d.route = { ...base, ask: { to: 's3', floor: 12, sig: '', at: Date.now() } };
                else d.route = base;
                if (scene === 'next-route' && !d.next.rounds.some(r => r.id === 'nx-route')) {
                    const F = '```';
                    const w = (title, tag, span, why, code) => `### ${title}〔${tag}〕\n**时间跨度**：${span}\n${why}\n\n${F}\n${code}\n${F}`;
                    const text = ['航线：支线展开中：最近几楼都在写小镇集市；第 2 段的『还钥匙』还留着，想回主线时随时能接。',
                        w('雨停前把钥匙还回去', '仍在第 2 段', '接着当前场景', '把集市的戏收住，回到第 2 段的主线。', '林夏低头翻了翻口袋，才发现钥匙还在。雨停前，她得把钥匙还回去。'),
                        w('当天夜里，他一个人回到酒馆', '仍在第 2 段', '当天夜里', '如果想往下一段走，可以从后门的锁开始。', '收工之后，沈砚没有回家。他在柜台前坐了很久，直到听见后门的锁轻轻响了一下。'),
                        w('先跳过三天', '进入第 3 段', '三天后', '如果想往下一段走，可以直接跳到暴雨那一夜。', '三天后的夜里，雨下得比哪一次都大。'),
                        w('一个月后，转播之夜', '进入第 3 段', '一个月后', '把全部同伴聚到一起。', '一个月后，酒馆的老电视终于修好了。'),
                        '所在段：2'].join('\n\n');
                    d.next.rounds.unshift({ id: 'nx-route', hint: '想往悬疑走一点', text, floor: 12, routed: true, createdAt: Date.now(), updatedAt: Date.now() });
                }
            });
            api.nav.reset();
            api.nav.push(scene === 'next-route' ? { app: 'next', type: 'main' } : { app: 'route', type: 'main' });
        }
        await sleep(300);
    },
    measure() {
        const w = window.innerWidth;
        const cs = el => getComputedStyle(el);
        const inner = el => { const r = el.getBoundingClientRect(); const s = cs(el); return r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
        const out = { viewport: [window.innerWidth, window.innerHeight], phone: $('.pd-phone').getBoundingClientRect().width };
        const q = (k, sel) => { const el = $(sel); if (el) out[k] = Math.round(inner(el)); };
        q('desktopBody', '.pd-desk-body'); q('topicsBody', '.pd-topics'); q('chatBody', '.pd-msgs'); q('notesBody', '.pd-note-scroll');
        q('theaterBody', '.pd-th-scroll'); q('composeBody', '.pd-compose'); q('readBody', '.pd-read'); q('nextBody', '.pd-next-result'); q('routeBody', '.pd-route-scroll');
        out.phoneHeightRatio = +($('.pd-phone').getBoundingClientRect().height / window.innerHeight).toFixed(3);
        out.ratio = Object.fromEntries(['desktopBody', 'topicsBody', 'chatBody', 'notesBody', 'theaterBody', 'composeBody', 'readBody', 'nextBody', 'routeBody'].filter(k => out[k]).map(k => [k, +(out[k] / w).toFixed(3)]));
        return out;
    },
};

// ── 面板按钮 ──
const $id = id => document.getElementById(id);
$id('btnOpen').onclick = () => H().shell.open();
$id('btnRun').onclick = () => runSuite();
$id('selGen').onchange = e => { mock.gen.mode = e.target.value; };
$id('btnRelease').onclick = () => mock.release('（手动放行的回复）');
$id('ckSave').onchange = e => { mock.server.failSave = e.target.checked; };
$id('ckRead').onchange = e => { mock.server.failRead = e.target.checked ? 'network' : false; };
$id('btnA').onclick = () => mock.switchChat('chat-A');
$id('btnB').onclick = () => mock.switchChat('chat-B');

// 首次进入：把初始聊天读进来
await until(() => H()?.store, 'store 句柄', 8000).catch(() => {});
window.__suiteReady = true;
