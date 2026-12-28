/** Only known diagnostic patterns are returned; never return raw logs or secrets. */
export type Finding={code:string;severity:"error"|"warning"|"info";title:string;solution:string};
const rules:[RegExp,Finding][]=[
 [/outofmemoryerror|java heap space|oom.?killed|cannot allocate memory/i,{code:"memory",severity:"error",title:"Memory exhaustion detected",solution:"Review the memory graph, reduce workload or request more RAM."}],
 [/unsupportedclassversionerror|unsupported class file major version|requires java (?:17|21|25)/i,{code:"java",severity:"error",title:"Incompatible Java runtime",solution:"Select the Java version supported by your Minecraft release and plugins."}],
 [/address already in use|bindexception|port is already allocated/i,{code:"port",severity:"error",title:"Port conflict detected",solution:"Ask an administrator to verify the node allocation and published ports."}],
 [/invalidpluginexception|unknown dependency|could not load.*(?:plugin|mod)|incompatible mod set/i,{code:"plugin",severity:"warning",title:"Plugin or mod compatibility issue",solution:"Review the installed versions and required dependencies before restarting."}],
 [/no space left on device|disk quota exceeded/i,{code:"disk",severity:"error",title:"Storage exhausted",solution:"Download a backup and remove unnecessary files or request more disk space."}],
 [/permission denied|accessdeniedexception/i,{code:"permission",severity:"warning",title:"File permission problem",solution:"Check file ownership and permissions with hosting support."}],
];
export function diagnoseLogs(value:unknown):Finding[]{
 const text=(typeof value==="string"?value:Array.isArray(value)?value.filter(v=>typeof v==="string").join("\n"):"").slice(-200_000);
 return rules.filter(([pattern])=>pattern.test(text)).map(([,finding])=>finding);
}
export const isScheduleAction=(v:unknown):v is "restart"|"backup"|"console"=>typeof v==="string"&&["restart","backup","console"].includes(v);
export function scheduleInterval(action:string,value:unknown):number|null{
 if(typeof value!=="number"||!Number.isInteger(value)||value<(action==="backup"?60:5)||value>10080)return null;
 return value;
}
export function validConsoleCommand(value:unknown):value is string{return typeof value==="string"&&value.trim().length>0&&value.length<=500&&!/[\r\n\x00]/.test(value);}
export function resourceWarnings(metric:{cpuPercent?:number;memoryBytes?:number;diskBytes?:number},limits:{cpuPercent:number;ramMb:number;diskGb:number}){
 const pairs:[string,number|undefined,number][]=[["CPU",metric.cpuPercent,limits.cpuPercent],["RAM",metric.memoryBytes,limits.ramMb*1024*1024],["Disk",metric.diskBytes,limits.diskGb*1024*1024*1024]];
 return pairs.filter(([,value,limit])=>typeof value==="number"&&Number.isFinite(value)&&limit>0&&value>=limit*.9).map(([name,value,limit])=>name+" "+Math.round(value!/limit*100)+"%");
}

/** The node reports agent-process uptime, not VPS boot time. Never advance a stale or offline observation. */
export function publicAgentUptime(state:string,heartbeat:unknown,seconds:unknown,now:number){
 const at=heartbeat instanceof Date?heartbeat.getTime():typeof heartbeat==="string"?Date.parse(heartbeat):NaN;
 if(state!=="online"||!Number.isFinite(at)||at>now||now-at>=60000||typeof seconds!=="number"||!Number.isSafeInteger(seconds)||seconds<0)return {agentUptimeSeconds:null,agentUptimeAt:null};
 return {agentUptimeSeconds:seconds,agentUptimeAt:new Date(at).toISOString()};
}
