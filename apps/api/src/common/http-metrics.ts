// Per-process bounded rolling metrics. No request data or identities are retained.
const CAPACITY=4096, WINDOW_MS=300000;
type Sample={at:number;status:number;ms:number};
const samples:Sample[]=[];
let cursor=0;
export function recordHttpMetric(status:number,ms:number,at=Date.now()){
  if(!Number.isFinite(ms)||ms<0)return;
  const value={at,status,ms};
  if(samples.length<CAPACITY)samples.push(value);
  else {samples[cursor]=value;cursor=(cursor+1)%CAPACITY;}
}
export function httpMetricSnapshot(now=Date.now()){
  const rows=samples.filter(s=>s.at>=now-WINDOW_MS&&s.at<=now);
  const latencies=rows.map(s=>s.ms).sort((a,b)=>a-b);
  const percentile=(p:number)=>latencies.length?Math.round(latencies[Math.ceil(p*latencies.length)-1]*100)/100:null;
  return {windowSeconds:WINDOW_MS/1000,sampleLimit:CAPACITY,samples:rows.length,clientErrors:rows.filter(s=>s.status>=400&&s.status<500).length,serverErrors:rows.filter(s=>s.status>=500).length,p95Ms:percentile(.95),p99Ms:percentile(.99)};
}
