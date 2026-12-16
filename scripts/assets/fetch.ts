/**
 * Downloads every asset listed in assets/manifest.json (and nothing else) into
 * assets/raw/<id>/. Uses only official APIs:
 *   - Poly Haven: https://api.polyhaven.com/files/{id} (md5-verified)
 *   - ambientCG:  https://ambientcg.com/api/v3/assets?id=…&include=downloads
 * Rejects any licence that is not CC0 or CC-BY. Idempotent: skips files that exist
 * with the right size/md5.
 *
 *   pnpm assets:fetch            # all
 *   pnpm assets:fetch asphalt    # one id
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Open } from 'unzipper';
import { ROOT, loadManifest, type ManifestAsset } from './manifest.ts';

const manifest = loadManifest();
const UA = manifest.userAgent;
const RAW = join(ROOT, 'assets/raw');
const ALLOWED_LICENCES = /^(CC0-1\.0|CC-BY-[34]\.0)$/;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return (await res.json()) as T;
}

async function download(url: string, dest: string, expect?: { size?: number; md5?: string }): Promise<void> {
  if (existsSync(dest)) {
    const buf = readFileSync(dest);
    const okSize = !expect?.size || buf.length === expect.size;
    const okMd5 = !expect?.md5 || createHash('md5').update(buf).digest('hex') === expect.md5;
    if (okSize && okMd5) return;
  }
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (expect?.md5) {
    const md5 = createHash('md5').update(buf).digest('hex');
    if (md5 !== expect.md5) throw new Error(`md5 mismatch for ${url}`);
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  console.log(`  ↓ ${url.split('/').pop()} (${(buf.length / 1e6).toFixed(2)} MB)`);
}

interface PHFile { url: string; size: number; md5: string; include?: Record<string, PHFile> }
type PHFiles = Record<string, Record<string, Record<string, PHFile>>>;

async function fetchPolyHaven(a: ManifestAsset, dir: string): Promise<Record<string, string>> {
  const info = await getJson<{ authors: Record<string, string> }>(`https://api.polyhaven.com/info/${a.sourceId}`);
  const files = await getJson<PHFiles>(`https://api.polyhaven.com/files/${a.sourceId}`);
  const out: Record<string, string> = {};
  if (a.type === 'hdri') {
    const f = files.hdri?.[a.resolution]?.hdr;
    if (!f) throw new Error(`no hdr ${a.resolution} for ${a.sourceId}`);
    const dest = join(dir, `${a.id}.hdr`);
    await download(f.url, dest, f);
    out.hdr = dest;
  } else if (a.type === 'texture') {
    for (const map of a.maps ?? []) {
      const f = files[map]?.[a.resolution]?.jpg;
      if (!f) throw new Error(`no ${map} ${a.resolution} jpg for ${a.sourceId}`);
      const dest = join(dir, `${map}.jpg`);
      await download(f.url, dest, f);
      out[map] = dest;
    }
  } else if (a.type === 'model') {
    const g = files.gltf?.[a.resolution]?.gltf;
    if (!g) throw new Error(`no gltf ${a.resolution} for ${a.sourceId}`);
    const dest = join(dir, `${a.sourceId}.gltf`);
    await download(g.url, dest, g);
    for (const [rel, f] of Object.entries(g.include ?? {})) await download(f.url, join(dir, rel), f);
    out.gltf = dest;
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ source: 'polyhaven', authors: info.authors }, null, 2));
  return out;
}

async function fetchAmbientCG(a: ManifestAsset, dir: string): Promise<Record<string, string>> {
  const q = await getJson<{ assets: { id: string; downloads: { attributes: string; url: string; size: number }[] }[] }>(
    `https://ambientcg.com/api/v3/assets?id=${encodeURIComponent(a.sourceId)}&include=downloads`,
  );
  const dl = q.assets[0]?.downloads.find((d) => d.attributes === a.resolution);
  if (!dl) throw new Error(`no ${a.resolution} download for ${a.sourceId}`);
  const zip = join(dir, `${a.sourceId}_${a.resolution}.zip`);
  await download(dl.url, zip, { size: dl.size });
  const archive = await Open.file(zip);
  const out: Record<string, string> = {};
  for (const entry of archive.files) {
    const m = /_(Color|NormalGL|Roughness|AmbientOcclusion|Metalness|Displacement|Opacity|Emission)\.(jpg|png)$/.exec(entry.path);
    if (!m || entry.path.includes('/')) continue;
    const dest = join(dir, `${m[1]}.${m[2]}`);
    if (!existsSync(dest)) writeFileSync(dest, await entry.buffer());
    out[m[1]!] = dest;
  }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ source: 'ambientcg', authors: { ambientCG: 'All' } }, null, 2));
  return out;
}

const only = process.argv.slice(2);
let failed = 0;
for (const a of manifest.assets) {
  if (only.length && !only.includes(a.id)) continue;
  if (!ALLOWED_LICENCES.test(a.licence)) {
    console.error(`✗ ${a.id}: licence "${a.licence}" rejected (CC0/CC-BY only)`);
    failed++;
    continue;
  }
  if (a.licence.startsWith('CC-BY') && !a.author) {
    console.error(`✗ ${a.id}: CC-BY asset without author attribution`);
    failed++;
    continue;
  }
  console.log(`• ${a.id} ← ${a.source}:${a.sourceId} (${a.resolution})`);
  const dir = join(RAW, a.id);
  mkdirSync(dir, { recursive: true });
  try {
    if (a.source === 'polyhaven') await fetchPolyHaven(a, dir);
    else if (a.source === 'ambientcg') await fetchAmbientCG(a, dir);
    else throw new Error(`unsupported source ${a.source}`);
  } catch (err) {
    console.error(`✗ ${a.id}: ${(err as Error).message}`);
    failed++;
  }
}
if (failed) process.exit(1);
console.log('done.');
