import { defineConfig } from "tsup";

export default defineConfig([
  {
    name: "lib",
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node20",
    dts: true,
    clean: false,
    sourcemap: true,
  },
  {
    name: "cli",
    entry: ["src/cli.ts"],
    format: ["esm"],
    target: "node20",
    banner: { js: "#!/usr/bin/env node" },
    clean: false,
    sourcemap: true,
  },
  {
    name: "db-tap",
    entry: { "db-tap": "src/db/index.ts" },
    format: ["esm"],
    target: "node20",
    dts: true,
    clean: false,
    sourcemap: true,
  },
  {
    name: "db-tap-preload",
    entry: { "db-tap-preload": "src/db/preload.ts" },
    format: ["esm"],
    target: "node20",
    dts: false,
    clean: false,
    sourcemap: true,
  },
]);
