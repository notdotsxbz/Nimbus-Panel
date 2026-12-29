import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {diagnoseLogs,isScheduleAction,scheduleInterval,validConsoleCommand,resourceWarnings,publicAgentUptime}=require("../apps/api/dist/modules/operations/operations-rules.js");
test("diagnostics identify known symptoms without returning raw log content",()=>{
 const items=diagnoseLogs(["java.lang.OutOfMemoryError: secret-token-hidden","Address already in use"]);
 assert.deepEqual(items.map(i=>i.code),["memory","port"]);
 assert.ok(!JSON.stringify(items).includes("secret-token-hidden"));
 assert.deepEqual(diagnoseLogs("normal startup"),[]);
});
test("schedule input validation bounds and limits",()=>{
 assert.equal(isScheduleAction("restart"),true);assert.equal(isScheduleAction(["restart"]),false);
 assert.equal(scheduleInterval("backup",59),null);assert.equal(scheduleInterval("backup",60),60);
 assert.equal(scheduleInterval("restart",5),5);assert.equal(scheduleInterval("restart",10081),null);
 assert.equal(validConsoleCommand("say scheduled restart"),true);assert.equal(validConsoleCommand("say x\nstop"),false);
});
test("alerts compare actual resources to allocated limits and ignore absent metrics",()=>{
 assert.deepEqual(resourceWarnings({cpuPercent:182,memoryBytes:900*1024*1024,diskBytes:10*1024**3},{cpuPercent:200,ramMb:1024,diskGb:10}),["CPU 91%","Disk 100%"]);
 assert.deepEqual(resourceWarnings({}, {cpuPercent:100,ramMb:1024,diskGb:10}),[]);
});

test("public uptime requires a fresh authenticated agent heartbeat and real nonnegative seconds",()=>{
 const now=Date.parse("2026-12-28T00:00:00Z"),at=new Date(now-1000);
 assert.deepEqual(publicAgentUptime("online",at,3661,now),{agentUptimeSeconds:3661,agentUptimeAt:at.toISOString()});
 for(const [state,stamp,value] of [["offline",at,3661],["maintenance",at,3661],["online",new Date(now-60000),3661],["online",at,-1],["online",at,"3661"],["online",at,undefined]]){
  assert.deepEqual(publicAgentUptime(state,stamp,value,now),{agentUptimeSeconds:null,agentUptimeAt:null});
 }
});
