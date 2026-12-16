/**
 * Phase 0 network check.
 *
 * Sends one HEAD request (falling back to GET) to every domain the project
 * depends on and prints a table of which are reachable. Exits with code 1 if
 * any domain marked `critical` is unreachable.
 *
 * Runs on plain Node >= 22.18 with no dependencies:
 *   node scripts/check-network.ts
 *
 * Behind an HTTPS proxy, Node's fetch only honours HTTPS_PROXY when
 * NODE_USE_ENV_PROXY=1 is set; the script re-executes itself with that flag
 * when it detects a proxy, so the plain command above is enough.
 *
 * It never reads or prints tokens.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
if (proxy && process.env.NODE_USE_ENV_PROXY !== '1') {
  const r = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', NODE_NO_WARNINGS: '1' },
  });
  process.exit(r.status ?? 1);
}

type Group = 'packages' | 'github' | 'vercel' | 'assets' | 'audio-fonts' | 'docs';
interface Target {
  host: string;
  group: Group;
  critical?: boolean;
  /** URL to probe when the bare host is not meaningful (wildcards, paths). */
  url?: string;
  note?: string;
}

const T = (group: Group, hosts: string[], critical = false): Target[] =>
  hosts.map((host) => ({ host, group, critical }));

const TARGETS: Target[] = [
  ...T('packages', ['registry.npmjs.org'], true),
  ...T('packages', ['registry.yarnpkg.com', 'pypi.org', 'files.pythonhosted.org', 'cdn.jsdelivr.net', 'unpkg.com', 'esm.sh', 'download.blender.org']),
  ...T('github', ['github.com', 'api.github.com', 'raw.githubusercontent.com', 'codeload.github.com', 'objects.githubusercontent.com'], true),
  ...T('github', ['github-releases.githubusercontent.com', 'uploads.github.com']),
  ...T('vercel', ['vercel.com', 'api.vercel.com', 'vercel.live']),
  { host: '*.vercel.app', group: 'vercel', url: 'https://vercel.vercel.app/', note: 'probed via vercel.vercel.app' },
  ...T('assets', ['api.polyhaven.com', 'dl.polyhaven.org', 'cdn.polyhaven.com', 'ambientcg.com', 'acg-download.struffelproductions.com'], true),
  ...T('assets', ['polyhaven.com', 'docs.ambientcg.com', 'acg-media.struffelproductions.com', 'kenney.nl', 'quaternius.com', 'poly.pizza', 'api.poly.pizza', 'opengameart.org', 'sketchfab.com', 'api.sketchfab.com', 'media.sketchfab.com']),
  ...T('audio-fonts', ['freesound.org', 'cdn.freesound.org', 'fonts.google.com', 'fonts.googleapis.com', 'fonts.gstatic.com']),
  ...T('docs', ['threejs.org', 'docs.pmnd.rs', 'r3f.docs.pmnd.rs', 'rapier.rs', 'gltf-transform.dev', 'github.khronos.org', 'www.khronos.org', 'developer.mozilla.org', 'web.dev', 'gpuweb.github.io', 'vitejs.dev', 'vite.dev', 'playwright.dev', 'vitest.dev']),
  { host: 'vercel.com/docs', group: 'docs', url: 'https://vercel.com/docs' },
  ...T('docs', ['gamedeveloper.com', 'www.gamedeveloper.com', 'gdcvault.com', 'gafferongames.com', 'en.wikipedia.org']),
];

type Status = 'ok' | 'blocked' | 'error';
interface Result { t: Target; status: Status; code?: number; ms: number; detail: string }

const TIMEOUT_MS = 12_000;

function describe(err: unknown): { status: Status; detail: string } {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const msg = `${e?.cause?.code ?? ''} ${e?.cause?.message ?? e?.message ?? String(err)}`.trim();
  // The egress proxy refuses the CONNECT tunnel (403/407) for hosts that are not allowed.
  if (e?.name === 'TimeoutError' || /timeout/i.test(msg)) return { status: 'error', detail: 'timeout' };
  if (/\b40[37]\b|proxy|tunnel/i.test(msg)) return { status: 'blocked', detail: msg.slice(0, 70) };
  // undici reports a refused CONNECT tunnel as a bare "Request was cancelled".
  if (proxy && /cancel/i.test(msg)) return { status: 'blocked', detail: 'proxy refused CONNECT (host not allowlisted)' };
  return { status: 'error', detail: msg.slice(0, 70) };
}

async function probe(t: Target): Promise<Result> {
  const url = t.url ?? `https://${t.host}/`;
  const start = performance.now();
  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const res = await fetch(url, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'user-agent': 'modulo-drives-netcheck/1.0' },
      });
      await res.body?.cancel();
      // Some servers reject HEAD; retry once with GET.
      if (method === 'HEAD' && (res.status === 405 || res.status === 501)) continue;
      // Any HTTP answer from the site itself means the domain is reachable.
      return { t, status: 'ok', code: res.status, ms: Math.round(performance.now() - start), detail: t.note ?? '' };
    } catch (err) {
      const d = describe(err);
      return { t, ...d, ms: Math.round(performance.now() - start) };
    }
  }
  return { t, status: 'error', ms: Math.round(performance.now() - start), detail: 'no response' };
}

async function pool<I, O>(items: I[], n: number, fn: (i: I) => Promise<O>): Promise<O[]> {
  const out: O[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

const results = await pool(TARGETS, 8, probe);

const icon: Record<Status, string> = { ok: 'OK     ', blocked: 'BLOCKED', error: 'ERROR  ' };
const w = Math.max(...results.map((r) => r.t.host.length));
console.log(`${'domain'.padEnd(w)}  group        crit  status   http  ms     detail`);
console.log('-'.repeat(w + 60));
for (const r of results) {
  console.log(
    [
      r.t.host.padEnd(w),
      r.t.group.padEnd(11),
      (r.t.critical ? 'yes' : '').padEnd(4),
      icon[r.status],
      String(r.code ?? '-').padEnd(4),
      String(r.ms).padEnd(6),
      r.detail,
    ].join('  '),
  );
}

const ok = results.filter((r) => r.status === 'ok').length;
const badCritical = results.filter((r) => r.t.critical && r.status !== 'ok');
console.log(`\n${ok}/${results.length} reachable.`);
if (badCritical.length) {
  console.log('\nCRITICAL domains unreachable — add these to the environment allowlist:');
  for (const r of badCritical) console.log(`  ${r.t.host}`);
  process.exit(1);
}
