/**
 * Pre-paint intro gate. The per-tab marker survives reload and same-tab
 * navigations. Record it when the first document opens, not when playback
 * ends, so an immediate refresh cannot replay or flash the overlay.
 */
export const INTRO_SESSION_KEY = "nimbus.intro.seen.v1";

export const INTRO_SESSION_SCRIPT = `(function(){
  var root=document.documentElement;
  if(root.dataset.nimbusIntro)return;
  var seen=false,reload=false;
  try{seen=sessionStorage.getItem("nimbus.intro.seen.v1")==="1";sessionStorage.setItem("nimbus.intro.seen.v1","1")}catch(e){}
  try{var nav=performance.getEntriesByType("navigation")[0];reload=!!nav&&nav.type==="reload"}catch(e){}
  root.dataset.nimbusIntro=seen||reload?"skip":"play";
})();`;

/** Hydration fallback in case the inline pre-paint script was blocked. */
export function initializeIntroSession(): "play" | "skip" {
  const root = document.documentElement;
  if (root.dataset.nimbusIntro === "play" || root.dataset.nimbusIntro === "skip") return root.dataset.nimbusIntro;
  let seen = false, reload = false;
  try {
    seen = window.sessionStorage.getItem(INTRO_SESSION_KEY) === "1";
    window.sessionStorage.setItem(INTRO_SESSION_KEY, "1");
  } catch { /* private storage may be blocked */ }
  try {
    reload = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
  } catch { /* older browsers */ }
  const decision = seen || reload ? "skip" : "play";
  root.dataset.nimbusIntro = decision;
  return decision;
}
