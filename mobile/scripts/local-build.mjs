#!/usr/bin/env node
/**
 * Free mobile builds: runs `eas build --local` on the Mac mini instead of Expo's build servers, so
 * builds don't count against the EAS plan's build quota. Signing still uses the credentials EAS
 * already stores for the app, and `eas submit` (not quota-limited) uploads the result.
 *
 * Builds on the Mac take turns in a queue and report progress to ~/builds/.jobs/<job>.json, which
 * Homeboard serves at /api/builds (Grid Remote shows it on Pulse). The full log of each app's
 * latest build is ~/builds/<slug>/last-<platform>.log.
 *
 * Generic: copy this file into any Expo app's scripts/ folder. It reads only app.json (slug, name),
 * eas.json (Android build type) and .easignore (what not to upload).
 *
 *   node scripts/local-build.mjs build  <ios|android> [--profile production] [--host macmini]
 *   node scripts/local-build.mjs submit <ios|android> [--path build/ios/x.ipa]  # newest by default
 *   node scripts/local-build.mjs ship   <ios|android> [--profile production]    # build, then submit
 *
 * Mac setup (one time): Xcode, `brew install cocoapods fastlane`, `npx eas-cli login`, and Apple's
 * WWDR G3 intermediate certificate in the login keychain (signing fails without it).
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

// ---------------------------------------------------------------- progress and queue (pure)

/**
 * Typical seconds per step, used until this app has a finished build to learn from.
 * Xcode (RUN_FASTLANE) dominates iOS; Gradle (RUN_GRADLEW) dominates Android.
 */
export const DEFAULT_SECONDS = {
  NPM_CI: 40,
  INSTALL_DEPENDENCIES: 60,
  RUN_EXPO_DOCTOR: 10,
  PREBUILD: 20,
  INSTALL_PODS: 90,
  EAGER_BUNDLE: 40,
  RUN_FASTLANE: 600,
  RUN_GRADLEW: 600,
};
const OTHER_STEP = 3; // seconds for any step not listed

const LABELS = {
  NPM_CI: "Installing packages",
  INSTALL_DEPENDENCIES: "Installing dependencies",
  PREPARE_CREDENTIALS: "Preparing signing",
  INSTALL_PODS: "Installing pods",
  EAGER_BUNDLE: "Bundling JavaScript",
  RUN_FASTLANE: "Building with Xcode",
  RUN_GRADLEW: "Building with Gradle",
};

/** "INSTALL_PODS" reads as "Installing pods"; unknown steps as "Read app config". */
export const stepLabel = (step) =>
  !step ? "" : LABELS[step] ?? step.charAt(0) + step.slice(1).toLowerCase().replace(/_/g, " ");

/**
 * 0..1 progress. `done` maps finished steps to their seconds, `current` is the running step and
 * `elapsed` its seconds so far, `expected` maps steps to typical seconds. A step never counts for
 * more than its expected time until it finishes, so the bar slows rather than overshoots.
 */
export function progressFor({ done, current, elapsed, expected }) {
  const steps = new Set([...Object.keys(expected), ...Object.keys(done), ...(current ? [current] : [])]);
  const typical = (s) => expected[s] ?? OTHER_STEP;
  let total = 0;
  let complete = 0;
  for (const s of steps) {
    total += typical(s);
    if (s in done) complete += typical(s);
    else if (s === current) complete += Math.min(elapsed, typical(s) * 0.95);
  }
  return total ? Math.min(0.99, complete / total) : 0;
}

/** Waiting jobs in turn order (oldest first), skipping ones whose process has gone. */
export function queueOrder(jobs, alive) {
  return jobs
    .filter((j) => j.state === "queued" && alive(j.pid))
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id));
}

const STEP_LINE = /^\[([A-Z][A-Z0-9_]+)\]/;
export const stepIn = (line) => STEP_LINE.exec(line)?.[1] ?? null;

// ---------------------------------------------------------------- dev box side

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, platform, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
};
const host = opt("host", process.env.MOBILE_BUILD_HOST || "macmini");
const profile = opt("profile", "production");

const readJson = (f) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
const appJson = () => readJson("app.json").expo ?? {};
const slug = () => appJson().slug ?? path.basename(root);
const eas = () => (fs.existsSync(path.join(root, "eas.json")) ? readJson("eas.json") : {});
const outDir = () => path.join(root, "build", platform ?? "");

function artifactExt() {
  if (platform === "ios") return ".ipa";
  const type = eas().build?.[profile]?.android?.buildType;
  return type === "apk" ? ".apk" : ".aab"; // EAS default for Android is an app bundle
}

// Non-interactive SSH on the Mac has a bare PATH, CocoaPods needs a UTF-8 locale, and the
// Homebrew JDK and Android SDK live in fixed places.
const remoteEnv = [
  "export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH",
  "LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8",
  "JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home",
  "ANDROID_HOME=/opt/homebrew/share/android-commandlinetools;",
].join(" ");

const preflight = {
  ios:
    `xcodebuild -version >/dev/null 2>&1 || { echo "Xcode is not installed or not selected on the Mac."; exit 1; }; ` +
    `command -v pod >/dev/null && command -v fastlane >/dev/null || { echo "On the Mac: brew install cocoapods fastlane"; exit 1; }`,
  android:
    `[ -x "$JAVA_HOME/bin/java" ] || { echo "On the Mac: brew install openjdk@17"; exit 1; }; ` +
    `[ -d "$ANDROID_HOME" ] || { echo "On the Mac: brew install --cask android-commandlinetools"; exit 1; }; ` +
    `[ -d "$ANDROID_HOME/licenses" ] || { echo "Android SDK licenses not accepted on the Mac."; exit 1; }`,
};

function ssh(script, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", [host, `${remoteEnv} ${script}`], {
      stdio: [input ? "pipe" : "inherit", "inherit", "inherit"],
    });
    if (input) input(child.stdin);
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ssh exited ${code}`))));
  });
}

function excludes() {
  const file = path.join(root, ".easignore");
  const lines = fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split(/\r?\n/)
    : ["node_modules/", ".expo/", "/ios", "/android", ".env*"];
  const out = ["./build", "./.git"];
  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    line = line.replace(/\/$/, "");
    out.push(line.startsWith("/") ? `.${line}` : line);
  }
  return out.flatMap((p) => ["--exclude", p]);
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function build() {
  console.log(`> checking ${host} for ${platform} tools`);
  await ssh(preflight[platform]);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const job = `${slug()}-${platform}-${stamp}`;
  // Each job gets its own copy of the app, so a queued build never overwrites a running one.
  const src = `builds/${slug()}/jobs/${job}`;
  console.log(`> uploading ${slug()} to ${host}:~/${src}`);
  await ssh(`rm -rf ${src} && mkdir -p ${src} builds/${slug()}/out && tar -xzf - -C ${src}`, {
    input: (stdin) => {
      const tar = spawn("tar", ["-czf", "-", ...excludes(), "-C", root, "."], { stdio: ["ignore", "pipe", "inherit"] });
      tar.stdout.pipe(stdin);
      tar.on("exit", (code) => code !== 0 && console.error(`tar exited ${code}`));
    },
  });

  const file = `${slug()}-${profile}-${stamp}${artifactExt()}`;
  console.log(`> queued on ${host} as ${job}`);
  // The Mac half of this script (mac-run, below) waits its turn, builds and reports progress.
  await ssh(
    `cd ${src} && node scripts/local-build.mjs mac-run ${platform} --profile ${profile} ` +
      `--job ${shq(job)} --slug ${shq(slug())} --name ${shq(appJson().name ?? slug())} --out ${shq(file)}`,
  );

  fs.mkdirSync(outDir(), { recursive: true });
  const r = spawnSync("scp", [`${host}:builds/${slug()}/out/${file}`, path.join(outDir(), file)], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("copying the build back failed");
  console.log(`> built build/${platform}/${file}`);
  return path.join(outDir(), file);
}

function newest() {
  const ext = platform === "ios" ? [".ipa"] : [".aab", ".apk"];
  const files = fs.existsSync(outDir()) ? fs.readdirSync(outDir()).filter((f) => ext.includes(path.extname(f))) : [];
  if (!files.length) throw new Error(`nothing in build/${platform}; run \`build ${platform}\` first`);
  return path.join(outDir(), files.sort().at(-1));
}

function submit(file) {
  console.log(`> submitting ${path.relative(root, file)} (${platform})`);
  const r = spawnSync(
    "npx",
    ["eas-cli@latest", "submit", "--platform", platform, "--profile", "production", "--path", file],
    { cwd: root, stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, EAS_NO_VCS: "1", EAS_PROJECT_ROOT: root } },
  );
  if (r.status !== 0) throw new Error("eas submit failed");
}

// ---------------------------------------------------------------- Mac side (mac-run)

const BUILDS = path.join(os.homedir(), "builds");
const JOBS = path.join(BUILDS, ".jobs");
const LOCK = path.join(BUILDS, ".lock");
const KEEP_FINISHED_MS = 24 * 3600 * 1000;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const readJob = (f) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(JOBS, f), "utf8"));
  } catch {
    return null;
  }
};
const allJobs = () =>
  fs.existsSync(JOBS) ? fs.readdirSync(JOBS).filter((f) => f.endsWith(".json")).map(readJob).filter(Boolean) : [];

function writeJob(status) {
  const file = path.join(JOBS, `${status.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...status, updatedAt: new Date().toISOString() }, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

/** The lock is a directory (mkdir is atomic) holding the owner's job id and pid. */
function tryLock(status) {
  try {
    fs.mkdirSync(LOCK);
  } catch {
    let owner = null;
    try {
      owner = JSON.parse(fs.readFileSync(path.join(LOCK, "owner.json"), "utf8"));
    } catch {
      /* being created right now, or left half-written by a crash */
    }
    const age = Date.now() - fs.statSync(LOCK).mtimeMs;
    if ((owner && !alive(owner.pid)) || (!owner && age > 60_000)) {
      fs.rmSync(LOCK, { recursive: true, force: true }); // left by a build that died
      return tryLock(status);
    }
    return false;
  }
  fs.writeFileSync(path.join(LOCK, "owner.json"), JSON.stringify({ id: status.id, pid: process.pid }));
  return true;
}

function tidyJobs() {
  for (const j of allJobs()) {
    const old = j.finishedAt && Date.now() - Date.parse(j.finishedAt) > KEEP_FINISHED_MS;
    const orphaned = ["queued", "running"].includes(j.state) && !alive(j.pid);
    if (old) fs.rmSync(path.join(JOBS, `${j.id}.json`), { force: true });
    else if (orphaned)
      writeJob({ ...j, state: "failed", error: "The build stopped (its terminal closed or the Mac restarted).", finishedAt: new Date().toISOString() });
  }
}

async function macRun() {
  fs.mkdirSync(JOBS, { recursive: true });
  tidyJobs();
  const appDir = path.join(BUILDS, opt("slug"));
  const status = {
    id: opt("job"),
    app: opt("name"),
    slug: opt("slug"),
    platform,
    profile,
    pid: process.pid,
    state: "queued",
    queuedAt: new Date().toISOString(),
    step: null,
    stepLabel: "Waiting for the Mac",
    progress: 0,
    ahead: 0,
  };
  writeJob(status);

  // Wait for our turn: first in line, and the Mac free.
  let announced = -2;
  for (;;) {
    const line = queueOrder(allJobs(), alive);
    const place = line.findIndex((j) => j.id === status.id);
    if (place === 0 && tryLock(status)) break;
    if (place !== announced) {
      announced = place;
      status.ahead = Math.max(place, 0);
      console.log(status.ahead ? `> ${status.ahead} build(s) ahead in the queue` : "> waiting for the running build to finish");
      writeJob(status);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  const historyFile = path.join(appDir, `step-times-${platform}.json`);
  let expected = { ...DEFAULT_SECONDS };
  try {
    expected = JSON.parse(fs.readFileSync(historyFile, "utf8"));
  } catch {
    /* first build of this app on this platform */
  }
  const startedAt = Date.now();
  const done = {};
  let current = "NPM_CI";
  let stepStart = Date.now();
  let lastError = "";
  Object.assign(status, { state: "running", startedAt: new Date(startedAt).toISOString(), ahead: 0 });
  const report = () => {
    const elapsed = (Date.now() - stepStart) / 1000;
    writeJob({ ...status, step: current, stepLabel: stepLabel(current), progress: progressFor({ done, current, elapsed, expected }) });
  };
  report();
  const ticker = setInterval(report, 2000);

  const log = fs.createWriteStream(path.join(appDir, `last-${platform}.log`));
  const out = path.join(appDir, "out", opt("out"));
  const command =
    `npm ci --no-audit --no-fund && ` +
    `EAS_NO_VCS=1 EAS_PROJECT_ROOT="$PWD" npx --yes eas-cli@latest build --platform ${platform} --local ` +
    `--profile ${profile} --non-interactive --output ${shq(out)}`;
  const child = spawn("/bin/zsh", ["-c", command], { stdio: ["ignore", "pipe", "pipe"] });
  const onLine = (line) => {
    process.stdout.write(`${line}\n`);
    log.write(`${line}\n`);
    if (/\berror\b/i.test(line) && line.length < 400) lastError = line.trim();
    const step = stepIn(line);
    if (step && step !== current) {
      done[current] = (done[current] ?? 0) + (Date.now() - stepStart) / 1000;
      current = step;
      stepStart = Date.now();
      report();
    }
  };
  readline.createInterface({ input: child.stdout }).on("line", onLine);
  readline.createInterface({ input: child.stderr }).on("line", onLine);
  const code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
  clearInterval(ticker);
  done[current] = (done[current] ?? 0) + (Date.now() - stepStart) / 1000;
  log.end();

  const finishedAt = new Date().toISOString();
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  if (code === 0) {
    fs.writeFileSync(historyFile, JSON.stringify(done, null, 2)); // the next build's bar learns from this one
    writeJob({ ...status, state: "succeeded", step: null, stepLabel: "Built", progress: 1, finishedAt, seconds });
  } else {
    const error = lastError || `Failed while ${stepLabel(current).toLowerCase()}`;
    writeJob({ ...status, state: "failed", step: current, stepLabel: stepLabel(current), error, finishedAt, seconds });
  }
  fs.rmSync(LOCK, { recursive: true, force: true });
  // This job's copy of the app is no longer needed (the .ipa/.aab is in out/, the log in last-*.log).
  fs.rmSync(process.cwd(), { recursive: true, force: true });
  process.exit(code);
}

// ---------------------------------------------------------------- entry

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    if (!["ios", "android"].includes(platform)) throw new Error("usage: local-build.mjs <build|submit|ship> <ios|android>");
    if (cmd === "build") await build();
    else if (cmd === "submit") submit(opt("path") ? path.resolve(opt("path")) : newest());
    else if (cmd === "ship") submit(await build());
    else if (cmd === "mac-run") await macRun();
    else throw new Error(`unknown command "${cmd}" (use build, submit or ship)`);
  } catch (err) {
    console.error(`local-build: ${err.message}`);
    process.exit(1);
  }
}
