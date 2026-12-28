import { planExpired } from "./plan-clock";
export const SERVICE_PERMISSIONS = ["overview","power","reinstall","files","console","logs","players","worlds","plugins","properties","software","backups"] as const;
export type ServicePermission = typeof SERVICE_PERMISSIONS[number];
export function delegatedPermissions(service: {type:string; deletionPending?:boolean; subscriptionStatus?:string; expiresAt?:Date; expiryPausedAt?:Date; delegates?:{userId:unknown;permissions:string[]}[]}, userId:string): string[] {
  if(service.type!=="minecraft" || service.deletionPending || service.subscriptionStatus!=="active" || planExpired(service)) return [];
  return service.delegates?.find(g=>String(g.userId)===userId)?.permissions ?? [];
}
