// node --test scripts/   (plain Node tests; Jest doesn't load .mjs files)
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SECONDS, progressFor, queueOrder, stepIn, stepLabel } from "./local-build.mjs";

test("reads EAS step markers", () => {
  assert.equal(stepIn("[INSTALL_PODS] Installing pods"), "INSTALL_PODS");
  assert.equal(stepIn("[RUN_FASTLANE] ▸ Compiling Foo.swift"), "RUN_FASTLANE");
  assert.equal(stepIn("  [x] not a step"), null);
  assert.equal(stepIn("Error: [WARN] something"), null);
});

test("labels steps in plain words", () => {
  assert.equal(stepLabel("RUN_FASTLANE"), "Building with Xcode");
  assert.equal(stepLabel("READ_APP_CONFIG"), "Read app config");
  assert.equal(stepLabel(null), "");
});

test("progress follows the expected time of each step", () => {
  const expected = { A: 10, B: 80, C: 10 };
  assert.equal(progressFor({ done: {}, current: "A", elapsed: 0, expected }), 0);
  assert.equal(progressFor({ done: { A: 12 }, current: "B", elapsed: 40, expected }), 0.5);
  // A slow step stops just short of its share instead of overshooting.
  assert.equal(progressFor({ done: { A: 12 }, current: "B", elapsed: 999, expected }), 0.86);
  assert.ok(progressFor({ done: { A: 1, B: 1 }, current: "C", elapsed: 999, expected }) < 1);
});

test("steps the history doesn't know still count a little", () => {
  const p = progressFor({ done: { NEW_STEP: 5 }, current: "RUN_FASTLANE", elapsed: 0, expected: DEFAULT_SECONDS });
  assert.ok(p > 0 && p < 0.1);
});

test("queue runs oldest first and skips builds whose terminal closed", () => {
  const jobs = [
    { id: "b", state: "queued", pid: 2, queuedAt: "2026-11-30T07:02:00Z" },
    { id: "a", state: "queued", pid: 1, queuedAt: "2026-11-30T07:01:00Z" },
    { id: "gone", state: "queued", pid: 9, queuedAt: "2026-11-30T07:00:00Z" },
    { id: "run", state: "running", pid: 3, queuedAt: "2026-11-30T06:00:00Z" },
  ];
  assert.deepEqual(queueOrder(jobs, (pid) => pid !== 9).map((j) => j.id), ["a", "b"]);
});
