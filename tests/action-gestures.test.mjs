import test from "node:test";
import assert from "node:assert/strict";
import { HOLD_MS, holdProgress, slideProgress, slideComplete, holdBorderPath } from "../apps/web/src/lib/action-gestures.ts";
import { readFileSync } from "node:fs";

test("hold completes only after three continuous elapsed seconds", () => {
  assert.equal(HOLD_MS, 3000);
  assert.equal(holdProgress(100, 100), 0);
  assert.equal(holdProgress(100, 1600), 0.5);
  assert.ok(holdProgress(100, 3099) < 1);
  assert.equal(holdProgress(100, 3100), 1);
  assert.equal(holdProgress(100, 9000), 1);
  assert.equal(holdProgress(300, 200), 0);
  // A cancelled hold starts with a fresh timestamp, not accumulated time.
  assert.equal(holdProgress(3000, 3100), 1/30);
});
test("slide requires near-full rightward travel; short or reverse drags do not submit", () => {
  assert.equal(slideProgress(10, -20, 100), 0);
  assert.equal(slideProgress(10, 60, 100), 0.5);
  assert.equal(slideComplete(10, 103, 100), false);
  assert.equal(slideComplete(10, 104, 100), true);
  assert.equal(slideComplete(10, 110, 100), true);
  assert.equal(slideProgress(10, 1000, 100), 1);
});
test("shared controls and destructive routes use the deliberate confirmation flow", () => {
  const read = p => readFileSync(new URL("../apps/web/src/"+p, import.meta.url), "utf8");
  const host = read("components/action-confirmation.tsx");
  assert.match(host, /onPointerUp=\{stop\}/);
  assert.match(host, /onPointerCancel=\{stop\}/);
  assert.match(host, /onLostPointerCapture=\{stop\}/);
  assert.match(host, /onKeyUp=/);
  assert.match(host, /showModal\(\)/);
  assert.match(host, /requestSubmit\(\)/);
  assert.match(read("app/layout.tsx"), /<DestructiveConfirmationHost/);
  for (const p of ["app/login/page.tsx", "app/register/page.tsx", "components/shell.tsx", "components/login-sessions.tsx"]) assert.match(read(p), /<SlideAction/, p);
  for (const p of ["app/admin/users/page.tsx","app/admin/nodes/page.tsx"]) assert.match(read(p), /<HoldToConfirm/, p);
  for (const p of ["app/admin/services/page.tsx","app/admin/network/page.tsx","app/admin/software/page.tsx","app/admin/tickets/page.tsx","app/admin/appearance/page.tsx","app/dashboard/support/page.tsx","app/dashboard/domains/page.tsx","components/file-manager.tsx","components/allocation-controls.tsx","components/service-operations.tsx","components/minecraft-addresses.tsx"]) assert.match(read(p), /await confirmDeletion\(/, p);
});

test("perimeter follows the measured rounded button, starting at top centre", () => {
  const wide = holdBorderPath(240, 52, 12);
  assert.match(wide, /^M 120 2\.5 H 228 A 9\.5 9\.5 0 0 1 237\.5 12/);
  assert.match(wide, /H 120 Z$/);
  const compact = holdBorderPath(110, 48, 12);
  assert.match(compact, /^M 55 2\.5/);
  assert.notEqual(compact, wide);
  assert.equal(holdBorderPath(0, 48, 12), "");
});
test("hold uses the same normalized path for the red trail and moving dot, not a rectangular fill", () => {
  const read = p => readFileSync(new URL("../apps/web/src/"+p, import.meta.url), "utf8");
  const host = read("components/action-confirmation.tsx");
  assert.match(host, /className="nimbus-hold-trail" d=\{border.path\} pathLength=\{100\}/);
  assert.match(host, /className="nimbus-hold-dot" d=\{border.path\} pathLength=\{100\} strokeDasharray="0.01 99.99" strokeDashoffset=\{-trace\}/);
  assert.match(host, /new ResizeObserver/);
  assert.doesNotMatch(host, /nimbus-hold-fill/);
  assert.match(read("app/globals.css"), /\.nimbus-hold-trail\s*\{\s*stroke: var\(--nb-status-error\)/);
});
