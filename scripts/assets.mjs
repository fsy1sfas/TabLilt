import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat, readFile, rename, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { setGlobalProxyFromEnv } from 'node:http';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('assets.lock.json', import.meta.url), 'utf8'));
export const variant = process.argv.includes('--lite') ? 'zh' : 'bilingual';
export const models = resolve(root, '.work/models');
export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export async function verified(path, entry) {
  try {
    return (await stat(path)).size === entry.bytes && (await hashFile(path)) === entry.sha256;
  } catch {
    return false;
  }
}
export function entries() {
  return manifest.filter((f) => f.name.startsWith(variant + '/') || f.name.startsWith('shared/'));
}
export async function prepare(allowDownload = true) {
  if (allowDownload && (process.env.HTTPS_PROXY || process.env.https_proxy))
    setGlobalProxyFromEnv();
  const files = entries();
  for (const entry of files) {
    const path = resolve(models, entry.name);
    if (await verified(path, entry)) continue;
    if (!allowDownload)
      throw Error('Missing or invalid offline asset ' + entry.name + '. Run npm run assets first.');
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.part-' + process.pid;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        console.log('Fetching ' + entry.name + ' (' + (entry.bytes / 1e6).toFixed(1) + ' MB)…');
        const result = await fetch(entry.url, {
          signal: AbortSignal.timeout(300_000),
          headers: { 'user-agent': 'TabLilt source build' },
        });
        if (!result.ok || !result.body) throw Error('HTTP ' + result.status);
        await pipeline(result.body, createWriteStream(tmp, { flags: 'wx' }));
        if (!(await verified(tmp, entry)))
          throw Error('Downloaded data failed SHA-256 validation.');
        await rename(tmp, path);
        break;
      } catch (e) {
        await rm(tmp, { force: true });
        if (attempt === 2) throw new Error(entry.name + ': ' + e.message);
        await new Promise((r) => setTimeout(r, 750 * 2 ** attempt));
      }
    }
  }
  return files;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = await prepare();
  console.log(files.length + ' offline files verified · ' + variant);
}
