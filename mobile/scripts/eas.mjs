#!/usr/bin/env node
/**
 * Runs eas-cli with this folder as the upload root. The app lives inside the 2ndmonitor repo, and
 * without these variables EAS archives the whole git repository (desktop app source included)
 * instead of just mobile/. .easignore then keeps local data and build output out.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync("npx", ["eas-cli@latest", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, EAS_NO_VCS: "1", EAS_PROJECT_ROOT: root },
});
process.exit(result.status ?? 1);
