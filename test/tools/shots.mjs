// 截图：node shots.mjs [m0|m1|route|all]（默认 all）。
// m0 → docs/截图-M0（桌面、话题列表、对话、便签）；m1 → docs/截图-M1（桌面、小剧场列表、点单页、阅读页、下一步）；
// route → docs/截图-航线（桌面、航线空 / 有航线 / 草稿预览 / 提示条、下一步带航线）。
// 每组都拍 412×915 和 1440×2560 两个尺寸，并把各页正文宽度量出来存到 /tmp/measures.json。
import { launch, connect } from './cdp.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const which = process.argv[2] || 'all';
const SETS = {
  m0: { out: `${ROOT}/docs/截图-M0`, scenes: [['desktop', 'desktop'], ['topics', 'topics'], ['chat', 'chat'], ['notes', 'notes']] },
  m1: { out: `${ROOT}/docs/截图-M1`, scenes: [['desktop', 'desktop'], ['theater-list', 'theater-list'], ['theater-compose', 'theater-compose'], ['theater-read', 'theater-read'], ['next', 'next']] },
  route: { out: `${ROOT}/docs/截图-航线`, scenes: [['desktop', 'desktop'], ['route-empty', 'route-empty'], ['route', 'route'], ['route-draft', 'route-draft'], ['route-ask', 'route-ask'], ['next-route', 'next-route']] },
};
const run = which === 'all' ? ['m0', 'm1', 'route'] : [which];
for (const k of run) { if (!SETS[k]) { console.error('参数只能是 m0 / m1 / route / all'); process.exit(1); } fs.mkdirSync(SETS[k].out, { recursive: true }); }
const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
const proc = await launch(9333);
const measures = {};
try {
  await new Promise(r => setTimeout(r, 600));
  const c = await connect(9333);
  const sizes = [['412', 412, 915], ['1440x2560', 1440, 2560]];
  for (const [tag, w, h] of sizes) {
    await c.viewport(w, h);
    await c.goto('http://127.0.0.1:8765/test/harness.html?clean');
    for (let i = 0; i < 40; i++) { if (await c.eval('!!window.__suiteReady')) break; await new Promise(r => setTimeout(r, 250)); }
    await c.eval(`window.__scenes.seed()`);
    for (const k of run) {
      for (const [scene, file] of SETS[k].scenes) {
        await c.eval(`window.__scenes.show(${JSON.stringify(scene)})`);
        await new Promise(r => setTimeout(r, 350));
        measures[`${k}-${tag}-${scene}`] = await c.eval('JSON.stringify(window.__scenes.measure())');
        await c.shot(`${SETS[k].out}/${tag}-${file}.png`);
      }
    }
  }
  fs.writeFileSync('/tmp/measures.json', JSON.stringify(measures, null, 1));
  console.log(JSON.stringify(measures, null, 1));
  console.log(c.logs.filter(l => !l.startsWith('[log]') && !l.startsWith('[info]')).join('\n'));
  c.close();
} finally { proc.kill('SIGKILL'); server.kill('SIGKILL'); await new Promise(r=>setTimeout(r,300)); (await import('node:child_process')).execSync(`${ROOT}/test/tools/cleanup.sh`); }
