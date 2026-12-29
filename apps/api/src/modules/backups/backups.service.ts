import { createHash } from "node:crypto";
import { BadRequestException, Injectable, NotFoundException, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import axios from "axios";
import { AuditService } from "../audit/audit.service";
import { Backup, BackupDocument } from "./backup.schema";
import { NodesService } from "../nodes/nodes.service";
import { ServicesService } from "../services/services.service";
import { IntegrationsService } from "../integrations/integrations.service";

/**
 * Backup orchestration. Heavy lifting (tar + integrity) happens on the node
 * agent; upload goes directly to Google Drive / S3 using encrypted OAuth
 * refresh tokens stored here. Restore never silently overwrites data — the
 * agent extracts to a staging directory first and the API records the restore.
 */
@Injectable()
export class BackupsService implements OnModuleInit,OnModuleDestroy {
  private integrityTimer?:ReturnType<typeof setInterval>;
  private verifying=false;
  onModuleInit(){this.integrityTimer=setInterval(()=>void this.verifyNext().catch(()=>{}),15*60_000);this.integrityTimer.unref?.();}
  onModuleDestroy(){if(this.integrityTimer)clearInterval(this.integrityTimer);}
  constructor(
    @InjectModel(Backup.name) private readonly backups: Model<BackupDocument>,
    private readonly nodes: NodesService,
    private readonly services: ServicesService,
    private readonly audit: AuditService,
    private readonly integrations: IntegrationsService,
  ) {}

  async list(user: { id: string; role: string }, serviceId?: string) {
    if (serviceId) {
      const service = await this.services.get(serviceId, user as never,"backups");
      return this.backups.find({ serviceId: service._id }).sort({ createdAt: -1 }).limit(100);
    }
    // Derive the allowed service IDs from the ownership-enforced service query.
    // Never return all customers' backup metadata to a customer.
    const visibleServices = await this.services.listFor(user as never,{},"backups");
    const allowedIds = visibleServices.map((service) => service._id);
    return this.backups.find({ serviceId: { $in: allowedIds } }).sort({ createdAt: -1 }).limit(100);
  }

  async create(serviceId: string, user: { id: string; role: string }, trigger: string, destination = "local", background = false, internalPermission: "backups"|"software" = "backups") {
    if (destination !== "local" && destination !== "gdrive") throw new BadRequestException("Unsupported backup destination");
    const service = await this.services.get(serviceId, user as never,internalPermission);
    const node = await this.nodes.get(service.nodeId.toString());
    const backup = await this.backups.create({
      serviceId: new Types.ObjectId(serviceId),
      destination,
      status: "running",
      trigger,
      createdBy: new Types.ObjectId(user.id),
    });
    if (background) {
      void this.finishBackup(backup, serviceId, user, destination, node).catch(() => {});
      return backup;
    }
    return this.finishBackup(backup, serviceId, user, destination, node);
  }

  private async finishBackup(backup: BackupDocument, serviceId: string, user: { id: string; role: string }, destination: string, node: Awaited<ReturnType<NodesService["get"]>>) {
    try {
      // Agent creates tar archive, computes sha256, reports back.
      const result = await this.nodes.agentCall(node, "/backups/create", {
        serviceId,
        backupId: backup._id!.toString(),
      }, "POST", 10 * 60 * 1000);
      backup.sizeBytes = result.sizeBytes;
      backup.checksum = result.checksum;
      if (destination === "gdrive") {
        const archive = await this.nodes.downloadBackupArchive(node, serviceId, backup._id!.toString());
        if (!this.verifyChecksum(archive, result.checksum)) throw new BadRequestException("Downloaded archive failed checksum verification");
        backup.remoteFileId = await this.uploadGoogleDriveArchive(
          archive,
          `nimbus-${serviceId}-${backup._id!.toString()}.tar.zst`,
          user.role === "customer" ? user.id : undefined,
        );
      }
      backup.status = "completed";
      backup.completedAt = new Date();
    } catch (err) {
      backup.status = "failed";
      backup.error = (err as Error).message;
    }
    await backup.save();
    await this.audit.log({
      actorId: user.id,
      action: "backups.create",
      targetId: backup._id!.toString(),
      sensitive: true,
    });
    return backup;
  }

  private async checkLocalIntegrity(backup:BackupDocument){
    const lease=new Date(Date.now()+12*60_000);
    const claimed=await this.backups.findOneAndUpdate({_id:backup._id,status:"completed",destination:"local",$or:[{integrityLeaseUntil:null},{integrityLeaseUntil:{$lte:new Date()}}]},{$set:{integrityLeaseUntil:lease}},{new:true});
    if(!claimed)throw new BadRequestException("Backup verification is already running or backup is not local and completed");
    let state:"verified"|"corrupt"|"unavailable"="unavailable";
    try{
      const service=await this.services.get(String(claimed.serviceId),{id:"system",role:"owner"} as never);
      const node=await this.nodes.get(String(service.nodeId));
      const result=await this.nodes.agentCall(node,"/backups/verify",{serviceId:String(service._id),backupId:String(claimed._id)},"POST",10*60_000);
      if(typeof result?.checksum!=="string"||!Number.isSafeInteger(result?.sizeBytes))throw Error("Unverified response");
      const actual=Buffer.from(result.checksum,"base64");
      const expected=claimed.checksum??"";
      const equal=actual.length===32&&(actual.toString("base64")===expected||actual.toString("hex")===expected);
      state=equal&&result.sizeBytes===claimed.sizeBytes?"verified":"corrupt";
    }catch{/* Older agents or missing archives must be reported as unavailable, not verified. */}
    await this.backups.updateOne({_id:claimed._id,integrityLeaseUntil:lease},{$set:{integrityStatus:state,integrityCheckedAt:new Date()},$unset:{integrityLeaseUntil:""}});
    if(state!=="verified")await this.audit.log({action:"backups.integrity."+state,targetType:"backup",targetId:String(claimed._id),sensitive:true});
    return {integrityStatus:state,integrityCheckedAt:new Date()};
  }
  async verifyLocal(id:string,user:{id:string;role:string}){
    if(!["owner","admin"].includes(user.role))throw new BadRequestException("Administrator required");
    if(!Types.ObjectId.isValid(id))throw new BadRequestException("Invalid backup ID");
    const backup=await this.backups.findById(id);
    if(!backup)throw new NotFoundException("Backup not found");
    return this.checkLocalIntegrity(backup);
  }
  private async verifyNext(){
    if(this.verifying)return;
    this.verifying=true;
    try{
      const now=new Date();
      const row=await this.backups.findOne({status:"completed",destination:"local",$and:[{$or:[{integrityCheckedAt:null},{integrityCheckedAt:{$lte:new Date(now.getTime()-24*3600000)}}]},{$or:[{integrityLeaseUntil:null},{integrityLeaseUntil:{$lte:now}}]}]}).sort({integrityCheckedAt:1,createdAt:1});
      if(row)await this.checkLocalIntegrity(row);
    }finally{this.verifying=false;}
  }

  async downloadableService(backupId: string, user: { id: string; role: string }) {
    if (!Types.ObjectId.isValid(backupId)) throw new BadRequestException("Invalid backup ID");
    const backup = await this.backups.findById(backupId);
    if (!backup) throw new NotFoundException("Backup not found");
    const service = await this.services.get(backup.serviceId.toString(), user as never,"backups");
    if (backup.status !== "completed" || backup.destination !== "local") throw new BadRequestException("Only completed local backups are downloadable");
    return service;
  }

  async download(backupId: string, user: { id: string; role: string }) {
    const service = await this.downloadableService(backupId, user);
    const node = await this.nodes.get(service.nodeId.toString());
    return this.nodes.streamBackupArchive(node, service._id.toString(), backupId);
  }

  /** Selectively back up services the actor is permitted to access. */
  async createSelected(serviceIds: string[], user: { id: string; role: string }, destination = "local") {
    if (!Array.isArray(serviceIds) || serviceIds.length === 0 || serviceIds.length > 25 ||
        new Set(serviceIds).size !== serviceIds.length ||
        serviceIds.some((id) => !Types.ObjectId.isValid(id))) {
      throw new BadRequestException("Select between 1 and 25 distinct valid service IDs");
    }
    if (destination !== "local" && destination !== "gdrive") throw new BadRequestException("Unsupported backup destination");
    // Validate the entire selection before performing any backup operation.
    await Promise.all(serviceIds.map((id) => this.services.get(id, user as never,"backups")));
    const results: BackupDocument[] = [];
    for (const serviceId of serviceIds) {
      results.push(await this.create(serviceId, user, "manual", destination));
    }
    return { results };
  }

  /** Restore selected local backups after checking every service's ownership first. */
  async restoreSelected(backupIds: string[], user: { id: string; role: string }) {
    if (!Array.isArray(backupIds) || backupIds.length === 0 || backupIds.length > 25 ||
        new Set(backupIds).size !== backupIds.length ||
        backupIds.some((id) => !Types.ObjectId.isValid(id))) {
      throw new BadRequestException("Select between 1 and 25 distinct valid backup IDs");
    }
    const backups = await this.backups.find({ _id: { $in: backupIds.map((id) => new Types.ObjectId(id)) } });
    if (backups.length !== backupIds.length) throw new NotFoundException("One or more backups were not found");
    for (const backup of backups) {
      await this.services.get(backup.serviceId.toString(), user as never,"backups");
      if (backup.status !== "completed" || backup.destination !== "local") {
        throw new BadRequestException("All selected backups must be completed local backups");
      }
    }
    const results = [];
    for (const backupId of backupIds) {
      results.push({ backupId, result: await this.restore(backupId, user) });
    }
    return { results };
  }

  /** Restore into a staging dir — data is swapped only after verification. */
  async restore(backupId: string, user: { id: string; role: string }) {
    const backup = await this.backups.findById(backupId);
    if (!backup) throw new NotFoundException("Backup not found");
    if (backup.status !== "completed") throw new BadRequestException("Backup is not restorable");
    const service = await this.services.get(backup.serviceId.toString(), user as never,"backups");
    // Remote archives are not currently downloaded back to the agent. Never
    // silently restore a possibly unrelated local archive with the same ID.
    if (backup.destination !== "local") {
      throw new BadRequestException("Remote backup restoration is unavailable until verified archive retrieval is implemented");
    }
    const node = await this.nodes.get(service.nodeId.toString());
    await this.nodes.agentCall(node, "/backups/restore", {
      serviceId: service._id!.toString(),
      backupId,
    });
    await this.audit.log({ actorId: user.id, action: "backups.restore", targetId: backupId, sensitive: true });
    return { ok: true };
  }

  /** Google Drive resumable upload. Drive requires chunks in multiples of 256 KiB. */
  private async uploadGoogleDriveArchive(archive: Buffer, filename: string, customerId?: string): Promise<string> {
    const getToken = () => customerId
      ? this.integrations.customerGoogleDriveAccessToken(customerId)
      : this.integrations.googleDriveAccessToken();
    const token = await getToken();
    const initiation = await axios.post(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size",
      { name: filename, mimeType: "application/octet-stream" },
      {
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": "application/octet-stream",
          "x-upload-content-length": String(archive.length),
        },
        timeout: 30_000,
      },
    );
    const session = initiation.headers.location as string | undefined;
    if (!session || !session.startsWith("https://www.googleapis.com/upload/drive/")) {
      throw new BadRequestException("Google Drive did not return a valid resumable upload session");
    }
    const chunkSize = 8 * 1024 * 1024;
    let offset = 0;
    let attempts = 0;
    while (offset < archive.length || (archive.length === 0 && offset === 0)) {
      const end = Math.min(offset + chunkSize, archive.length);
      const chunk = archive.subarray(offset, end);
      try {
        const response = await axios.put(session, chunk, {
          headers: {
            authorization: `Bearer ${await getToken()}`,
            "content-type": "application/octet-stream",
            "content-length": String(chunk.length),
            "content-range": archive.length
              ? `bytes ${offset}-${end - 1}/${archive.length}`
              : "bytes */0",
          },
          maxBodyLength: Infinity,
          timeout: 120_000,
          validateStatus: (status) => status === 308 || (status >= 200 && status < 300),
        });
        if (response.status !== 308) {
          const fileId = response.data?.id as string | undefined;
          if (!fileId) throw new BadRequestException("Google Drive upload finished without a file ID");
          if (Number(response.data?.size) !== archive.length) {
            throw new BadRequestException("Google Drive uploaded size does not match the archive");
          }
          return fileId;
        }
        const range = String(response.headers.range ?? "");
        const match = /^bytes=0-(\d+)$/.exec(range);
        offset = match ? Number(match[1]) + 1 : 0;
        if (offset > archive.length) throw new BadRequestException("Google Drive returned an invalid upload offset");
        attempts = 0;
      } catch (error) {
        if (++attempts > 5) throw error;
        // Query committed bytes rather than assuming a failed request wrote nothing.
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempts, 15_000)));
        const status = await axios.put(session, Buffer.alloc(0), {
          headers: {
            authorization: `Bearer ${await getToken()}`,
            "content-length": "0",
            "content-range": `bytes */${archive.length}`,
          },
          timeout: 30_000,
          validateStatus: (code) => code === 308 || (code >= 200 && code < 300),
        });
        if (status.status !== 308) {
          const fileId = status.data?.id as string | undefined;
          if (fileId && Number(status.data?.size) === archive.length) return fileId;
          throw new BadRequestException("Google Drive returned an unexpected upload completion response");
        }
        const match = /^bytes=0-(\d+)$/.exec(String(status.headers.range ?? ""));
        offset = match ? Number(match[1]) + 1 : 0;
      }
    }
    throw new BadRequestException("Google Drive upload did not complete");
  }

  /** Integrity verification helper (sha256) usable by scheduled verification jobs. */
  verifyChecksum(buffer: Buffer, expected: string): boolean {
    const digest = createHash("sha256").update(buffer).digest();
    return digest.toString("base64") === expected || digest.toString("hex") === expected;
  }
}
