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
  for (const prop of ["autoPlay", "muted", "playsInline", "onEnded={finish}", "onError={handleVideoError}", "onClick={finish}"]) {
    assert.ok(component.includes(prop), prop);
  }
  assert.match(component, /setTimeout\(finish,17000\)/);
  assert.match(component, /preload="auto"/);
  assert.match(component, /logo_sliding_name\.webm/);
  assert.match(component, /Play intro/);
  assert.match(component, /prefers-reduced-motion: reduce/);
  assert.match(component, /dataset\.animations==="off"/);
  assert.match(css, /nimbus-video-failsafe 18s/);
  assert.match(css, /visibility: hidden; pointer-events: none/);
});
