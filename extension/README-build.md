# Building mnemo from source (for Mozilla add-on review)

Built on macOS 15.8 (arm64) with Node.js 24.18.0 and npm 11.16.0. Node: <https://nodejs.org/>.

```sh
npm ci
npm run build
```

The extension is then in `dist/`. Do not set `MNEMO_WORKER_URL`: the default is the address used in the submitted build.

`build.mjs` bundles `src/` with esbuild (no other code generation) and copies `static/`. Third-party code in the bundle
comes from the public npm registry, pinned in `package-lock.json`: `react`, `react-dom` and `@anthropic-ai/sdk`, plus
their dependencies.
