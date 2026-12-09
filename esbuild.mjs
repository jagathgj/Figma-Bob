import { build } from "esbuild";

await build({
  entryPoints: ["src/extension/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode", "bufferutil", "utf-8-validate"],
  sourcemap: false,
  minify: false,
  logLevel: "info",
});
