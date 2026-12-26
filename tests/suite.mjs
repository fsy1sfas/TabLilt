import { spawn } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const voice = process.argv.includes('--voice');
if (voice) {
  await access(resolve(process.env.SPEECH_FIXTURES || '.work/qa/speech', 'zh-0-1-001.wav')).catch(
    () => {
      throw Error('Generate local WAV fixtures using tests/synth.ps1 first. See docs/TESTING.md.');
    },
  );
}
const cases = voice
  ? ['trial', 'single-voice', 'voice-call', 'interrupt', 'toolbar']
  : [
      'browser',
      'auth-restart',
      'page',
      'controls',
      'media',
      'preferences',
      'privacy-ui',
      'privacy-dpi',
      'model-actions',
    ];
const summary = [];
const output = resolve('.work/reports');
await mkdir(output, { recursive: true });
for (const name of cases) {
  const started = Date.now();
  const status = await new Promise((done, reject) => {
    const child = spawn(process.execPath, [resolve('tests', name + '.mjs')], {
      stdio: 'inherit',
      shell: false,
      windowsHide: true,
      timeout: 180000,
    });
    child.once('error', reject);
    child.once('close', (code) => done(code ?? 1));
  });
  summary.push({ name, ms: Date.now() - started, passed: status === 0 });
  const browser = process.env.BROWSER_PATH?.toLowerCase().includes('msedge') ? 'edge' : 'chromium';
  await writeFile(
    resolve(output, 'suite-' + browser + '-' + (voice ? 'voice' : 'features') + '.json'),
    JSON.stringify(summary, null, 2) + '\n',
  );
  if (status !== 0) throw Error('Browser test failed: ' + name);
}
console.log(summary.length, 'isolated browser tests passed.');
