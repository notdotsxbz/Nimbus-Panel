import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const read = path => readFileSync(new URL("../" + path, import.meta.url));
const component = read("apps/web/src/components/branded-loading-screen.tsx").toString("utf8");
const layout = read("apps/web/src/app/layout.tsx").toString("utf8");
const css = read("apps/web/src/app/globals.css").toString("utf8");

test("root intro uses the exact supplied video rather than the rocket", () => {
  const video = read("apps/web/public/media/logo_sliding_name.mp4");
  const sha = createHash("sha1").update("blob " + video.length + "\0").update(video).digest("hex");
  assert.equal(sha, "bbb889edbeabe2f2495d58240cc832ea24c9dab2");
  assert.equal(video.subarray(4,8).toString(), "ftyp");
  assert.match(layout, /<BrandedLoadingScreen\s*\/>/);
  assert.doesNotMatch(layout, /RocketLoadingScreen/);
  assert.match(component, /videoUrl:"\/media\/logo_sliding_name\.mp4"/);
  assert.match(component, /Powered by <strong>ASTREVONE<\/strong>/);
  assert.doesNotMatch(css, /nimbus-rocket/);
});
test("intro has autoplay, failure exit, skip, reduced motion and hydration failsafe", () => {
  for (const prop of ["autoPlay", "muted", "playsInline", "onEnded={event=>", "onError={handleVideoError}", "onClick={finish}"]) {
    assert.ok(component.includes(prop), prop);
  }
  assert.match(component, /setTimeout\(finish,MAX_INTRO_MS\)/);
  assert.match(component, /preload="auto"/);
  assert.match(component, /logo_sliding_name\.webm/);
  assert.match(component, /Play intro/);
  assert.match(component, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(component, /dataset\.animations==="off"/);
  assert.match(component, /root\.classList\.contains\("low-bandwidth"\)/);
  assert.match(css, /nimbus-video-failsafe 30s/);
  assert.match(css, /visibility: hidden; pointer-events: none/);
});

test("intro waits for playback and short clips stay visible for at least three seconds", () => {
  assert.match(component, /MIN_VISIBLE_MS=3000/);
  assert.match(component, /MAX_INTRO_MS=25000/);
  assert.match(component, /visibleSince.current=performance.now\(\)/);
  assert.match(component, /Math.max\(0,MIN_VISIBLE_MS-elapsed\)/);
  assert.match(component, /onEnded=\{event=>\{if\(event.currentTarget===videoRef.current\)finishAfterMinimum\(\)/);
  assert.match(component, /setPhase\("fallback"\);finishAfterMinimum\(\)/);
  assert.match(component, /!hasFrame&&<div className="nimbus-video-placeholder"/);
  assert.match(css, /\.nimbus-video-loader\[data-phase="initial"\]\s*\{\s*animation: nimbus-video-failsafe 30s/);
  assert.match(css, /animation-duration: 30s !important/);
  assert.doesNotMatch(css, /html\[data-animations="off"\] \.nimbus-video-loader/);
  assert.match(css, /html\.low-bandwidth \.nimbus-video-loader \{ display: none; \}/);
});
