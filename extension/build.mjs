import { context, build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const watch = process.argv.includes("--watch");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
cpSync("static", "dist", { recursive: true });

const options = {
  entryPoints: {
    background: "src/background.ts",
    content: "src/content.ts",
    sidebar: "src/sidebar/main.tsx",
  },
  bundle: true,
  outdir: "dist",
  format: "iife",
  target: "firefox142",
  jsx: "automatic",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  define: {
    "process.env.NODE_ENV": JSON.stringify(watch ? "development" : "production"),
    // Where the free-trial Worker lives. Builds use the deployed one; `watch` uses a local `wrangler dev`.
    // Override either with MNEMO_WORKER_URL=https://…
    MNEMO_WORKER_URL: JSON.stringify(
      process.env.MNEMO_WORKER_URL || (watch ? "http://localhost:8787" : "https://mnemo-trial.tl-fbm1ff.workers.dev"),
    ),
  },
  logLevel: "info",
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
