/**
 * Converts raw assets (assets/raw/<id>) into optimised, content-hashed runtime
 * files in public/assets/ and writes src/generated/assets.json.
 *
 *  - textures → KTX2 (ETC1S/BasisLZ for colour + ORM, UASTC+zstd for normals), mipmapped,
 *    power-of-two, ≤ 2048 (≤ 1024 for non-road)
 *  - ambientCG AO/Roughness/Metalness → packed ORM (R=AO, G=rough, B=metal)
 *  - HDRIs → copied .hdr
 *  - models → GLB: dedup/weld/simplify to maxTris, meshopt, KTX2 textures; plus LOD1 (30 %)
 *
 * Enforces budgets and exits non-zero on violation.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { ROOT, loadManifest, type ManifestAsset } from './manifest.ts';

const RAW = join(ROOT, 'assets/raw');
const OUT = join(ROOT, 'public/assets');
const GEN = join(ROOT, 'src/generated');
const TMP = join(tmpdir(), 'modulo-assets');

const BUDGET = {
  textureMaxSize: 2048,
  heroOrRoadMaxSize: 4096,
  modelMaxTris: 150_000,
  packMB: { core: 12, costa: 12, neon: 12 } as Record<string, number>,
  initialMB: 25,
};

const hash = (buf: Buffer) => createHash('sha256').update(buf).digest('hex').slice(0, 10);

function emit(id: string, suffix: string, ext: string, buf: Buffer): string {
  const name = `${id}${suffix ? '.' + suffix : ''}.${hash(buf)}.${ext}`;
  writeFileSync(join(OUT, name), buf);
  return `/assets/${name}`;
}

type Kind = 'color' | 'normal' | 'data';

async function toKtx2(input: Buffer, kind: Kind, maxSize: number, rdo = 6): Promise<Buffer> {
  mkdirSync(TMP, { recursive: true });
  const meta = await sharp(input).metadata();
  const size = Math.min(kind === 'normal' ? Math.min(maxSize, 1024) : maxSize, 2 ** Math.floor(Math.log2(Math.max(meta.width ?? 1, meta.height ?? 1))));
  const png = join(TMP, `in-${process.pid}-${Math.random().toString(36).slice(2)}.png`);
  const ktx = png.replace(/\.png$/, '.ktx2');
  await sharp(input).removeAlpha().resize(size, size, { fit: 'fill' }).png().toFile(png);
  const args =
    kind === 'normal'
      ? ['create', '--format', 'R8G8B8_UNORM', '--assign-tf', 'linear', '--encode', 'uastc', '--uastc-quality', '2', '--uastc-rdo', '--uastc-rdo-l', String(rdo), '--zstd', '18', '--generate-mipmap', png, ktx]
      : kind === 'data'
        ? ['create', '--format', 'R8G8B8_UNORM', '--assign-tf', 'linear', '--encode', 'basis-lz', '--clevel', '2', '--qlevel', '160', '--generate-mipmap', png, ktx]
        : ['create', '--format', 'R8G8B8_SRGB', '--encode', 'basis-lz', '--clevel', '2', '--qlevel', '128', '--generate-mipmap', png, ktx];
  execFileSync('ktx', args, { stdio: 'pipe' });
  const out = readFileSync(ktx);
  rmSync(png);
  rmSync(ktx);
  return out;
}

async function packOrm(dir: string): Promise<Buffer> {
  const f = (n: string) => join(dir, `${n}.jpg`);
  const rough = sharp(f('Roughness'));
  const { width = 1024, height = 1024 } = await rough.metadata();
  const chan = async (n: string, fallback: number) =>
    existsSync(f(n))
      ? sharp(f(n)).resize(width, height).greyscale().raw().toBuffer()
      : Buffer.alloc(width * height, fallback);
  const [ao, r, m] = await Promise.all([chan('AmbientOcclusion', 255), chan('Roughness', 200), chan('Metalness', 0)]);
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = ao[i]!;
    rgb[i * 3 + 1] = r[i]!;
    rgb[i * 3 + 2] = m[i]!;
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

async function processTexture(a: ManifestAsset): Promise<Record<string, string>> {
  const dir = join(RAW, a.id);
  const max = a.id === 'asphalt' ? BUDGET.textureMaxSize : 1024;
  const out: Record<string, string> = {};
  if (a.source === 'polyhaven') {
    out.color = emit(a.id, 'color', 'ktx2', await toKtx2(readFileSync(join(dir, 'Diffuse.jpg')), 'color', max));
    out.normal = emit(a.id, 'normal', 'ktx2', await toKtx2(readFileSync(join(dir, 'nor_gl.jpg')), 'normal', max, a.id === 'asphalt' ? 2 : 6));
    out.orm = emit(a.id, 'orm', 'ktx2', await toKtx2(readFileSync(join(dir, 'arm.jpg')), 'data', max));
  } else {
    out.color = emit(a.id, 'color', 'ktx2', await toKtx2(readFileSync(join(dir, 'Color.jpg')), 'color', max));
    out.normal = emit(a.id, 'normal', 'ktx2', await toKtx2(readFileSync(join(dir, 'NormalGL.jpg')), 'normal', max));
    out.orm = emit(a.id, 'orm', 'ktx2', await toKtx2(await packOrm(dir), 'data', max));
    if (existsSync(join(dir, 'Emission.jpg')))
      out.emissive = emit(a.id, 'emissive', 'ktx2', await toKtx2(readFileSync(join(dir, 'Emission.jpg')), 'color', max));
  }
  return out;
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

async function stripTextures(path: string): Promise<void> {
  await MeshoptEncoder.ready;
  const doc = await io.read(path);
  for (const t of doc.getRoot().listTextures()) t.dispose();
  await io.write(path, doc);
}

async function countTris(path: string): Promise<number> {
  await MeshoptDecoder.ready;
  const doc = await io.read(path);
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives()) tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')!.getCount()) / 3;
  return Math.round(tris);
}

function gltfOptimize(src: string, dst: string, ratio: number, texSize: number): void {
  execFileSync(
    'gltf-transform',
    [
      'optimize', src, dst,
      '--compress', 'meshopt',
      '--texture-compress', 'false',
      '--texture-size', String(texSize),
      '--simplify', 'true',
      '--simplify-ratio', ratio.toFixed(4),
      '--simplify-error', '0.01',
      '--flatten', 'true',
      '--join', 'true',
    ],
    { stdio: 'pipe' },
  );
}

/** Final GPU texture compression: ETC1S for colour/data, fast UASTC for normals. */
function gltfKtx2(path: string): void {
  const tmp = path.replace(/\.glb$/, '.etc1s.glb');
  execFileSync('gltf-transform', ['etc1s', path, tmp, '--quality', '160'], { stdio: 'pipe' });
  execFileSync('cp', [tmp, path]);
  rmSync(tmp);
}

async function processModel(a: ManifestAsset): Promise<Record<string, string | number>> {
  const dir = join(RAW, a.id);
  const src = join(dir, readdirSync(dir).find((f) => f.endsWith('.gltf'))!);
  mkdirSync(TMP, { recursive: true });
  const srcTris = await countTris(src);
  const target = Math.min(a.maxTris ?? 20_000, BUDGET.modelMaxTris);
  const out: Record<string, string | number> = {};
  // meshopt simplify works on vertex ratio; iterate once to land near the triangle target.
  let ratio = Math.min(1, target / srcTris);
  const lod0 = join(TMP, `${a.id}-lod0.glb`);
  for (let i = 0; i < 3; i++) {
    gltfOptimize(src, lod0, ratio, 512);
    const tris = await countTris(lod0);
    if (tris <= target * 1.1) break;
    ratio *= (target / tris) * 0.95;
  }
  const lod1 = join(TMP, `${a.id}-lod1.glb`);
  gltfOptimize(src, lod1, ratio * 0.3, 512);
  gltfKtx2(lod0);
  await stripTextures(lod1); // LOD1 is geometry-only; runtime reuses LOD0 materials
  out.lod0 = emit(a.id, 'lod0', 'glb', readFileSync(lod0));
  out.lod1 = emit(a.id, 'lod1', 'glb', readFileSync(lod1));
  out.tris = await countTris(lod0);
  out.trisLod1 = await countTris(lod1);
  console.log(`  ${a.id}: ${srcTris} → ${out.tris} / ${out.trisLod1} tris`);
  if ((out.tris as number) > BUDGET.modelMaxTris) throw new Error(`${a.id} over tri budget`);
  return out;
}

// ---------------------------------------------------------------------------
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(GEN, { recursive: true });

const manifest = loadManifest();
const result: Record<string, { type: string; pack: string; files: Record<string, string | number> }> = {};
const packBytes: Record<string, number> = {};
let failed = false;

for (const a of manifest.assets) {
  if (!existsSync(join(RAW, a.id))) {
    console.error(`✗ ${a.id}: not fetched (run pnpm assets:fetch)`);
    failed = true;
    continue;
  }
  console.log(`• ${a.id} (${a.type})`);
  try {
    let files: Record<string, string | number>;
    if (a.type === 'hdri') files = { hdr: emit(a.id, '', 'hdr', readFileSync(join(RAW, a.id, `${a.id}.hdr`))) };
    else if (a.type === 'texture') files = await processTexture(a);
    else if (a.type === 'model') files = await processModel(a);
    else throw new Error(`unsupported type ${a.type}`);
    result[a.id] = { type: a.type, pack: a.pack, files };
    for (const v of Object.values(files))
      if (typeof v === 'string') packBytes[a.pack] = (packBytes[a.pack] ?? 0) + statSync(join(ROOT, 'public', v)).size;
  } catch (err) {
    console.error(`✗ ${a.id}: ${(err as Error).message}`);
    failed = true;
  }
}

writeFileSync(join(GEN, 'assets.json'), JSON.stringify(result, null, 2) + '\n');

console.log('\nPack sizes:');
for (const [pack, bytes] of Object.entries(packBytes)) {
  const mb = bytes / 1e6;
  const limit = BUDGET.packMB[pack] ?? 12;
  console.log(`  ${pack.padEnd(6)} ${mb.toFixed(2)} MB (budget ${limit} MB)${mb > limit ? '  ✗ OVER' : ''}`);
  if (mb > limit) failed = true;
}
const initial = (packBytes.core ?? 0) / 1e6 + Math.max(packBytes.costa ?? 0, packBytes.neon ?? 0) / 1e6;
console.log(`  initial (core + largest track pack): ${initial.toFixed(2)} MB (budget ${BUDGET.initialMB} MB)`);
if (initial > BUDGET.initialMB) failed = true;
if (failed) process.exit(1);
