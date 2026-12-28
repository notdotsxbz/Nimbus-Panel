/** A heartbeat is valid for the same 60 seconds used by the node status UI. */
export const NODE_HEARTBEAT_GRACE_MS=60_000;
type ClockNode={online?:boolean;status?:string;lastHeartbeatAt?:Date|null};
type ClockPlan={expiresAt?:Date|null;expiryPausedAt?:Date|null;createdAt?:Date|null;expiryResumedAt?:Date|null;deletionPending?:boolean;subscriptionStatus?:string};
export function nodeOutageAt(node:ClockNode,now=Date.now()):Date|null {
  const last=node.lastHeartbeatAt?new Date(node.lastHeartbeatAt).getTime():NaN;
  if(Number.isFinite(last)&&now-last>=NODE_HEARTBEAT_GRACE_MS)return new Date(last+NODE_HEARTBEAT_GRACE_MS);
  if(node.online!==true||node.status==="retired"||!Number.isFinite(last))return new Date(now);
  return null;
}
export function planExpired(plan:ClockPlan,now=Date.now()):boolean {
  return !!plan.expiresAt&&new Date(plan.expiresAt).getTime()<=(plan.expiryPausedAt?new Date(plan.expiryPausedAt).getTime():now);
}
export function visiblePause(plan:ClockPlan,node:ClockNode|null,now=Date.now()):Date|null {
  if(!plan.expiresAt||plan.deletionPending||plan.subscriptionStatus==="expired")return null;
  if(plan.expiryPausedAt)return new Date(plan.expiryPausedAt);
  if(!node)return null;
  const outage=nodeOutageAt(node,now);
  if(!outage||plan.expiryResumedAt&&new Date(plan.expiryResumedAt)>=outage)return null;
  const start=new Date(Math.max(outage.getTime(),plan.createdAt?new Date(plan.createdAt).getTime():0));
  return new Date(plan.expiresAt)>start?start:null;
}
/** Reset/extend a deadline using the frozen clock, not time spent offline. */
export function planDeadline(plan:ClockPlan,requested:Date|null,extend:boolean,now:number,monthMs:number,outage:Date|null) {
  const pausedAt=plan.expiryPausedAt?new Date(plan.expiryPausedAt):outage?new Date(now):null;
  const clock=pausedAt?.getTime()??now;
  if(extend&&plan.expiresAt)return {expiry:new Date(Math.max(clock,new Date(plan.expiresAt).getTime())+monthMs),pausedAt};
  return {expiry:requested?new Date(clock+Math.max(0,requested.getTime()-now)):null,pausedAt:requested?pausedAt:null};
}
