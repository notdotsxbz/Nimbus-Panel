import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createGoogleIdentityLoader, retryGoogleLoad } from "../apps/web/src/lib/google-identity.ts";

const identity = { accounts: { id: { initialize() {}, renderButton() {} } } };
function harness({timeout=1000}={}) {
  let sdk, script, appended = 0;
  class Script extends EventTarget {
    remove() { if(script===this) script=undefined; }
  }
  const doc = {
    querySelector: () => script ?? null,
    createElement: () => new Script(),
    head: {appendChild: element => {script=element; appended++;}},
  };
  const load = createGoogleIdentityLoader(()=>sdk,doc,timeout);
  return {load, get count(){return appended}, get script(){return script},
    setSdk(){sdk=identity}, ready(){sdk=identity;script?.dispatchEvent(new Event("load"))}};
}

test("already loaded SDK resolves immediately without injecting another script", async()=>{
  const h=harness();h.setSdk();
  assert.equal(await h.load(),identity);
  assert.equal(h.count,0);
});
test("concurrent login/register mounts share one loading promise, and remount reuses SDK", async()=>{
  const h=harness();const first=h.load(),second=h.load();
  assert.equal(first,second);assert.equal(h.count,1);
  h.ready();assert.equal(await first,identity);assert.equal(await second,identity);
  assert.equal(await h.load(),identity);assert.equal(h.count,1);
});
test("failed SDK script is removed and a new attempt succeeds without refresh", async()=>{
  const h=harness();const first=h.load();
  h.script.dispatchEvent(new Event("error"));
  await assert.rejects(first,/could not load/);assert.equal(h.script,undefined);
  const second=h.load();assert.equal(h.count,2);h.ready();assert.equal(await second,identity);
});
test("an SDK which never loads times out and permits a clean retry", async()=>{
  const h=harness({timeout:25});
  await assert.rejects(h.load(),/could not load/);
  assert.equal(h.script,undefined);
  const second=h.load();h.ready();assert.equal(await second,identity);
});
test("public config retries transient failure but never retries a protection or rate-limit denial", async()=>{
  let calls=0;
  const transient=e=>e.status===0||e.status>=500;
  const result=await retryGoogleLoad(async()=>{if(++calls<3)throw {status:503};return "configured"},transient,()=>true,[0,0],async()=>{});
  assert.equal(result,"configured");assert.equal(calls,3);
  for(const status of [400,403,429]){
    calls=0;
    await assert.rejects(retryGoogleLoad(async()=>{calls++;throw {status}},transient,()=>true,[0,0],async()=>{}),error=>error.status===status);
    assert.equal(calls,1);
  }
});
test("navigation cancels retries",async()=>{
  let active=true,calls=0;
  await assert.rejects(retryGoogleLoad(async()=>{calls++;throw Error("offline")},()=>true,()=>active,[0],async()=>{active=false}),/cancelled/);
  assert.equal(calls,1);
});
test("both auth pages use one committed button target and retain authentication requirements",()=>{
  const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const login=read("apps/web/src/app/login/page.tsx");
  const register=read("apps/web/src/app/register/page.tsx");
  const button=read("apps/web/src/components/google-auth-button.tsx");
  for(const source of [login,register]){
    assert.match(source,/<GoogleAuthButton onCredential=\{onGoogleCredential\}/);
    assert.doesNotMatch(source,/google\.accounts\.id\.renderButton|accounts\.google\.com\/gsi\/client/);
  }
  assert.match(button,/const container = target.current/);
  assert.match(button,/provider && !disabled && <div ref=\{target\}/);
  assert.match(button,/if \(!provider \|\| disabled\)/);
  assert.doesNotMatch(button,/ref=\{target\}[^>]*inert=/);
  assert.match(button,/<button type="button" disabled[^>]*>\{label\}<\/button>/);
  assert.match(button,/Complete the required security checks/);
  assert.match(button,/Retry Google/);
  assert.match(button,/!active \|\| target.current !== container/);
  assert.match(button,/status === "unconfigured"/);
  assert.doesNotMatch(button,/hidden=\{status === "unconfigured"\}/);
  assert.match(button,/querySelector\("iframe, button, \[role=\'button\']"\)/);
  assert.match(login,/if \(!allowed.current\)/);
  assert.match(login,/captcha.current === undefined/);
  assert.match(login,/firebaseGoogleRegister\(credential, undefined, undefined, captcha.current, consent.current,verifyDiscordOtp\)/);
  assert.match(register,/firebaseGoogleRegister\(googleIdToken, username, password, captchaToken, accepted, verifyEmailOtp\)/);
});
