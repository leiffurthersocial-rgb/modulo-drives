# Phase 0 — Environment check

Run `node scripts/check-network.ts` (Node >= 22.18, no dependencies). It exits 1
if any critical domain is unreachable.

## Result (2026-12-16, cloud dev container)

16 of 60 domains reachable. **Phase 0 is blocked:** the critical asset domains are not allowlisted.

| Status | Domains |
|---|---|
| Reachable | registry.npmjs.org, registry.yarnpkg.com, pypi.org, files.pythonhosted.org, github.com, api.github.com, raw.githubusercontent.com, codeload.github.com, objects.githubusercontent.com, uploads.github.com, vercel.com, api.vercel.com, vercel.com/docs, fonts.googleapis.com, fonts.gstatic.com, en.wikipedia.org |
| **Blocked, critical** | api.polyhaven.com, dl.polyhaven.org, cdn.polyhaven.com, ambientcg.com, acg-download.struffelproductions.com |
| Blocked, assets | polyhaven.com, docs.ambientcg.com, acg-media.struffelproductions.com, kenney.nl, quaternius.com, poly.pizza, api.poly.pizza, opengameart.org, sketchfab.com, api.sketchfab.com, media.sketchfab.com, freesound.org, cdn.freesound.org, fonts.google.com |
| Blocked, research | threejs.org, docs.pmnd.rs, r3f.docs.pmnd.rs, rapier.rs, gltf-transform.dev, github.khronos.org, www.khronos.org, developer.mozilla.org, web.dev, gpuweb.github.io, vitejs.dev, vite.dev, playwright.dev, vitest.dev, gamedeveloper.com, www.gamedeveloper.com, gdcvault.com, gafferongames.com |
| Blocked, other | cdn.jsdelivr.net, unpkg.com, esm.sh, download.blender.org, github-releases.githubusercontent.com, vercel.live, *.vercel.app |

## Tooling

| Tool | Status |
|---|---|
| node | v22.23.5 (LTS) |
| pnpm | 10.28.0 |
| git | 2.43.0 |
| gh | 2.89.0 |
| vercel | 69.2.0 (installed via npm) |
| gltf-transform | 4.5.1 (installed via npm) |
| ktx | v5.0 (built from KhronosGroup/KTX-Software source; v5 replaces `toktx` with `ktx create`, which gltf-transform uses) |
| blender | not installed (optional; download.blender.org is blocked) |

## Tokens

`GITHUB_TOKEN` is present in the environment. `VERCEL_TOKEN` is **not set**.
Tokens are read from the environment only and are never written to files or logs.
