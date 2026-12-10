// 沙盒酒馆冒烟：只连 127.0.0.1:8011 上那份「空白数据目录」的酒馆（test/tavern-sandbox/，见 docs/VERIFICATION-M1.md）。
// 那份数据目录里只有酒馆自带的默认内容，没有任何作者自己的卡、身份、世界书，也没有配置任何 API。
// 所以这里验的是不需要模型的部分：扩展能加载、版式、真实的上传与读取接口、生成失败时的报错、主聊天不被改动。
// 用法：node sandbox-tavern.mjs <截图目录>
import { launch, connect } from './cdp.mjs';
import fs from 'node:fs';
const PORT = 8011;
const [outDir] = process.argv.slice(2);
if (!outDir) { console.error('用法：node sandbox-tavern.mjs <截图目录>'); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const proc = await launch(9334);
const out = {};
const sh = `document.getElementById('pd-shadow-host').shadowRoot`;
async function boot(c) {
  await c.goto(`http://127.0.0.1:${PORT}/`);
  for (let i = 0; i < 80; i++) { if (await c.eval("!!document.querySelector('#send_textarea') && !!window.SillyTavern && document.querySelector('#preloader')===null")) break; await sleep(500); }
  await sleep(2500);
  // 新数据目录第一次打开会弹欢迎框，别的全局插件也可能弹更新提示；它们在浏览器顶层，会盖住小手机。
  // 一律点「取消」，没有取消才点「确定」（不去点任何插件的「更新」）。
  for (let i = 0; i < 6; i++) {
    const had = await c.eval(`(()=>{const d=[...document.querySelectorAll('dialog[open]')].at(-1); if(!d) return false; const b=d.querySelector('.popup-button-cancel')||d.querySelector('.popup-button-ok'); if(b) b.click(); else d.close(); return true;})()`);
    if (!had) break;
    await sleep(700);
  }
}
try {
  await sleep(500);
  const c = await connect(9334);
  await c.viewport(412, 915, true);
  await boot(c);
  out.version = c.logs.filter(l => l.includes('[Sextant]'));
  // 发任何东西之前先看清楚这是不是那份空白环境
  out.env = await c.eval(`(()=>{const ctx=SillyTavern.getContext(); return {origin:location.origin, user:ctx.name1, chars:ctx.characters.map(x=>x.name), mainApi:ctx.mainApi, online:ctx.onlineStatus};})()`);
  if (out.env.origin !== `http://127.0.0.1:${PORT}`) throw new Error('不是沙盒酒馆，停止');
  out.fab = await c.eval(`(()=>{const b=document.getElementById('pd-toggle-btn'); if(!b) return null; const r=b.getBoundingClientRect(); const s=getComputedStyle(b); return {w:r.width,h:r.height,display:s.display,bg:s.backgroundColor};})()`);
  // 没开聊天时的桌面
  await c.eval(`document.getElementById('pd-toggle-btn').click()`); await sleep(900);
  out.noChat = await c.eval(`${sh}.querySelector('.pd-desk-hint')?.textContent || ''`);
  await c.shot(`${outDir}/sandbox-0-nochat.png`);
  await c.eval(`${sh}.querySelector('[data-action="close"]').click()`); await sleep(400);
  // 新装的酒馆默认连着公共线路 Horde。这里不往任何外部线路发东西：切到没有密钥的线路，生成会在本机就失败。
  await c.eval(`(()=>{const s=document.getElementById('main_api'); s.value='openai'; s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(1500);
  out.envAfterSwitch = await c.eval(`(()=>{const ctx=SillyTavern.getContext(); return {mainApi:ctx.mainApi, online:ctx.onlineStatus};})()`);
  if (out.envAfterSwitch.mainApi !== 'openai' || !/no_connection|未连接|无连接/i.test(String(out.envAfterSwitch.online))) throw new Error('线路没有处于「无连接」状态，停止：' + JSON.stringify(out.envAfterSwitch));
  // 建一张虚构的测试卡（已有就不重复建）
  await c.eval(`(async()=>{const ctx=SillyTavern.getContext();
    if(!ctx.characters.some(x=>x.name==='沈砚')){
      const fd=new FormData(); fd.append('ch_name','沈砚'); fd.append('description','沈砚是一家小酒馆的店主，话不多。（Sextant 沙盒测试用的虚构角色）'); fd.append('first_mes','雨下得很大。沈砚把门口的铃铛扶正，抬头看见林夏站在屋檐下。');
      const h=ctx.getRequestHeaders(); delete h['Content-Type'];
      const r=await fetch('/api/characters/create',{method:'POST',headers:h,body:fd}); if(!r.ok) throw new Error('建卡失败 '+r.status);
      await ctx.getCharacters();
    }
    const i=SillyTavern.getContext().characters.findIndex(x=>x.name==='沈砚'); if(i<0) throw new Error('找不到测试卡'); await ctx.selectCharacterById(i);})()`);
  await sleep(4000);
  const snap = `(()=>{const ctx=SillyTavern.getContext(); return {chatId:ctx.getCurrentChatId(), len:ctx.chat.length, meta:JSON.stringify(ctx.chatMetadata), name2:ctx.name2, dom:document.querySelectorAll('#chat .mes').length};})()`;
  out.before = await c.eval(snap);
  await c.eval(`document.getElementById('pd-toggle-btn').click()`); await sleep(1200);
  out.phone = await c.eval(`(()=>{const p=${sh}.querySelector('.pd-phone'); const r=p.getBoundingClientRect(); return {w:r.width,h:r.height,top:r.top,vw:innerWidth,vh:innerHeight, apps:[...${sh}.querySelectorAll('.pd-app')].map(x=>x.textContent.trim()+(x.classList.contains('soon')?'(占位)':''))};})()`);
  await c.shot(`${outDir}/sandbox-1-desktop.png`);
  // 便签：真实上传
  await c.eval(`${sh}.querySelector('[data-action="open-app"][data-app="notes"]').click()`); await sleep(600);
  await c.eval(`(()=>{const t=${sh}.querySelector('.pd-note-input'); t.value='十楼后让矛盾爆发（沙盒测试）'; ${sh}.querySelector('[data-action="notes:add"]').click();})()`);
  await sleep(2500);
  out.tagsAfterNote = await c.eval(`[...${sh}.querySelectorAll('.pd-tag,.pd-banner')].map(x=>x.textContent.trim())`);
  await c.shot(`${outDir}/sandbox-2-notes.png`);
  await c.eval(`${sh}.querySelector('[data-action="back"]').click()`); await sleep(400);
  // 小剧场：没有配置 API，预期是失败并把原因显示出来
  await c.eval(`${sh}.querySelector('[data-action="open-app"][data-app="theater"]').click()`); await sleep(600);
  await c.eval(`${sh}.querySelector('[data-action="theater:new"]').click()`); await sleep(500);
  await c.eval(`(()=>{const t=${sh}.querySelector('.pd-compose-input'); t.value='五年后，当年的同伴们在酒馆里看转播'; t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(300);
  await c.eval(`${sh}.querySelector('[data-action="theater:start"]').click()`);
  let th = null;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    th = await c.eval(`(()=>{const r=${sh}; return {writing:!!r.querySelector('.pd-th-card.writing'), err:r.querySelector('.pd-error-text')?.textContent||'', cards:r.querySelectorAll('button.pd-th-card').length};})()`);
    if (!th.writing) break;
  }
  out.theater = th;
  await c.shot(`${outDir}/sandbox-3-theater.png`);
  out.draftKept = await c.eval(`(()=>{${sh}.querySelector('[data-action="theater:edit-order"]')?.click(); return true;})()`);
  await sleep(500);
  out.draftText = await c.eval(`${sh}.querySelector('.pd-compose-input')?.value || ''`);
  await c.eval(`${sh}.querySelector('[data-action="back"]').click()`); await sleep(300);
  await c.eval(`${sh}.querySelector('[data-action="back"]').click()`); await sleep(300);
  // 下一步：同样预期失败
  await c.eval(`${sh}.querySelector('[data-action="open-app"][data-app="next"]').click()`); await sleep(600);
  await c.eval(`${sh}.querySelector('[data-action="next:ask"]').click()`);
  let nx = null;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    nx = await c.eval(`(()=>{const r=${sh}; return {thinking:!!r.querySelector('.pd-next-thinking'), err:r.querySelector('.pd-error-text')?.textContent||'', rounds:r.querySelectorAll('.pd-next-body').length};})()`);
    if (!nx.thinking) break;
  }
  out.next = nx;
  await c.shot(`${outDir}/sandbox-4-next.png`);
  out.after = await c.eval(snap);
  await c.eval(`${sh}.querySelector('[data-action="back"]').click()`); await sleep(300);
  await c.eval(`${sh}.querySelector('[data-action="close"]').click()`); await sleep(2500);
  // 刷新页面：便签要从真实的服务端文件读回来
  await c.eval(`indexedDB.deleteDatabase('sextant')`); await sleep(500);
  await boot(c);
  await c.eval(`(async()=>{const ctx=SillyTavern.getContext(); const i=ctx.characters.findIndex(x=>x.name==='沈砚'); await ctx.selectCharacterById(i);})()`);
  await sleep(4000);
  await c.eval(`document.getElementById('pd-toggle-btn').click()`); await sleep(1500);
  out.afterReload = await c.eval(`(()=>{const r=${sh}; return {widget:[...r.querySelectorAll('.pd-widget-list li')].map(x=>x.textContent.trim()), tags:[...r.querySelectorAll('.pd-tag,.pd-banner')].map(x=>x.textContent.trim())};})()`);
  await c.shot(`${outDir}/sandbox-5-after-reload.png`);
  out.logs = c.logs.filter(l => /Sextant|\[exception\]/.test(l)).slice(0, 20);
  c.close();
} catch (e) { out.fatal = String(e?.stack || e); }
finally { proc.kill('SIGKILL'); await sleep(300); }
fs.writeFileSync(`${outDir}/result.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
