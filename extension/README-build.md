# Building mnemo from source (for Mozilla add-on review)

Requirements: Node.js 20+ and npm.

```sh
npm ci
MNEMO_WORKER_URL=https://<trial-worker-host> node build.mjs
```

The extension is then in `dist/`. `build.mjs` bundles `src/` with esbuild (no other code generation) and copies `static/`.
Third-party code in the bundle comes from npm: `react`, `react-dom` and `@anthropic-ai/sdk`.
