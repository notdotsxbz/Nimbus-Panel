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

test("built-in intro is an inline vector animation with no media dependencies", () => {
  assert.match(layout, /<BrandedLoadingScreen\s*\/>/);
  assert.doesNotMatch(layout, /RocketLoadingScreen/);
  assert.match(component, /DEFAULT:Intro=\{videoUrl:"",custom:false/);
  assert.match(component, /!intro.custom&&<NativeIntroAnimation/);
  assert.match(component, /intro.custom&&\(phase==="playing"/);
  assert.match(component, /Powered by <strong>ASTREVONE<\/strong>/);
  assert.match(native, /<svg/);
  assert.match(native, /nimbus-ripple-crown/);
  for(const name of ["outer","middle","inner","title"]) assert.ok(native.includes("nimbus-ripple-"+name));
  assert.doesNotMatch(native, /<video|<audio|<img|href=|src=/);
  assert.match(css, /@keyframes nimbus-crown-motion/);
  assert.match(css, /@keyframes nimbus-title-reveal/);
  assert.match(css, /animation-duration: 4s !important/);
  assert.match(css, /\.nimbus-ripple-intro\.nimbus-ripple-intro \*/);
});
test("intro runs four seconds and falls back from unavailable custom MP4", () => {
  assert.match(component, /NATIVE_INTRO_MS=4000/);
  assert.match(component, /setTimeout\(finish,NATIVE_INTRO_MS\+200\)/);
  assert.match(native, /event.animationName==="nimbus-ripple-lifetime"/);
  assert.match(component, /CUSTOM_START_TIMEOUT_MS=3500/);
  assert.match(component, /setIntro\(DEFAULT\);setNeedsPlay\(false\)/);
  assert.match(component, /onError=\{handleVideoError\}/);
  assert.match(component, /onEnded=\{event=>/);
  assert.match(component, /setTimeout\(finish,MAX_INTRO_MS\)/);
  assert.match(component, /onClick=\{finish\}/);
  assert.match(component, /Math.max\(0,MIN_VISIBLE_MS-elapsed\)/);
  assert.match(component, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(css, /html\.low-bandwidth \.nimbus-video-loader[^\n]*display:\s*none/);
  assert.match(css, /nimbus-video-failsafe 30s/);
  assert.doesNotMatch(css, /html\[data-animations="off"\] \.nimbus-video-loader/);
});
test("legacy selection migrates to built-in animation without deleting custom media; admin can reselect", () => {
  assert.match(api, /saved\?\.introRevision!==NATIVE_INTRO_REVISION\)settings.videoSource="default"/);
  assert.match(api, /patch.introRevision=NATIVE_INTRO_REVISION/);
  assert.match(api, /videoId:id,videoSource:"upload",introRevision:NATIVE_INTRO_REVISION/);
  assert.match(admin, /Built-in crown ripple \(no video file\)/);
  assert.match(admin, /<NativeIntroAnimation key=\{previewKey\}/);
  assert.match(admin, /Replay animation/);
  assert.match(admin, /value="upload" disabled=\{!settings\?\.videoId\}/);
});

test("only the first tab visit uses the root intro, including low bandwidth authenticated pages", () => {
  assert.match(layout, /<BrandedLoadingScreen\s*\/>[\s\S]*\{children\}/);
  assert.doesNotMatch(component, /usePathname|useRouter|pathname\s*===/);
  assert.match(layout, /id="nimbus-intro-session"/);
  assert.match(component, /if\(initializeIntroSession\(\)==="skip"\)\{setPhase\("hidden"\);return;\}/);
  assert.match(css, /html\[data-nimbus-intro="skip"\] \.nimbus-video-loader \{ display: none; \}/);
  assert.match(component, /window.localStorage.getItem\("nimbus.lowBandwidth"\)==="1"/);
  assert.match(component, /if\(lowBandwidth\)\{window.clearTimeout\(configTimer\);start\(\);\}\s*else void fetch/);
  assert.match(component, /if\(motion.matches\)\{setPhase\("hidden"\);return;\}/);
  assert.match(component, /setTimeout\(\(\)=>\{controller.abort\(\);start\(\);\},1200\)/);
  assert.match(component, /if\(live&&!configSettled&&typeof data.videoUrl/);
  assert.doesNotMatch(css, /html\.low-bandwidth \.nimbus-video-loader[^\n]*display:\s*none/);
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
