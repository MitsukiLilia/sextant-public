// 沙盒酒馆里的真模型测试：只连 127.0.0.1:8011（空白数据目录），用里面那张虚构的测试卡和虚构的故事。
// 每一次真正发出去的请求都会先过一道闸：线路必须是指定的那一条，内容里不能出现闸词；不满足就拦下不发。
// 所有发出去的请求体和收到的回复都存到输出目录，供事后逐条看。
// 用法：node sandbox-real-model.mjs <输出目录> <预设名|Default> [只跑哪几项，逗号分隔：chat,theater,next,nexthint]
import { launch, connect } from './cdp.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
// 线路地址、模型名和闸词表只放在本机的 test/tavern-sandbox/local.json 里（那个目录不进版本库）。
// 格式：{ "line": "https://…/v1", "model": "…", "gate": ["不许出现在请求里的词", …] }
const LOCAL = JSON.parse(fs.readFileSync(`${ROOT}/test/tavern-sandbox/local.json`, 'utf8'));
if (!LOCAL.line || !LOCAL.model || !Array.isArray(LOCAL.gate) || !LOCAL.gate.length) { console.error('local.json 不完整，停止'); process.exit(1); }
const PORT = 8011;
const [outDir, presetName = 'Default', onlyArg = ''] = process.argv.slice(2);
if (!outDir) { console.error('用法：node sandbox-real-model.mjs <输出目录> <预设名> [项目]'); process.exit(1); }
const only = onlyArg ? onlyArg.split(',') : ['chat', 'theater', 'next', 'nexthint'];
fs.mkdirSync(outDir, { recursive: true });
const tag = presetName.replace(/[^\w一-鿿.-]+/g, '_');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const LINE = LOCAL.line;
const proc = await launch(9334);
const out = { preset: presetName, runs: {} };
const sh = `document.getElementById('pd-shadow-host').shadowRoot`;
try {
  await sleep(500);
  const c = await connect(9334);
  await c.viewport(412, 915, true);
  await c.goto(`http://127.0.0.1:${PORT}/`);
  for (let i = 0; i < 80; i++) { if (await c.eval("!!document.querySelector('#send_textarea') && !!window.SillyTavern && document.querySelector('#preloader')===null")) break; await sleep(500); }
  await sleep(2500);
  for (let i = 0; i < 6; i++) {
    const had = await c.eval(`(()=>{const d=[...document.querySelectorAll('dialog[open]')].at(-1); if(!d) return false; const b=d.querySelector('.popup-button-cancel')||d.querySelector('.popup-button-ok'); if(b) b.click(); else d.close(); return true;})()`);
    if (!had) break; await sleep(700);
  }
  if (await c.eval('location.origin') !== `http://127.0.0.1:${PORT}`) throw new Error('不是沙盒酒馆，停止');
  // 出口的闸：装在页面的 fetch 上，真正发往生成接口的每个请求都要过
  await c.eval(`(()=>{
    const real = window.fetch.bind(window); window.__sent = []; window.__blocked = [];
    const BAD = new RegExp(${JSON.stringify(LOCAL.gate.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'))}, 'i');
    window.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (/\\/api\\/backends\\/.*\\/generate/.test(url)) {
        const body = String(init.body || '');
        let j = {}; try { j = JSON.parse(body); } catch {}
        const why = BAD.test(body) ? '内容里有闸词' : (j.chat_completion_source !== 'custom' || j.custom_url !== ${JSON.stringify(LINE)}) ? '线路不是指定的那一条：' + j.chat_completion_source + ' ' + j.custom_url : '';
        if (why) { window.__blocked.push(why); throw new Error('出口检查没过，没有发送：' + why); }
        window.__sent.push(j);
        const res = await real(input, init);
        try { window.__recv = window.__recv || []; window.__recv.push(await res.clone().text()); } catch {}
        return res;
      }
      return real(input, init);
    };
  })()`);
  // 选预设（预设可能带着自己的线路设置，所以选完再把线路摆回来并核对）
  out.presetPick = await c.eval(`(()=>{const s=document.getElementById('settings_preset_openai'); const o=[...s.options].find(x=>x.textContent.trim()===${JSON.stringify(presetName)}); if(!o) return '找不到预设：'+[...s.options].map(x=>x.textContent.trim()).join(' / '); s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})); return 'ok';})()`);
  if (out.presetPick !== 'ok') throw new Error(out.presetPick);
  await sleep(2500);
  await c.eval(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));};
    const u=document.getElementById('oai_max_context_unlocked'); if(u && !u.checked){ u.checked=true; u.dispatchEvent(new Event('change',{bubbles:true})); } set('openai_max_context','1000000'); set('openai_max_tokens','65500'); set('chat_completion_source','custom'); set('custom_api_url_text',${JSON.stringify(LINE)}); set('custom_model_id',${JSON.stringify(LOCAL.model)});
    const st=document.getElementById('stream_toggle'); if(st && st.checked){ st.checked=false; st.dispatchEvent(new Event('input',{bubbles:true})); st.dispatchEvent(new Event('change',{bubbles:true})); }
  })()`);
  await sleep(800);
  await c.eval(`document.getElementById('api_button_openai').click()`);
  for (let i = 0; i < 30; i++) { await sleep(1000); if (await c.eval(`SillyTavern.getContext().onlineStatus !== 'no_connection'`)) break; }
  out.env = await c.eval(`(()=>{const ctx=SillyTavern.getContext(); const o=ctx.chatCompletionSettings; return {user:ctx.name1, mainApi:ctx.mainApi, online:ctx.onlineStatus, source:o.chat_completion_source, url:o.custom_url, model:o.custom_model, preset:o.preset_settings_openai, stream:o.stream_openai, ctxMax:o.openai_max_context, outMax:o.openai_max_tokens, ext:[...document.querySelectorAll('#pd-toggle-btn')].length};})()`);
  if (out.env.source !== 'custom' || out.env.url !== LINE || out.env.online === 'no_connection') throw new Error('线路没摆对，停止：' + JSON.stringify(out.env));
  await c.eval(`(async()=>{const ctx=SillyTavern.getContext(); const i=ctx.characters.findIndex(x=>x.name==='沈砚'); if(i<0) throw new Error('找不到测试卡'); await ctx.selectCharacterById(i);})()`);
  await sleep(4000);
  const snap = `(()=>{const ctx=SillyTavern.getContext(); return {chatId:ctx.getCurrentChatId(), len:ctx.chat.length, last:(ctx.chat.at(-1)?.mes||'').slice(-30), dom:document.querySelectorAll('#chat .mes').length};})()`;
  out.before = await c.eval(snap);
  if (out.before.len < 9) throw new Error('测试故事没读进来：' + JSON.stringify(out.before));
  await c.eval(`document.getElementById('pd-toggle-btn').click()`); await sleep(1200);
  const home = async () => { for (let i = 0; i < 4; i++) { if (await c.eval(`!!${sh}.querySelector('.pd-desk')`)) break; await c.eval(`${sh}.querySelector('[data-action="back"]')?.click()`); await sleep(350); } };
  const openApp = async id => { await home(); await c.eval(`${sh}.querySelector('[data-action="open-app"][data-app="${id}"]').click()`); await sleep(700); };
  const type = async (sel, v) => { await c.eval(`(()=>{const t=${sh}.querySelector(${JSON.stringify(sel)}); t.value=${JSON.stringify(v)}; t.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(250); };
  const waitGone = async (busySel, max = 240) => { const t0 = Date.now(); for (let i = 0; i < max; i++) { await sleep(1000); if (!(await c.eval(`!!${sh}.querySelector(${JSON.stringify(busySel)})`))) break; } return Math.round((Date.now() - t0) / 1000); };
  const errText = `(${sh}.querySelector('.pd-error-text')?.textContent || '')`;

  if (only.includes('chat')) {
    await openApp('chat');
    await c.eval(`(()=>{const r=${sh}; if(!r.querySelector('.pd-composer-input')){ (r.querySelector('[data-action="chat:new-topic"]'))?.click(); }})()`); await sleep(700);
    await type('.pd-composer-input', '先停一下。到现在埋了哪几条还没收的线？那把钥匙你觉得什么时候让林夏拿出来最好？另外，沈砚左手的伤是哪一年、怎么弄的，前面写过吗？');
    await c.eval(`${sh}.querySelector('[data-action="chat:send"]').click()`);
    const sec = await waitGone('.pd-wait');
    out.runs.chat = { sec, err: await c.eval(errText), codeBlocks: await c.eval(`${sh}.querySelectorAll('.pd-msg.bot .pd-code').length`) };
    await c.shot(`${outDir}/${tag}-chat.png`);
  }
  if (only.includes('theater')) {
    await openApp('theater');
    await c.eval(`${sh}.querySelector('[data-action="theater:new"]').click()`); await sleep(500);
    await type('.pd-compose-input', '想看月底转播那天晚上的酒馆。电视修好了，以前一起训练的人都来了，从一个第一次来这家店的客人的眼睛去看沈砚');
    await c.eval(`${sh}.querySelector('[data-action="theater:start"]').click()`);
    const sec = await waitGone('.pd-th-card.writing');
    out.runs.theater = { sec, err: await c.eval(errText), cards: await c.eval(`[...${sh}.querySelectorAll('button.pd-th-card')].map(x=>x.querySelector('.pd-th-title')?.textContent)`) };
    await c.shot(`${outDir}/${tag}-theater-list.png`);
    await c.eval(`${sh}.querySelector('button.pd-th-card')?.click()`); await sleep(700);
    await c.shot(`${outDir}/${tag}-theater-read.png`);
  }
  if (only.includes('route')) {
    // 排航线：出草稿 → 钉住 → 拍航线页。存下草稿解析出的段数和标题
    await openApp('route');
    await c.eval(`${sh}.querySelector('[data-action="route:plan"]').click()`);
    await sleep(500);
    const sec = await waitGone('.pd-route-thinking');
    const draft = await c.eval(`[...${sh}.querySelectorAll('.pd-route-list [data-stage], .pd-route-list li')].map(x=>x.textContent.replace(/\\s+/g,' ').trim().slice(0,60))`);
    await c.shot(`${outDir}/${tag}-route-draft.png`);
    await c.eval(`${sh}.querySelector('[data-action="route:pin"]')?.click()`); await sleep(900);
    await c.eval(`${sh}.querySelector('[data-action="close-dialog"], .pd-confirm [data-action$="pin"]')?.click()`); await sleep(500);
    out.runs.route = { sec, err: await c.eval(errText), draft, stages: await c.eval(`(()=>{const ctx=SillyTavern.getContext(); return null;})()`) };
    await c.shot(`${outDir}/${tag}-route.png`);
  }
  for (const [key, hint] of [['next', ''], ['nexthint', '想把后门那把锁的事往前推一步']]) {
    if (!only.includes(key)) continue;
    await openApp('next');
    await type('.pd-next-input', hint);
    await c.eval(`${sh}.querySelector('[data-action="next:ask"]').click()`);
    await sleep(500);
    const sec = await waitGone('.pd-next-thinking');
    out.runs[key] = { sec, err: await c.eval(errText), heads: await c.eval(`[...${sh}.querySelectorAll('.pd-next-body .pd-md-h')].map(x=>x.textContent)`), codeBlocks: await c.eval(`${sh}.querySelectorAll('.pd-next-body .pd-code').length`), pos: await c.eval(`${sh}.querySelector('.pd-next-pos')?.textContent || ''`) };
    await c.shot(`${outDir}/${tag}-${key}.png`);
  }
  out.after = await c.eval(snap);
  await home();
  await c.eval(`${sh}.querySelector('[data-action="close"]').click()`); await sleep(3000);
  out.blocked = await c.eval('window.__blocked');
  const sent = await c.eval('JSON.stringify(window.__sent)');
  fs.writeFileSync(`${outDir}/${tag}-sent.json`, sent);
  out.sentCount = JSON.parse(sent).length;
  fs.writeFileSync(`${outDir}/${tag}-recv.json`, await c.eval('JSON.stringify(window.__recv||[])'));
  // 存下来的数据（回复原文）直接从沙盒的数据目录拷一份
  const dir = `${ROOT}/test/tavern-sandbox/data/default-user/user/files`;
  const f = fs.readdirSync(dir).filter(n => /^sextant-.*\.json$/.test(n)).map(n => `${dir}/${n}`).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (f) fs.copyFileSync(f, `${outDir}/${tag}-data.json`);
  out.logs = c.logs.filter(l => /Sextant|\[exception\]/.test(l)).slice(0, 20);
  c.close();
} catch (e) { out.fatal = String(e?.stack || e); }
finally { proc.kill('SIGKILL'); await sleep(300); }
fs.writeFileSync(`${outDir}/${tag}-result.json`, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
