#!/usr/bin/env node
// Check what motion-showreel needs: Node 20+, ffmpeg/ffprobe (+ filters), Playwright, a headless browser, WebGL.
//   node check-env.mjs [project-dir]
import { execFileSync } from 'node:child_process';
import { mediaTools } from './lib/ffmpeg.mjs';
import { loadChromium, launch, warnSoftwareGL } from './lib/browser.mjs';

let ok = true;
const line = (good, name, fix = '') => { ok &&= good; console.log(`[${good ? 'ok' : 'missing'}] ${name}${good || !fix ? '' : '  →  ' + fix}`); };
const has = (bin, a = ['-version']) => { try { return execFileSync(bin, a, { timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return null; } };

line(+process.versions.node.split('.')[0] >= 20, `node ${process.versions.node} (need 20+)`, 'install Node 20+');
let tools;
try { tools = mediaTools(); }
catch (error) { line(false, 'FFmpeg / FFprobe', error.message); }
if (tools) {
  for (const [name, file] of Object.entries(tools)) {
    const version = has(file);
    line(version?.startsWith(name + ' version ') === true, name + ' · ' + file, '请检查程序版本及执行权限');
  }
  const filters = has(tools.ffmpeg, ['-hide_banner', '-filters']) || '';
  for (const f of ['tmix', 'loudnorm', 'ebur128', 'showspectrumpic', 'freezedetect', 'chromakey']) if (!filters.includes(` ${f} `)) console.log(`[warn] ffmpeg lacks the ${f} filter (a fuller ffmpeg build is recommended)`);
  if (!filters.includes(' drawtext ')) console.log('[info] ffmpeg has no drawtext: contact sheets will have no timestamps (harmless)');
}

const chromium = await loadChromium(process.argv[2]).catch(() => null);
if (chromium) {
  const browser = await launch(chromium);
  const page = await browser.newPage();
  const gl = await warnSoftwareGL(page);
  console.log(`[ok] headless browser ${browser.version()} · WebGL renderer: ${gl}`);
  await browser.close();
}
import { findTone } from './lib/tone-render.mjs';
const toneOk = findTone(process.argv[2]);
console.log(`[${toneOk ? 'ok' : 'optional'}] tone.js (tier-2 audio)${toneOk ? '' : '  →  sh setup.sh'}`);
console.log(`[${has('python3', ['-c', 'import librosa']) !== null ? 'ok' : 'optional'}] librosa (more robust beat tracking for user tracks)`);
console.log(ok ? '\nready' : '\nsome tools are missing (see above)');
process.exit(ok ? 0 : 1);
