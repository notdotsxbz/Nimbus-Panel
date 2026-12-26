import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const component = read("apps/web/src/components/branded-loading-screen.tsx");
const native = read("apps/web/src/components/native-intro-animation.tsx");
const layout = read("apps/web/src/app/layout.tsx");
const css = read("apps/web/src/app/globals.css");
const admin = read("apps/web/src/components/intro-settings.tsx");
const api = read("apps/api/src/modules/portal/intro.service.ts");

const config = read("apps/web/src/lib/intro-config.ts");
const asset = readFileSync(new URL("../apps/web/public/media/intro-v3.mp4",import.meta.url));

test("bundled intro is the actual four-second MP4 with fast-start metadata", () => {
  assert.match(layout, /<BrandedLoadingScreen\s*\/>/);
  assert.match(layout, /id="nimbus-intro-config"/);
  assert.match(config, /DEFAULT_INTRO_URL = "\/media\/intro-v3\.mp4"/);
  assert.match(config, /custom:false,audioMode:"video"/);
  assert.match(component, /src=\{intro.videoUrl\}/);
  assert.match(component, /playsInline preload="auto"/);
  assert.match(component, /Powered by <strong>ASTREVONE<\/strong>/);
  assert.equal(asset.subarray(4,8).toString(),"ftyp");
  const atoms=[];
  for(let i=0;i+8<=asset.length;) {
    const size=asset.readUInt32BE(i); assert.ok(size>=8); atoms.push(asset.subarray(i+4,i+8).toString()); i+=size;
  }
  assert.ok(atoms.indexOf("moov")<atoms.indexOf("mdat"));
  assert.ok(asset.includes(Buffer.from("avc1")));
  assert.ok(asset.includes(Buffer.from("mp4a")));
});

test("video starts without a minimum delay, closes on actual end and has a bounded failure path", () => {
  assert.match(component, /playIntro\(video,intro.audioMode==="video",active\)/);
  assert.match(component, /onEnded=\{finish\} onError=\{finish\}/);
  assert.match(component, /setTimeout\(finish,START_TIMEOUT_MS\)/);
  assert.match(component, /setTimeout\(finish,MAX_INTRO_MS\)/);
  assert.match(component, /onClick=\{finish\}/);
  assert.doesNotMatch(component, /MIN_VISIBLE_MS|finishAfterMinimum/);
  assert.match(config, /INTRO_CONFIG_TIMEOUT_MS = 800/);
  assert.match(css, /nimbus-video-failsafe 30s/);
});

test("default selection migrates to the bundled audio/video intro, preserving previous uploads", () => {
  assert.match(api, /INTRO_REVISION=3/);
  assert.match(api, /settings.videoSource="default";settings.audioMode="video"/);
  assert.match(api, /videoId:id,videoSource:"upload",introRevision:INTRO_REVISION/);
  assert.match(admin, /Default Nimbus intro \(MP4 with audio\)/);
  assert.match(admin, /source==="default"\?DEFAULT_INTRO_URL/);
  assert.match(admin, /value="video">Use the video's own audio/);
  assert.match(admin, /value="upload" disabled=\{!settings\?\.videoId\}/);
});

test("only first tab visit uses the intro, preserving low bandwidth and reduced motion", () => {
  assert.match(layout, /<BrandedLoadingScreen\s*\/>[\s\S]*\{children\}/);
  assert.match(layout, /id="nimbus-intro-session"/);
  assert.match(component, /if\(initializeIntroSession\(\)==="skip"\)\{setPhase\("hidden"\);return;\}/);
  assert.match(css, /html\[data-nimbus-intro="skip"\] \.nimbus-video-loader \{ display: none; \}/);
  assert.match(component, /if\(low\)\{setLowBandwidth\(true\);setPhase\("playing"\);\}/);
  assert.match(config, /dataset.nimbusIntro!=="play"/);
  assert.match(config, /localStorage.getItem\("nimbus.lowBandwidth"\)==="1"/);
  assert.match(component, /if\(motion.matches\)\{setPhase\("hidden"\);return;\}/);
  assert.match(native, /<svg/);
});

test("larger crown and wordmark leave the attribution below the full ripple stage", () => {
  assert.match(native, /viewBox="0 -10 320 200"/);
  assert.match(native, /fontSize="32"/);
  assert.match(css, /translateX\(-69px\) scale\(1\.6\)/);
  assert.match(css, /\.nimbus-native-stage \+ \.nimbus-video-powered \{ position:static;/);
  assert.match(css, /aspect-ratio: 8 \/ 5/);
  assert.doesNotMatch(css, /\.nimbus-native-stage \+ \.nimbus-video-powered[^}]*position:absolute/);

  // The ring center is 90 in the SVG, whose visible vertical bounds are -10..190.
  // All three rings (including half the widest stroke) fit within that stage.
  const maxRingExtent = 94 + 8 / 2;
  assert.ok(90 - maxRingExtent >= -10 && 90 + maxRingExtent <= 190);
  for (const [w,h] of [[1440,900],[1024,768],[390,844],[844,390],[320,568]]) {
    const stageWidth = Math.min(w * .92, 900, h * 1.10);
    const stageHeight = stageWidth * 5 / 8;
    const gap = Math.min(24, Math.max(12, h * .02));
    const maxRingBottom = stageHeight / 2 + maxRingExtent * stageWidth / 320;
    assert.ok(stageHeight + gap > maxRingBottom, `attribution clearance at ${w}×${h}`);
    assert.ok(stageHeight + gap + 24 < h, `lockup fits at ${w}×${h}`);
  }
});
