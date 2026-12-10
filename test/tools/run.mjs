import { launch, connect } from './cdp.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const only = process.argv[2];
const server = spawn('python3', ['-m', 'http.server', '8765', '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
const proc = await launch(9333);
try {
  await new Promise(r => setTimeout(r, 600));
  const c = await connect(9333);
  await c.viewport(1280, 900); await c.enableRealClick();
  await c.goto('http://127.0.0.1:8765/test/harness.html');
  for (let i = 0; i < 40; i++) { if (await c.eval('!!window.__suiteReady')) break; await new Promise(r => setTimeout(r, 250)); }
  const res = await c.eval(`window.runSuite(${only ? JSON.stringify(only) : ''})`);
  for (const r of res) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.n + '. ' + r.title + (r.detail ? '\n     ' + r.detail : ''));
  console.log('--- console ---'); console.log(c.logs.filter(l => !l.startsWith('[log]')).slice(0, 30).join('\n'));
  c.close();
} finally { proc.kill('SIGKILL'); server.kill('SIGKILL'); await new Promise(r=>setTimeout(r,300)); (await import('node:child_process')).execSync(`${ROOT}/test/tools/cleanup.sh`); }
