import { searchRows } from "../../common/elastic-search";
import { HOSTING_PRESETS, EXISTING_IMAGES, releaseChannel, parseUbuntuLts, OS_RELEASE_PAGES, parseOsReleasePage } from "./hosting-presets";
import { minecraftRuntime, isMinecraftImage, applyMinecraftMemory, installationRequestTimeout, loaderGameVersion } from "./minecraft-runtime";
import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import axios from "axios";
import { Model, Types } from "mongoose";
import { AuditService } from "../audit/audit.service";
import { ServicesService } from "../services/services.service";
import type { CreateServiceDto } from "../services/services.service";
import { Service, ServiceDocument } from "../services/service.schema";
import { NodesService } from "../nodes/nodes.service";
import { BackupsService } from "../backups/backups.service";
import { AuthUser } from "../../common/auth.decorators";
import { Software, SoftwareDocument } from "./software.schema";
import { SoftwareVersion, SoftwareVersionDocument } from "./software-version.schema";
import { SoftwareOperation, SoftwareOperationDocument } from "./software-operation.schema";
import { SoftwareSyncJob, SoftwareSyncJobDocument } from "./software-sync-job.schema";

type DiscoveredVersion = {
  version: string;
  releaseName?: string;
  releaseDate?: string;
  prerelease?: boolean;
  channel?: string;
  deprecated?: boolean;
  sourceUrl?: string;
  sourceId?: string;
  compatibility?: string[];
  metadata?: Record<string, unknown>;
  architectures?: string[];
  operatingSystems?: string[];
  compatible?: boolean;
  incompatibilityReasons?: string[];
  runtimeRequirements?: Record<string, unknown>;
  checksum?: string;
  signature?: string;
};

/** Built-in exact-version adapters may be used by customers without manual publishing.
 * A modified template is not implicitly trusted, and disabling the catalog entry still blocks it. */
export function officialMinecraftKind(software: Pick<Software, "identifier" | "category" | "serviceTypes" | "installationConfig">): string | undefined {
  const kind = ({ "minecraft-vanilla":"VANILLA", "minecraft-paper":"PAPER", "minecraft-purpur":"PURPUR", "minecraft-spigot":"SPIGOT", "minecraft-folia":"FOLIA", "minecraft-fabric":"FABRIC", "minecraft-quilt":"QUILT", "minecraft-forge":"FORGE", "minecraft-neoforge":"NEOFORGE" } as Record<string,string>)[software.identifier];
  const cfg = software.installationConfig;
  const env = cfg?.environment as Record<string, unknown> | undefined;
  if (!kind || software.category !== "minecraft" || !software.serviceTypes.includes("minecraft") ||
      cfg?.method !== "docker-image-template" || typeof cfg.imageTemplate !== "string" || !isMinecraftImage(cfg.imageTemplate) ||
      cfg.versionProbe !== "minecraft-log" || env?.TYPE !== kind || env?.VERSION !== "{version}" || env?.EULA !== "TRUE" ||
      Object.keys(env).some(key => !["TYPE", "VERSION", "EULA"].includes(key))) return undefined;
  return kind;
}

export function customerSoftwareAvailable(software: Software, serviceType: string): boolean {
  return software.enabled && software.serviceTypes.includes(serviceType) &&
    (software.customerAvailable || (serviceType === "minecraft" && !!officialMinecraftKind(software)));
}

@Injectable()
export class SoftwareService implements OnModuleInit, OnModuleDestroy {
  private syncTimer?: NodeJS.Timeout;
  constructor(
    @InjectModel(Software.name) private readonly catalog: Model<SoftwareDocument>,
    @InjectModel(Service.name) private readonly serviceRecords: Model<ServiceDocument>,
    @InjectModel(SoftwareVersion.name) private readonly versions: Model<SoftwareVersionDocument>,
    @InjectModel(SoftwareOperation.name) private readonly operations: Model<SoftwareOperationDocument>,
    @InjectModel(SoftwareSyncJob.name) private readonly syncJobs: Model<SoftwareSyncJobDocument>,
    private readonly services: ServicesService,
    private readonly nodes: NodesService,
    private readonly backups: BackupsService,
    private readonly audit: AuditService,
  ) {}

  private syncWorkerRunning = false;

  async onModuleInit() {
    try { await this.seedDefaultCatalog(); }
    catch (error) { console.error("[software-catalog] preset seeding failed:", error instanceof Error ? error.message : "unknown error"); }
    // MongoDB-backed jobs survive API restarts. The timer only wakes the
    // scheduler/worker; job state, retries and leases are persisted.
    this.syncTimer = setInterval(() => { void this.runSyncQueue(); }, 15_000);
    this.syncTimer.unref?.();
    void this.runSyncQueue();
  }

  private async seedDefaultCatalog() {
    const presets: Partial<Software>[] = [
      { name: "Minecraft Vanilla", identifier: "minecraft-vanilla", description: "Official Mojang vanilla server versions.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "minecraft-manifest", officialWebsite: "https://www.minecraft.net/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "VANILLA", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Paper", identifier: "minecraft-paper", description: "PaperMC versions for Minecraft. Uses the official PaperMC project metadata and startup-log verification.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "papermc", sourceConfig: { project: "paper" }, officialWebsite: "https://papermc.io/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "PAPER", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Folia", identifier: "minecraft-folia", description: "Folia versions from the official PaperMC project metadata.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "papermc", sourceConfig: { project: "folia" }, officialWebsite: "https://papermc.io/software/folia", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "FOLIA", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Purpur", identifier: "minecraft-purpur", description: "Purpur Minecraft versions from the official Purpur API.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "purpur", officialWebsite: "https://purpurmc.org/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "PURPUR", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Spigot", identifier: "minecraft-spigot", description: "Spigot-compatible Minecraft game versions. The container downloads the current compatible Spigot build for the selected game version.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "minecraft-manifest", officialWebsite: "https://www.spigotmc.org/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "SPIGOT", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Fabric", identifier: "minecraft-fabric", description: "Fabric game versions from the official Fabric Meta API.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "fabric-meta", officialWebsite: "https://fabricmc.net/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "FABRIC", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Quilt", identifier: "minecraft-quilt", description: "Quilt game versions from the official Quilt Meta API.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "quilt-meta", officialWebsite: "https://quiltmc.org/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "QUILT", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft Forge", identifier: "minecraft-forge", description: "Official Forge Maven version metadata. Select a Minecraft game version with a verified official loader coordinate.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "forge-maven", officialWebsite: "https://files.minecraftforge.net/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "FORGE", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Minecraft NeoForge", identifier: "minecraft-neoforge", description: "Official NeoForge Maven version metadata. Select a Minecraft game version with a verified official loader coordinate.", category: "minecraft", serviceTypes: ["minecraft"], sourceType: "neoforge-maven", officialWebsite: "https://neoforged.net/", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "NEOFORGE", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } },
      { name: "Node.js Runtime", identifier: "runtime-nodejs", description: "Official Node.js release versions for Discord bots, websites and backends.", category: "runtime", serviceTypes: ["nodejs", "discord", "website", "backend"], sourceType: "nodejs-index", officialWebsite: "https://nodejs.org/", requiredRuntime: "Node.js", installationConfig: { method: "docker-image-template", imageTemplate: "node:{version}-alpine", versionProbe: "nodejs-version" } },
      { name: "Python Runtime", identifier: "runtime-python", description: "Official CPython releases for bots, websites and backends.", category: "runtime", serviceTypes: ["python", "discord", "website", "backend"], sourceType: "python-releases", officialWebsite: "https://www.python.org/", requiredRuntime: "Python", installationConfig: { method: "docker-image-template", imageTemplate: "python:{version}-slim", versionProbe: "python-version" } },
      { name: "PHP Runtime", identifier: "runtime-php", description: "Official PHP releases for websites and backends.", category: "runtime", serviceTypes: ["website", "backend"], sourceType: "php-releases", sourceConfig: { majorVersion: "8.4" }, officialWebsite: "https://www.php.net/", requiredRuntime: "PHP", installationConfig: { method: "docker-image-template", imageTemplate: "php:{version}-fpm", versionProbe: "php-version" } },
      { name: "Go Runtime", identifier: "runtime-go", description: "Official Go releases for backend applications.", category: "runtime", serviceTypes: ["backend"], sourceType: "go-index", officialWebsite: "https://go.dev/", requiredRuntime: "Go", installationConfig: { method: "docker-image-template", imageTemplate: "golang:{version}", versionProbe: "go-version" } },
      { name: ".NET Runtime", identifier: "runtime-dotnet", description: "Microsoft .NET 8 release channel for backend applications.", category: "runtime", serviceTypes: ["backend"], sourceType: "dotnet-index", sourceConfig: { channelVersion: "8.0" }, officialWebsite: "https://dotnet.microsoft.com/", requiredRuntime: ".NET", installationConfig: { method: "docker-image-template", imageTemplate: "mcr.microsoft.com/dotnet/aspnet:{version}", versionProbe: "dotnet-version" } },
      { name: "Java Runtime (Temurin)", identifier: "runtime-java-temurin", description: "Official Eclipse Temurin Java releases. Catalog-only until a matching container tag convention is verified.", category: "runtime", serviceTypes: ["backend"], sourceType: "java-adoptium", officialWebsite: "https://adoptium.net/", requiredRuntime: "Java", installationConfig: {} },
      { name: "MongoDB Server", identifier: "database-mongodb", description: "Official MongoDB community server releases. Catalog-only until per-service database credentials and health checks are configured.", category: "database", serviceTypes: ["mongodb", "database"], sourceType: "mongodb-releases", officialWebsite: "https://www.mongodb.com/", installationConfig: {} },
      { name: "PostgreSQL", identifier: "database-postgresql", description: "Official PostgreSQL container tags. Admin review required before customer visibility.", category: "database", serviceTypes: ["database"], sourceType: "dockerhub-tags", sourceConfig: { repository: "library/postgres" }, officialWebsite: "https://www.postgresql.org/", installationConfig: {} },
      { name: "MySQL", identifier: "database-mysql", description: "Official MySQL container tags. Admin review required before customer visibility.", category: "database", serviceTypes: ["database"], sourceType: "dockerhub-tags", sourceConfig: { repository: "library/mysql" }, officialWebsite: "https://www.mysql.com/", installationConfig: {} },
      { name: "MariaDB", identifier: "database-mariadb", description: "Official MariaDB container tags. Admin review required before customer visibility.", category: "database", serviceTypes: ["database"], sourceType: "dockerhub-tags", sourceConfig: { repository: "library/mariadb" }, officialWebsite: "https://mariadb.org/", installationConfig: {} },
      { name: "Redis", identifier: "database-redis", description: "Official Redis container tags. Admin review required before customer visibility.", category: "database", serviceTypes: ["database"], sourceType: "dockerhub-tags", sourceConfig: { repository: "library/redis" }, officialWebsite: "https://redis.io/", installationConfig: {} },
      { name: "Custom Docker Application", identifier: "custom-docker-app", description: "Admin-defined Docker application template. Configure a verified image, runtime settings and health/version checks before enabling customer access.", category: "application", serviceTypes: ["custom", "docker"], sourceType: "manual", installationConfig: {} },
      { name: "Lavalink", identifier: "audio-lavalink", description: "Official Lavalink releases for audio nodes. Catalog-only until per-service Lavalink credentials/configuration are generated securely.", category: "application", serviceTypes: ["lavalink"], sourceType: "lavalink-releases", officialWebsite: "https://lavalink.dev/", installationConfig: {} },
      { name: "Ubuntu 24.04 OS Image", identifier: "os-ubuntu-2404", description: "Admin-only KVM/libvirt OS image metadata. Applying an image remains unavailable until a virtualization provider is installed.", category: "operating-system", serviceTypes: ["vps", "vds"], sourceType: "manual", officialWebsite: "https://ubuntu.com/", supportedOperatingSystems: ["linux"], supportedArchitectures: ["amd64"], installationConfig: { method: "virtualization-image", provider: "kvm-libvirt", imageId: "kvm/ubuntu-2404", minRamMb: 1024, architecture: "amd64" } },
      { name: "Debian 12 OS Image", identifier: "os-debian-12", description: "Admin-only KVM/libvirt OS image metadata. Applying an image remains unavailable until a virtualization provider is installed.", category: "operating-system", serviceTypes: ["vps", "vds"], sourceType: "manual", officialWebsite: "https://www.debian.org/", supportedOperatingSystems: ["linux"], supportedArchitectures: ["amd64"], installationConfig: { method: "virtualization-image", provider: "kvm-libvirt", imageId: "kvm/debian-12", minRamMb: 1024, architecture: "amd64" } },
    ];
    for (const preset of [...presets, ...HOSTING_PRESETS]) {
      await this.catalog.updateOne({ identifier: preset.identifier }, { $setOnInsert: { ...preset, enabled: true, customerAvailable: false, autoSync: false, autoPublish: false, syncFrequency: preset.syncFrequency ?? "manual", syncHistory: [] } }, { upsert: true });
      if (preset.identifier === "minecraft-forge" || preset.identifier === "minecraft-neoforge") {
        // Upgrade only the original empty built-in entries; preserve administrator configuration.
        await this.catalog.updateOne({identifier:preset.identifier,sourceType:preset.sourceType,"installationConfig.method":null},{$set:{installationConfig:preset.installationConfig,description:preset.description}});
      }
    }
    for(const [identifier,dockerImage] of Object.entries(EXISTING_IMAGES)) await this.catalog.updateOne({identifier,dockerImage:{$exists:false}},{$set:{dockerImage}});
  }
  onModuleDestroy() { if (this.syncTimer) clearInterval(this.syncTimer); }

  private async runSyncQueue() {
    if (this.syncWorkerRunning) return;
    this.syncWorkerRunning = true;
    try {
      await this.enqueueDueSyncs();
      await this.processOneSyncJob();
    } catch (error) {
      console.error("[software-sync-queue] worker tick failed:", error instanceof Error ? error.message : "unknown error");
    } finally {
      this.syncWorkerRunning = false;
    }
  }

  private async enqueueDueSyncs() {
    const now = new Date();
    const rows = await this.catalog.find({ autoSync: true, enabled: true, syncFrequency: { $in: ["6h", "12h", "24h", "7d"] } })
      .select("_id syncFrequency nextSyncAt lastSyncAttemptAt").lean();
    const intervals: Record<string, number> = { "6h": 21_600_000, "12h": 43_200_000, "24h": 86_400_000, "7d": 604_800_000 };
    for (const row of rows) {
      const interval = intervals[row.syncFrequency] ?? 0;
      if (!interval) continue;
      const dueAt = row.nextSyncAt
        ? new Date(row.nextSyncAt)
        : row.lastSyncAttemptAt
          ? new Date(new Date(row.lastSyncAttemptAt).getTime() + interval)
          : now;
      if (dueAt > now) continue;
      const bucket = Math.floor(now.getTime() / interval);
      const jobKey = `software-sync:${row._id.toString()}:${bucket}`;
      await this.syncJobs.updateOne(
        { jobKey },
        { $setOnInsert: { softwareId: row._id, jobKey, status: "queued", attempts: 0, maxAttempts: 5, runAt: now, leaseUntil: null } },
        { upsert: true },
      );
    }
  }

  private async processOneSyncJob() {
    const now = new Date();
    await this.syncJobs.updateMany(
      { status: "running", leaseUntil: { $lte: now }, $expr: { $gte: ["$attempts", "$maxAttempts"] } },
      { $set: { status: "failed", leaseUntil: null, completedAt: now, lastError: "Worker lease expired after the final attempt" } },
    );
    const job = await this.syncJobs.findOneAndUpdate(
      {
        $expr: { $lt: ["$attempts", "$maxAttempts"] },
        $or: [
          { status: { $in: ["queued", "retry"] }, runAt: { $lte: now } },
          { status: "running", leaseUntil: { $lte: now } },
        ],
      },
      { $set: { status: "running", leaseUntil: new Date(now.getTime() + 10 * 60_000), startedAt: now }, $inc: { attempts: 1 } },
      { new: true, sort: { runAt: 1, createdAt: 1 } },
    );
    if (!job) return;
    try {
      const result = await this.discover(job.softwareId.toString(), { id: "system", role: "owner" } as AuthUser);
      await this.syncJobs.updateOne({ _id: job._id }, { $set: {
        status: "completed", leaseUntil: null, completedAt: new Date(), lastError: "",
        discovered: result.discovered, imported: result.imported, skipped: result.skipped, failed: result.failed,
      } });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Version synchronization failed";
      const retryDelays = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 0];
      const delay = retryDelays[Math.min(job.attempts - 1, retryDelays.length - 1)];
      const terminal = job.attempts >= 5 || delay === 0;
      await this.syncJobs.updateOne({ _id: job._id }, { $set: {
        status: terminal ? "failed" : "retry", leaseUntil: null,
        runAt: new Date(Date.now() + delay), lastError: message,
        ...(terminal ? { completedAt: new Date() } : {}),
      } });
    }
  }

  async listSyncJobs() {
    return this.syncJobs.find().sort({ createdAt: -1 }).limit(100).populate("softwareId", "name identifier").lean();
  }

  async retrySyncJob(jobId: string, actor: AuthUser) {
    if (!Types.ObjectId.isValid(jobId)) throw new BadRequestException("Invalid sync job ID");
    const job = await this.syncJobs.findById(jobId);
    if (!job) throw new NotFoundException("Sync job not found");
    if (job.status === "running" || job.status === "completed") throw new BadRequestException("Only failed or waiting jobs can be retried");
    job.status = "queued";
    job.attempts = 0;
    job.runAt = new Date();
    job.leaseUntil = null;
    job.lastError = "";
    job.completedAt = undefined;
    await job.save();
    await this.audit.log({ actorId: actor.id, action: "software.sync.retry_requested", targetType: "software", targetId: job.softwareId.toString(), detail: job._id.toString(), sensitive: true });
    return job;
  }
  async searchIds(q: string) {
    const rows = await this.catalog.find().select("_id name identifier dockerImage description").sort({ name: 1 }).lean();
    const ranked = await searchRows("software", rows, q, row => String(row._id), row => [row.name, row.identifier, row.dockerImage, row.description]);
    return { ids: ranked.map(row => String(row._id)) };
  }

  async list() {
    const catalog = await this.catalog.find().sort({ name: 1 }).lean();
    if (!catalog.length) return catalog;
    const ids = catalog.map(item => item._id);
    const versions = await this.versions.find({ softwareId: { $in: ids } }).select("softwareId version recommended publicationStatus deprecated prerelease compatible releaseDate importedAt").sort({ releaseDate: -1, importedAt: -1 }).lean();
    const summary = new Map<string, { latestDiscoveredVersion: string | null; latestPublishedVersion: string | null; recommendedVersion: string | null; versionCount: number }>();
    for (const item of catalog) summary.set(item._id.toString(), { latestDiscoveredVersion: null, latestPublishedVersion: null, recommendedVersion: null, versionCount: 0 });
    const dateLessLatest=new Map<string,string>();
    for (const version of versions) {
      const entry = summary.get(version.softwareId.toString());
      if (!entry) continue;
      entry.versionCount++;
      if (!version.prerelease && !version.deprecated) {
        const key=version.softwareId.toString();
        if(!entry.latestDiscoveredVersion){entry.latestDiscoveredVersion=version.version;if(!version.releaseDate)dateLessLatest.set(key,version.version);}
        else if(!version.releaseDate&&dateLessLatest.has(key)&&version.version.localeCompare(dateLessLatest.get(key)!,undefined,{numeric:true})>0){entry.latestDiscoveredVersion=version.version;dateLessLatest.set(key,version.version);}
      }
      if (!entry.latestPublishedVersion && version.publicationStatus === "published" && !version.deprecated && !version.prerelease && version.compatible !== false) entry.latestPublishedVersion = version.version;
      if (version.recommended) entry.recommendedVersion = version.version;
    }
    return catalog.map(item => ({ ...item, ...summary.get(item._id.toString()) }));
  }

  listOperations() {
    return this.operations.find().sort({ createdAt: -1 }).limit(100).populate("serviceId", "name type").populate("softwareId", "name identifier").populate("requestedBy", "username").lean();
  }

  async create(input: Partial<Software>, actor: AuthUser) {
    if (!input.name?.trim() || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(input.identifier ?? "")) {
      throw new BadRequestException("Name and a valid lowercase identifier are required");
    }
    if (!Array.isArray(input.serviceTypes) || !input.serviceTypes.length) throw new BadRequestException("Choose at least one supported service type");
    this.validateSoftwareMetadata(input);
    this.validateSource(input.sourceType ?? "manual", input.sourceConfig ?? {});
    this.validateInstallation(input.installationConfig ?? {});
    const createFrequency = input.syncFrequency ?? "manual";
    if (!["manual", "6h", "12h", "24h", "7d"].includes(createFrequency)) throw new BadRequestException("Invalid sync frequency");
    if(input.autoSync)throw new BadRequestException("Create the entry and successfully sync its source manually before enabling scheduled synchronization");
    const software = await this.catalog.create({
      name: input.name.trim(), identifier: input.identifier, description: input.description ?? "",
      officialWebsite: input.officialWebsite ?? "", dockerImage: input.dockerImage ?? "", iconUrl: input.iconUrl ?? "",
      supportedOperatingSystems: input.supportedOperatingSystems ?? [], supportedArchitectures: input.supportedArchitectures ?? [],
      requiredRuntime: input.requiredRuntime ?? "", defaultVersion: input.defaultVersion ?? "",
      category: input.category ?? "runtime", serviceTypes: [...new Set(input.serviceTypes)],
      sourceType: input.sourceType ?? "manual", sourceConfig: input.sourceConfig ?? {}, installationConfig: input.installationConfig ?? {},
      enabled: input.enabled ?? true, customerAvailable: input.customerAvailable ?? true,
      autoSync: input.autoSync ?? false, syncFrequency: input.syncFrequency ?? "manual",
      autoPublish: input.autoPublish ?? false,
    });
    await this.audit.log({ actorId: actor.id, action: "software.created", targetType: "software", targetId: software._id.toString(), sensitive: true });
    return software;
  }

  async update(id: string, input: Partial<Software>, actor: AuthUser) {
    const software = await this.catalog.findById(id);
    if (!software) throw new NotFoundException("Software not found");
    if (input.sourceType || input.sourceConfig) this.validateSource(input.sourceType ?? software.sourceType, input.sourceConfig ?? software.sourceConfig);
    this.validateSoftwareMetadata(input);
    if (input.installationConfig) this.validateInstallation(input.installationConfig);
    const nextFrequency = input.syncFrequency ?? software.syncFrequency;
    const nextAutoSync = input.autoSync ?? software.autoSync;
    if(nextAutoSync&&(input.sourceType&&input.sourceType!==software.sourceType||input.sourceConfig&&JSON.stringify(input.sourceConfig)!==JSON.stringify(software.sourceConfig)))throw new BadRequestException("Disable scheduled sync before changing its source, then verify it manually");
    if(input.autoSync===true&&!software.autoSync&&(!software.lastSyncedAt||software.lastSyncStatus!=="success"||input.sourceType&&input.sourceType!==software.sourceType||input.sourceConfig&&JSON.stringify(input.sourceConfig)!==JSON.stringify(software.sourceConfig)))throw new BadRequestException("Successfully sync the configured source manually before enabling scheduled synchronization");
    if (!["manual", "6h", "12h", "24h", "7d"].includes(nextFrequency)) throw new BadRequestException("Invalid sync frequency");
    if (nextAutoSync && nextFrequency === "manual") throw new BadRequestException("Choose a sync frequency when automatic sync is enabled");
    if (input.serviceTypes !== undefined && (!Array.isArray(input.serviceTypes) || !input.serviceTypes.length || input.serviceTypes.some(value => typeof value !== "string" || !/^[a-z0-9_-]{2,32}$/.test(value)))) throw new BadRequestException("Choose valid service types");
    const allowed = ["name", "description", "officialWebsite", "dockerImage", "iconUrl", "supportedOperatingSystems", "supportedArchitectures", "requiredRuntime", "defaultVersion", "category", "serviceTypes", "sourceType", "sourceConfig", "installationConfig", "enabled", "customerAvailable", "autoSync", "syncFrequency", "autoPublish"] as const;
    for (const key of allowed) if (input[key] !== undefined) (software as any)[key] = input[key];
    await software.save();
    await this.audit.log({ actorId: actor.id, action: "software.updated", targetType: "software", targetId: id, sensitive: true });
    return software;
  }

  async removeSoftware(id: string, actor: AuthUser) {
    const software = await this.getSoftware(id);
    const inUse = await this.serviceRecords.countDocuments({ software: software.identifier });
    if (inUse > 0) throw new BadRequestException("This software is assigned to " + inUse + " service(s). Disable it instead of deleting it.");
    await this.versions.deleteMany({ softwareId: software._id });
    await software.deleteOne();
    await this.audit.log({ actorId: actor.id, action: "software.deleted", targetType: "software", targetId: id, sensitive: true });
    return { deleted: true };
  }

  async removeVersion(id: string, versionId: string, actor: AuthUser) {
    const software = await this.getSoftware(id);
    const version = await this.versions.findById(versionId);
    if (!version || version.softwareId.toString() !== software._id.toString()) throw new NotFoundException("Version not found");
    const inUse = await this.serviceRecords.countDocuments({ software: software.identifier, softwareVersion: version.version });
    if (inUse > 0) throw new BadRequestException("This version is currently used by " + inUse + " service(s) and cannot be deleted.");
    await version.deleteOne();
    if (software.recommendedVersionId?.toString() === version._id.toString()) { software.recommendedVersionId = null as never; await software.save(); }
    await this.audit.log({ actorId: actor.id, action: "software.version.deleted", targetType: "software-version", targetId: versionId, sensitive: true });
    return { deleted: true };
  }
  async listVersions(id: string, requestedPage = 1, requestedLimit = 50) {
    await this.getSoftware(id);
    const page = Number.isFinite(requestedPage) ? Math.max(1, Math.floor(requestedPage)) : 1;
    const limit = Number.isFinite(requestedLimit) ? Math.min(100, Math.max(1, Math.floor(requestedLimit))) : 50;
    const filter = { softwareId: new Types.ObjectId(id) };
    const [items, total] = await Promise.all([
      this.versions.find(filter).sort({ releaseDate: -1, version: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.versions.countDocuments(filter),
    ]);
    return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }

  async addVersion(id: string, input: Partial<SoftwareVersion>, actor: AuthUser) {
    const software = await this.getSoftware(id);
    if (!input.version?.trim() || input.version.length > 100) throw new BadRequestException("A version identifier is required");
    if (input.sourceUrl) {
      try { const source = new URL(input.sourceUrl); if (source.protocol !== "https:") throw new Error("https required"); }
      catch { throw new BadRequestException("Version source URL must use HTTPS"); }
    }
    for (const key of ["architectures", "operatingSystems", "compatibility"] as const) {
      const values = input[key];
      if (values !== undefined && (!Array.isArray(values) || values.length > 20 || values.some(value => typeof value !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(value)))) throw new BadRequestException("Version compatibility metadata is invalid");
    }
    if (input.runtimeRequirements !== undefined && (!input.runtimeRequirements || typeof input.runtimeRequirements !== "object" || Array.isArray(input.runtimeRequirements) || JSON.stringify(input.runtimeRequirements).length > 4096)) throw new BadRequestException("Runtime requirements metadata is invalid");
    if (input.checksum !== undefined && (typeof input.checksum !== "string" || input.checksum.length > 256)) throw new BadRequestException("Checksum is too long");
    if (input.signature !== undefined && (typeof input.signature !== "string" || input.signature.length > 4096)) throw new BadRequestException("Signature metadata is too long");
    const existing = await this.versions.findOne({ softwareId: software._id, version: input.version.trim() });
    if (existing) throw new BadRequestException("That version already exists");
    const version = await this.versions.create({
      softwareId: software._id, version: input.version.trim(), releaseName: input.releaseName ?? "",
      releaseDate: input.releaseDate, channel: releaseChannel(input.version,!!input.prerelease,input.channel==="lts"), prerelease: !["stable","lts"].includes(releaseChannel(input.version,!!input.prerelease,input.channel==="lts")),
      recommended: false, deprecated: false, publicationStatus: "pending", sourceUrl: input.sourceUrl ?? "",
      compatibility: input.compatibility ?? [], architectures: input.architectures ?? [], operatingSystems: input.operatingSystems ?? [],
      compatible: input.compatible ?? this.assessCompatibility(software, input).compatible,
      incompatibilityReasons: input.incompatibilityReasons ?? this.assessCompatibility(software, input).incompatibilityReasons,
      runtimeRequirements: input.runtimeRequirements ?? {}, checksum: input.checksum ?? "", signature: input.signature ?? "", metadata: input.metadata ?? {}, importedAt: new Date(),
    });
    await this.audit.log({ actorId: actor.id, action: "software.version.added", targetType: "software-version", targetId: version._id.toString(), sensitive: true });
    return version;
  }

  async previewVersions(id: string, actor: AuthUser) {
    const software = await this.getSoftware(id);
    const discovered = await this.fetchSource(software);
    const identifiers = discovered.map(item => item.version).filter(Boolean);
    const existing = await this.versions.find({ softwareId: software._id, version: { $in: identifiers } }).select("version").lean();
    const existingSet = new Set(existing.map(item => item.version));
    const unique = new Map<string, DiscoveredVersion>();
    for (const item of discovered) if (item.version && item.version.length <= 100 && !unique.has(item.version)) unique.set(item.version, item);
    const preview = [...unique.values()].map(item => ({ ...item, ...this.assessCompatibility(software, item), alreadyImported: existingSet.has(item.version) }));
    software.discoveryPreview = preview as unknown as Record<string, unknown>[];
    software.discoveryPreviewAt = new Date();
    await software.save();
    await this.audit.log({ actorId: actor.id, action: "software.versions.previewed", targetType: "software", targetId: id, detail: "discovered=" + preview.length, sensitive: true });
    return { discovered: preview.length, newVersions: preview.filter(item => !item.alreadyImported).length, existingVersions: preview.filter(item => item.alreadyImported).length, versions: preview };
  }

  async importPreviewVersions(id: string, versionNames: string[] | undefined, importAll: boolean, actor: AuthUser) {
    const software = await this.getSoftware(id);
    if (!software.discoveryPreviewAt || Date.now() - software.discoveryPreviewAt.getTime() > 24 * 60 * 60_000) throw new BadRequestException("Version preview expired. Fetch versions again.");
    const preview = software.discoveryPreview as unknown as (DiscoveredVersion & { alreadyImported?: boolean })[];
    const selected = importAll ? preview : preview.filter(item => Array.isArray(versionNames) && versionNames.includes(item.version));
    if (!selected.length || selected.length > 1000) throw new BadRequestException("Select between 1 and 1,000 discovered versions");
    let imported = 0, skipped = 0, failed = 0;
    for (const item of selected) {
      try {
        if (!item.version || item.version.length > 100) { failed++; continue; }
        const compatibility = this.assessCompatibility(software, item);
        const result = await this.versions.updateOne({ softwareId: software._id, version: item.version }, { $setOnInsert: {
          softwareId: software._id, version: item.version, releaseName: item.releaseName ?? "", releaseDate: item.releaseDate ? new Date(item.releaseDate) : undefined,
          channel: item.channel ?? releaseChannel(item.version, item.prerelease, !!item.metadata?.lts), deprecated: !!item.deprecated, prerelease: !!item.prerelease, publicationStatus: software.autoPublish && software.installationConfig?.method==="docker-image-template" && !item.prerelease && !item.deprecated && item.compatible !== false && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(item.version) && typeof item.sourceUrl === "string" && item.sourceUrl.startsWith("https://") && item.metadata?.incomplete !== true ? "published" : "pending",
          sourceUrl: item.sourceUrl ?? "", sourceId: item.sourceId ?? "", compatibility: item.compatibility ?? [],
          architectures: item.architectures ?? [], operatingSystems: item.operatingSystems ?? [],
          ...this.assessCompatibility(software, item), runtimeRequirements: item.runtimeRequirements ?? {},
          checksum: item.checksum ?? (typeof item.metadata?.checksum === "string" ? item.metadata.checksum : ""), signature: item.signature ?? "",
          metadata: item.metadata ?? {}, importedAt: new Date(),
        } }, { upsert: true });
        if (result.upsertedCount) imported++; else {
          if(item.deprecated===true&&["ubuntu-lts","os-release-page"].includes(software.sourceType))await this.versions.updateOne({softwareId:software._id,version:item.version},{$set:{deprecated:true}});
          if(software.sourceType==="dockerhub-tags"&&item.metadata?.digest)await this.versions.updateOne({softwareId:software._id,version:item.version},{$set:{metadata:item.metadata,architectures:item.architectures??[],operatingSystems:item.operatingSystems??[],sourceId:item.sourceId??""}});
          skipped++;
        }
      } catch { failed++; }
    }
    software.lastSyncedAt = new Date(); software.lastSyncAttemptAt = new Date(); software.lastSyncStatus = failed ? "partial" : "success";
    const syncIntervals: Record<string, number> = { "6h": 21600000, "12h": 43200000, "24h": 86400000, "7d": 604800000 };
    software.nextSyncAt = software.autoSync && syncIntervals[software.syncFrequency] ? new Date(Date.now() + syncIntervals[software.syncFrequency]) : undefined;
    software.syncHistory.push({ startedAt: software.discoveryPreviewAt, completedAt: new Date(), status: software.lastSyncStatus, discovered: selected.length, imported, skipped, failed });
    software.syncHistory = software.syncHistory.slice(-50); software.discoveryPreview = []; software.discoveryPreviewAt = undefined;
    await software.save();
    await this.audit.log({ actorId: actor.id, action: "software.versions.imported", targetType: "software", targetId: id, detail: "imported=" + imported + " skipped=" + skipped + " failed=" + failed, sensitive: true });
    return { discovered: selected.length, imported, skipped, failed };
  }
  async discover(id: string, actor: AuthUser) {
    const software = await this.getSoftware(id);
    const startedAt = new Date();
    software.lastSyncAttemptAt = startedAt;
    await software.save();
    try {
      const discovered = await this.fetchSource(software);
      let imported = 0, skipped = 0, failed = 0;
      for (const item of discovered) {
        try {
          if (!item.version || item.version.length > 100) { failed++; continue; }
          const compatibility = this.assessCompatibility(software, item);
          const result = await this.versions.updateOne(
            { softwareId: software._id, version: item.version },
            { $setOnInsert: {
              softwareId: software._id, version: item.version, releaseName: item.releaseName ?? "",
              releaseDate: item.releaseDate ? new Date(item.releaseDate) : undefined,
              channel: item.channel ?? releaseChannel(item.version, item.prerelease, !!item.metadata?.lts), deprecated: !!item.deprecated, prerelease: !!item.prerelease,
              publicationStatus: software.autoPublish && software.installationConfig?.method==="docker-image-template" && !item.prerelease && !item.deprecated && compatibility.compatible && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(item.version) && typeof item.sourceUrl === "string" && item.sourceUrl.startsWith("https://") && item.metadata?.incomplete !== true ? "published" : "pending",
              sourceUrl: item.sourceUrl ?? "", sourceId: item.sourceId ?? "",
              compatibility: item.compatibility ?? [], architectures: item.architectures ?? [], operatingSystems: item.operatingSystems ?? [],
              ...this.assessCompatibility(software, item), runtimeRequirements: item.runtimeRequirements ?? {},
              checksum: item.checksum ?? (typeof item.metadata?.checksum === "string" ? item.metadata.checksum : ""), signature: item.signature ?? "", metadata: item.metadata ?? {}, importedAt: new Date(),
            } },
            { upsert: true },
          );
          if (result.upsertedCount) imported++; else {
          if(item.deprecated===true&&["ubuntu-lts","os-release-page"].includes(software.sourceType))await this.versions.updateOne({softwareId:software._id,version:item.version},{$set:{deprecated:true}});
          if(software.sourceType==="dockerhub-tags"&&item.metadata?.digest)await this.versions.updateOne({softwareId:software._id,version:item.version},{$set:{metadata:item.metadata,architectures:item.architectures??[],operatingSystems:item.operatingSystems??[],sourceId:item.sourceId??""}});
          skipped++;
        }
        } catch { failed++; }
      }
      software.lastSyncedAt = new Date();
      const intervals: Record<string, number> = { "6h": 21600000, "12h": 43200000, "24h": 86400000, "7d": 604800000 };
      software.nextSyncAt = software.autoSync && intervals[software.syncFrequency] ? new Date(Date.now() + intervals[software.syncFrequency]) : undefined;
      software.lastSyncStatus = failed ? "partial" : "success";
      software.syncHistory.push({ startedAt, completedAt: new Date(), status: software.lastSyncStatus, discovered: discovered.length, imported, skipped, failed });
      software.syncHistory = software.syncHistory.slice(-50);
      await software.save();
      await this.audit.log({ actorId: actor.id === "system" ? undefined : actor.id, action: "software.versions.discovered", targetType: "software", targetId: id, detail: `discovered=${discovered.length} imported=${imported} skipped=${skipped} failed=${failed}`, sensitive: true });
      return { discovered: discovered.length, imported, skipped, failed, versions: discovered };
    } catch (error) {
      software.lastSyncStatus = "failed";
      const retryIntervals: Record<string, number> = { "6h": 21600000, "12h": 43200000, "24h": 86400000, "7d": 604800000 };
      software.nextSyncAt = software.autoSync && retryIntervals[software.syncFrequency] ? new Date(Date.now() + retryIntervals[software.syncFrequency]) : undefined;
      software.syncHistory.push({ startedAt, completedAt: new Date(), status: "failed", error: error instanceof Error ? error.message.slice(0, 500) : "Source request failed" });
      software.syncHistory = software.syncHistory.slice(-50);
      await software.save();
      await this.audit.log({ actorId: actor.id === "system" ? undefined : actor.id, action: "software.sync.failed", targetType: "software", targetId: id, detail: error instanceof Error ? error.message.slice(0, 500) : "Source request failed", sensitive: true });
      throw new BadRequestException("Version discovery failed. Existing catalog entries were retained.");
    }
  }

  async bulkUpdateVersions(id: string, versionIds: string[], action: string, actor: AuthUser) {
    await this.getSoftware(id);
    if (!Array.isArray(versionIds) || versionIds.length < 1 || versionIds.length > 200 || versionIds.some(v => !Types.ObjectId.isValid(v))) throw new BadRequestException("Select between 1 and 200 valid versions");
    const ids = [...new Set(versionIds)].map(v => new Types.ObjectId(v));
    const validCount = await this.versions.countDocuments({ softwareId: id, _id: { $in: ids } });
    if (validCount !== ids.length) throw new BadRequestException("One or more selected versions do not belong to this software entry");
    const update: Record<string, unknown> = {};
    if (action === "publish") {
      const incompatibleCount = await this.versions.countDocuments({ softwareId: id, _id: { $in: ids }, compatible: false });
      if (incompatibleCount) throw new BadRequestException("Incompatible versions cannot be published to customers");
      update.publicationStatus = "published";
    }
    else if (action === "disable") update.publicationStatus = "disabled";
    else if (action === "pending") update.publicationStatus = "pending";
    else if (action === "deprecate") update.deprecated = true;
    else if (action === "undeprecate") update.deprecated = false;
    else if (action === "recommend" && ids.length === 1) { await this.versions.updateMany({ softwareId: id }, { $set: { recommended: false } }); await this.catalog.updateOne({ _id: id }, { $set: { recommendedVersionId: ids[0] } }); update.recommended = true; }
    else throw new BadRequestException("Unsupported bulk action");
    const result = await this.versions.updateMany({ softwareId: id, _id: { $in: ids } }, { $set: update });
    await this.audit.log({ actorId: actor.id, action: "software.versions.bulk_updated", targetType: "software", targetId: id, detail: "action=" + action + " modified=" + result.modifiedCount, sensitive: true });
    return { matched: result.matchedCount, modified: result.modifiedCount };
  }
  async setVersion(id: string, versionId: string, input: Partial<SoftwareVersion> & { publicationStatus?: string; deprecated?: boolean; recommended?: boolean }, actor: AuthUser) {
    const software = await this.getSoftware(id);
    if (input.publicationStatus && !["pending", "published", "disabled"].includes(input.publicationStatus)) throw new BadRequestException("Invalid publication status");
    const version = await this.versions.findById(versionId);
    if (!version || version.softwareId.toString() !== software._id.toString()) throw new NotFoundException("Version not found");
    if (input.releaseName !== undefined) version.releaseName = String(input.releaseName).slice(0, 200);
    if (input.releaseDate !== undefined) {
      const date = input.releaseDate ? new Date(input.releaseDate) : undefined;
      if (date && Number.isNaN(date.getTime())) throw new BadRequestException("Invalid release date");
      version.releaseDate = date;
    }
    if (input.channel !== undefined) version.channel = String(input.channel).slice(0, 40);
    if (input.prerelease !== undefined) version.prerelease = !!input.prerelease;
    const inferred=releaseChannel(version.version,version.prerelease,version.channel==="lts");
    if(!["stable","lts"].includes(inferred)){version.channel=inferred;version.prerelease=true;}
    if (input.sourceUrl !== undefined) {
      if (input.sourceUrl) { try { const url = new URL(input.sourceUrl); if (url.protocol !== "https:") throw new Error("https required"); } catch { throw new BadRequestException("Version source URL must use HTTPS"); } }
      version.sourceUrl = input.sourceUrl;
    }
    for (const key of ["architectures", "operatingSystems", "compatibility"] as const) {
      if (input[key] !== undefined) {
        const values = input[key] as string[];
        if (!Array.isArray(values) || values.length > 20 || values.some(value => typeof value !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(value))) throw new BadRequestException("Version compatibility metadata is invalid");
        (version as any)[key] = values;
      }
    }
    if (input.runtimeRequirements !== undefined) {
      if (!input.runtimeRequirements || typeof input.runtimeRequirements !== "object" || Array.isArray(input.runtimeRequirements) || JSON.stringify(input.runtimeRequirements).length > 4096) throw new BadRequestException("Runtime requirements metadata is invalid");
      version.runtimeRequirements = input.runtimeRequirements;
    }
    if (input.checksum !== undefined) { if (typeof input.checksum !== "string" || input.checksum.length > 256) throw new BadRequestException("Checksum is too long"); version.checksum = input.checksum; }
    if (input.signature !== undefined) { if (typeof input.signature !== "string" || input.signature.length > 4096) throw new BadRequestException("Signature metadata is too long"); version.signature = input.signature; }
    const assessment = this.assessCompatibility(software, version);
    version.compatible = assessment.compatible;
    version.incompatibilityReasons = assessment.incompatibilityReasons;
    if (input.publicationStatus === "published" && version.compatible === false) throw new BadRequestException("Incompatible versions cannot be published to customers");
    if (input.recommended) { await this.versions.updateMany({ softwareId: id }, { $set: { recommended: false } }); await this.catalog.updateOne({ _id: id }, { $set: { recommendedVersionId: version._id } }); }
    else if (input.recommended === false) await this.catalog.updateOne({ _id: id, recommendedVersionId: version._id }, { $set: { recommendedVersionId: null } });
    if (input.publicationStatus !== undefined) version.publicationStatus = input.publicationStatus;
    if (input.deprecated !== undefined) version.deprecated = input.deprecated;
    if (input.recommended !== undefined) version.recommended = input.recommended;
    await version.save();
    await this.audit.log({ actorId: actor.id, action: "software.version.updated", targetType: "software-version", targetId: versionId, sensitive: true });
    return version;
  }

  async cleanupPreviousContainer(operationId: string, actor: AuthUser) {
    if (!Types.ObjectId.isValid(operationId)) throw new BadRequestException("Invalid operation ID");
    const operation = await this.operations.findById(operationId);
    if (!operation || operation.status !== "completed") throw new NotFoundException("Completed software operation not found");
    const verification = operation.verification ?? {};
    if (verification.previousContainerRemoved === true) return operation;
    const previousContainerName = String(verification.previousContainerName ?? "");
    const dockerImage = String(verification.installedImage ?? "");
    if (!previousContainerName || !dockerImage) throw new BadRequestException("This operation has no pending container cleanup");
    const service = await this.services.get(operation.serviceId.toString(), actor);
    const node = await this.nodes.get(service.nodeId.toString());
    const result = await this.nodes.agentCall(node, "/services/" + service._id.toString() + "/upgrade-commit", { dockerImage, previousContainerName }, "POST", 60_000) as { status?: string; previousContainerRemoved?: boolean };
    if (result.status !== "committed" || !result.previousContainerRemoved) throw new BadRequestException("Previous container cleanup is still pending; it has been retained for safety");
    operation.verification = { ...verification, previousContainerRemoved: true };
    operation.warning = "";
    await operation.save();
    await this.audit.log({ actorId: actor.id, action: "software.service.upgrade_cleanup_completed", targetType: "service", targetId: operation.serviceId.toString(), detail: operationId, sensitive: true });
    return operation;
  }
  private async verifiedDockerTag(software:SoftwareDocument,version:SoftwareVersionDocument,nodeId:string,image:string):Promise<string>{
    if(software.sourceType!=="dockerhub-tags")return image;
    const repository=software.sourceConfig.repository;
    const expected=repository.replace(/^library\//,"")+":"+version.version;
    if(image!==expected&&image!==repository+":"+version.version)throw new BadRequestException("Docker installer must match the synchronized upstream repository and exact tag");
    const digest=version.metadata?.digest;
    if(typeof digest!=="string"||!/^sha256:[a-f0-9]{64}$/.test(digest))throw new BadRequestException("Sync a Docker tag with a verified manifest digest before installing");
    const node=await this.nodes.get(nodeId);
    const aliases:Record<string,string>={x86_64:"amd64",x64:"amd64",aarch64:"arm64"};
    const architecture=String(node.architecture??"").toLowerCase();
    const platform=aliases[architecture]??architecture;
    if(!platform||!Array.isArray(version.metadata?.linuxArchitectures)||!version.metadata.linuxArchitectures.includes(platform))throw new BadRequestException("Docker tag has no verified compatible Linux architecture for this node");
    return repository.replace(/^library\//,"")+"@"+digest;
  }
  private async assertNodeOsCompatibility(software: SoftwareDocument, nodeId: string) {
    const supportedOs = software.supportedOperatingSystems ?? [];
    const supportedArchitectures = software.supportedArchitectures ?? [];
    if (!supportedOs.length && !supportedArchitectures.length) return;
    const node = await this.nodes.get(nodeId);
    if (supportedOs.length) {
      const actualOs = String(node.detectedOs || node.os || "").trim().toLowerCase();
      if (!actualOs) throw new BadRequestException("The hosting node operating system is unknown, so this software's OS compatibility cannot be verified");
      const supported = supportedOs.map(value => value.trim().toLowerCase());
      const matches = supported.some(value => {
        const normalized = value.replace(/[_-]/g, " ");
        if (normalized === "linux") return ["linux", "ubuntu", "debian"].includes(actualOs);
        return normalized === actualOs || normalized.startsWith(actualOs + " ") || actualOs.startsWith(normalized + " ");
      });
      if (!matches) throw new BadRequestException("This software does not support the operating system installed on the selected hosting node");
    }
    if (supportedArchitectures.length) {
      const actualArchitecture = String(node.architecture || "").trim().toLowerCase();
      if (!actualArchitecture) throw new BadRequestException("The hosting node architecture is unknown, so this software's architecture compatibility cannot be verified");
      const aliases: Record<string, string> = { x86_64: "amd64", x64: "amd64", aarch64: "arm64" };
      const actual = aliases[actualArchitecture] ?? actualArchitecture;
      const supported = supportedArchitectures.map(value => value.trim().toLowerCase()).map(value => aliases[value] ?? value);
      if (!supported.includes(actual)) throw new BadRequestException("This software does not support the architecture of the selected hosting node");
    }
  }

  async createServiceFromCatalog(input: Omit<CreateServiceDto, "dockerImage" | "software" | "softwareVersion" | "versionProbe" | "expectedVersion"> & { softwareId: string; versionId: string; backgroundInstall?: boolean }, actor: AuthUser) {
    const serviceType = String(input.type ?? "").toLowerCase();
    if (["vps", "vds"].includes(serviceType)) throw new BadRequestException("VPS/VDS OS provisioning requires the unavailable KVM/libvirt provider");
    if (!Types.ObjectId.isValid(input.softwareId) || !Types.ObjectId.isValid(input.versionId)) throw new BadRequestException("Choose a valid catalog software and version");
    const [software, version] = await Promise.all([this.catalog.findById(input.softwareId), this.versions.findById(input.versionId)]);
    if (!software) throw new NotFoundException("Software catalog entry not found");
    if (!version) throw new NotFoundException("Software version not found");
    if (version.softwareId.toString() !== software._id.toString()) throw new BadRequestException("Selected version does not belong to the selected software");
    if (software.category==="operating-system"||software.category==="vps-hosting") throw new BadRequestException("OS catalog entries require a virtualization provider");
    if (!software.enabled || !software.serviceTypes.includes(serviceType)) throw new BadRequestException("This software is not enabled for the selected service type");
    if (version.publicationStatus !== "published" || version.deprecated || version.compatible === false) throw new BadRequestException("Choose a published, non-deprecated and compatible version");
    await this.assertNodeOsCompatibility(software, input.nodeId);
    const config = software.installationConfig ?? {};
    const template = config.imageTemplate;
    const environment = (config.environment ?? {}) as Record<string, string>;
    const hasImageVersion = typeof template === "string" && template.includes("{version}");
    const hasEnvironmentVersion = Object.values(environment).some(value => typeof value === "string" && value.includes("{version}"));
    if (config.method !== "docker-image-template" || typeof template !== "string" || (!hasImageVersion && !hasEnvironmentVersion)) throw new BadRequestException("This catalog entry has no verified Docker installation adapter");
    const safeVersion = version.version.replace(/[^A-Za-z0-9_.-]/g, "");
    if (!safeVersion || safeVersion !== version.version) throw new BadRequestException("The selected version cannot be safely used in a container tag");
    let dockerImage = template.replaceAll("{version}", safeVersion);
    dockerImage=await this.verifiedDockerTag(software,version,input.nodeId,dockerImage);
    if (!/^[A-Za-z0-9._:/@-]+$/.test(dockerImage)) throw new BadRequestException("Configured container image is invalid");
    const resolvedEnvironment = Object.fromEntries(Object.entries(environment).map(([key, value]) => [key, value.replaceAll("{version}", safeVersion)]));
    if (serviceType === "minecraft" && isMinecraftImage(dockerImage)) {
      dockerImage = await minecraftRuntime(safeVersion, resolvedEnvironment.TYPE ?? "VANILLA", resolvedEnvironment);
      applyMinecraftMemory(resolvedEnvironment, input.ramMb);
    }
    const versionProbe = typeof config.versionProbe === "string" ? config.versionProbe : "";
    if (hasEnvironmentVersion && !hasImageVersion && !versionProbe) throw new BadRequestException("This installer requires a version verification probe");
    const startedAt = new Date();
    const { backgroundInstall, ...serviceInput } = input;
    const operation = backgroundInstall === true ? { id: new Types.ObjectId(), softwareId: software._id, versionId: version._id, requestedBy: new Types.ObjectId(actor.id) } : undefined;
    const result = await this.services.create({ ...serviceInput, startupCommand: Array.isArray(config.startupCommand)?config.startupCommand as string[]:serviceInput.startupCommand, dockerImage, envVars: resolvedEnvironment, software: software.identifier, softwareVersion: version.version, versionProbe, expectedVersion: versionProbe === "java-version" ? safeVersion.split("+")[0] : safeVersion }, actor, operation);
    if (operation) return result; // The durable job writes the final operation history.
    const completedAt = new Date();
    const installSucceeded = result.status === "online";
    await this.operations.create({
      serviceId: result._id, requestedBy: new Types.ObjectId(actor.id), softwareId: software._id, versionId: version._id,
      previousSoftware: "", previousVersion: "", requestedSoftware: software.identifier, requestedVersion: version.version,
      status: installSucceeded ? "completed" : "failed", progress: installSucceeded ? 100 : 0,
      error: installSucceeded ? "" : ([...result.activity].reverse().find(item => item.action === "install" && !item.ok)?.detail ?? "Initial installation did not complete; service status: " + result.status),
      warning: versionProbe ? "" : "Container/image verified without an application-specific version probe",
      verification: { containerId: result.containerId ?? "", installedImage: dockerImage, containerRunning: installSucceeded, versionProbe: versionProbe || null, versionVerified: versionProbe ? installSucceeded : null },
      startedAt, completedAt,
    });
    await this.audit.log({ actorId: actor.id, action: "software.service.initial_install_requested", targetType: "service", targetId: result._id.toString(), detail: software.identifier + "@" + version.version + " status=" + result.status, sensitive: true });
    return result;
  }
  async listServiceOperations(serviceId: string, actor: AuthUser) {
    await this.services.get(serviceId, actor,"software");
    return this.operations.find({ serviceId }).sort({ createdAt: -1 }).limit(50).lean();
  }

  async changeServiceSoftware(serviceId: string, softwareId: string, versionId: string, actor: AuthUser) {
    const service = await this.services.get(serviceId, actor,"software");
    if (["vps", "vds"].includes(service.type.toLowerCase())) throw new BadRequestException("VPS/VDS operating systems can only be changed by an authorized administrator through the OS management workflow");
    if (service.replacementAllocationId || service.installationQueuedAt || service.deletionPending || service.subscriptionStatus !== "active" || service.status === "suspended") throw new BadRequestException("This service is not active");
    if (["installing", "updating", "starting", "stopping", "restarting"].includes(service.status)) throw new BadRequestException("Wait for the current service operation to finish first");
    if (!Types.ObjectId.isValid(softwareId) || !Types.ObjectId.isValid(versionId)) throw new BadRequestException("Invalid software or version");
    const [software, version] = await Promise.all([this.catalog.findById(softwareId), this.versions.findById(versionId)]);
    if (!software) throw new NotFoundException("Software not found");
    if (!version || version.softwareId.toString() !== software._id.toString()) throw new NotFoundException("Software version not found");
    if (!customerSoftwareAvailable(software, service.type)) throw new BadRequestException("This software is not available for this service type");
    if (version.publicationStatus !== "published" || version.deprecated) throw new BadRequestException("This version is not available for new installations");
    if (version.compatible === false) throw new BadRequestException("This software version is incompatible with the configured service platform");
    await this.assertNodeOsCompatibility(software, service.nodeId.toString());
    const template = software.installationConfig?.imageTemplate;
    const configuredEnvironment = (software.installationConfig?.environment ?? {}) as Record<string, string>;
    const hasImageVersion = typeof template === "string" && template.includes("{version}");
    const hasEnvironmentVersion = Object.values(configuredEnvironment).some(value => typeof value === "string" && value.includes("{version}"));
    if (software.installationConfig?.method !== "docker-image-template" || typeof template !== "string" || (!hasImageVersion && !hasEnvironmentVersion)) throw new BadRequestException("This catalog entry has no verified installation adapter yet");
    const safeVersion = version.version.replace(/[^A-Za-z0-9_.-]/g, "");
    if (!safeVersion || safeVersion !== version.version) throw new BadRequestException("The selected version cannot be safely used as a container tag");
    let dockerImage = template.replaceAll("{version}", safeVersion);
    dockerImage=await this.verifiedDockerTag(software,version,service.nodeId.toString(),dockerImage);
    if (!/^[A-Za-z0-9._:/@-]+$/.test(dockerImage)) throw new BadRequestException("Configured container image is invalid");
    const resolvedEnvironment = Object.fromEntries(Object.entries(configuredEnvironment).map(([key, value]) => [key, value.replaceAll("{version}", safeVersion)]));
    if (service.type === "minecraft" && isMinecraftImage(dockerImage)) {
      dockerImage = await minecraftRuntime(safeVersion, resolvedEnvironment.TYPE ?? "VANILLA", resolvedEnvironment);
      applyMinecraftMemory(resolvedEnvironment, service.ramMb);
    }
    const versionProbe = typeof software.installationConfig?.versionProbe === "string" ? software.installationConfig.versionProbe : "";
    const beforeStatus = service.status;
    const previousState = { dockerImage: service.dockerImage, software: service.software, softwareVersion: service.softwareVersion, containerId: service.containerId, envVars: service.envVars, versionProbe: service.versionProbe, expectedVersion: service.expectedVersion };
    let agentNode: any;
    let agentUpgrade: any;
    let serviceStateSaved = false;
    let upgradeLocked = false;
    const operation = await this.operations.create({
      serviceId: service._id, requestedBy: new Types.ObjectId(actor.id), softwareId: software._id, versionId: version._id,
      previousSoftware: service.software ?? "", previousVersion: service.softwareVersion ?? "",
      requestedSoftware: software.identifier, requestedVersion: version.version, status: "backing-up", progress: 5, startedAt: new Date(),
    });
    try {
      const backup = await this.backups.create(serviceId, actor, "pre-update", "local", false, "software");
      if (backup.status !== "completed") throw new BadRequestException("Pre-update backup failed; the existing service was not changed");
      operation.backupId = backup._id.toString();
      const stateLock = await service.$model("Service").updateOne({ _id:service._id, status:beforeStatus, deletionPending:{$ne:true} }, { $set: { status: "updating", containerAbsentVerified: false } });
      if (!stateLock.matchedCount) throw new BadRequestException("Service was removed during backup");
      upgradeLocked = true;
      service.status = "updating"; service.containerAbsentVerified = false; await service.save();
      operation.status = "updating"; operation.progress = 25; await operation.save();
      agentNode = await this.nodes.get(service.nodeId.toString());
      agentUpgrade = await this.nodes.agentCall(agentNode, "/services/" + service._id.toString() + "/upgrade", {
        dockerImage, cpuPercent: service.cpuPercent, ramMb: service.ramMb, diskGb: service.diskGb,
        startupCommand: service.startupCommand ?? [], env: resolvedEnvironment,
        versionProbe, expectedVersion: versionProbe === "java-version" ? safeVersion.split("+")[0] : safeVersion,
      }, "POST", installationRequestTimeout(dockerImage, versionProbe) + 5 * 60_000);
      operation.status = "verifying"; operation.progress = 85; await operation.save();
      if (agentUpgrade.status !== "online" || !agentUpgrade.running || agentUpgrade.installedImage !== dockerImage || !agentUpgrade.containerId || !agentUpgrade.previousContainerName || (versionProbe !== "" && agentUpgrade.versionVerified !== true) || (Object.keys(resolvedEnvironment).length > 0 && agentUpgrade.environmentVerified !== true)) throw new BadRequestException("Node Agent did not verify the requested application version, replacement container, and rollback state");
      service.dockerImage = dockerImage; service.software = software.identifier; service.softwareVersion = version.version;
      service.containerId = agentUpgrade.containerId; service.status = "online";
      service.envVars = new Map(Object.entries(resolvedEnvironment));
      service.versionProbe = versionProbe; service.expectedVersion = versionProbe === "java-version" ? safeVersion.split("+")[0] : safeVersion;
      service.activity.push({ at: new Date(), action: "software.upgrade", ok: true, detail: software.identifier + "@" + version.version });
      await service.save(); serviceStateSaved = true;
      operation.status = "completed"; operation.progress = 100;
      operation.verification = { running: true, installedImage: agentUpgrade.installedImage, containerId: agentUpgrade.containerId, healthStatus: agentUpgrade.healthStatus ?? "unknown", environmentVerified: agentUpgrade.environmentVerified === true, versionVerified: versionProbe ? agentUpgrade.versionVerified === true : undefined, previousContainerRemoved: false, previousContainerName: agentUpgrade.previousContainerName };
      operation.completedAt = new Date(); await operation.save();
      await this.audit.log({ actorId: actor.id, action: "software.service.upgraded", targetType: "service", targetId: serviceId, detail: operation._id.toString(), sensitive: true });
      // Finalize only after both the service record and operation record are safely saved.
      try {
        const committed = await this.nodes.agentCall(agentNode, "/services/" + service._id.toString() + "/upgrade-commit", { dockerImage, previousContainerName: agentUpgrade.previousContainerName }, "POST", 60_000) as { status?: string; previousContainerRemoved?: boolean };
        if (committed.status === "committed" && committed.previousContainerRemoved) operation.verification = { ...operation.verification, previousContainerRemoved: true };
        else operation.warning = "The new version is active, but the previous stopped container is still retained for administrator cleanup.";
      } catch { operation.warning = "The new version is active, but the previous stopped container could not be cleaned up. It was retained for safety."; }
      try { await operation.save(); } catch { /* The completed operation and service state are already saved; retain the old container if cleanup status cannot be recorded. */ }
      return operation;
    } catch (error) {
      const failureDetail = axios.isAxiosError(error) ? String(error.response?.data ?? error.message) : (error instanceof Error ? error.message : "Upgrade failed");
      let rollbackSucceeded = false;
      if (agentNode && agentUpgrade?.previousContainerName) {
        try {
          const rolledBack = await this.nodes.agentCall(agentNode, "/services/" + service._id.toString() + "/upgrade-rollback", { previousContainerName: agentUpgrade.previousContainerName }, "POST", 60_000) as { status?: string; running?: boolean };
          rollbackSucceeded = rolledBack.status === "rolled-back" && rolledBack.running === true;
        } catch { rollbackSucceeded = false; }
      }
      if (rollbackSucceeded || !serviceStateSaved) {
        service.dockerImage = previousState.dockerImage; service.software = previousState.software;
        service.softwareVersion = previousState.softwareVersion; service.containerId = previousState.containerId;
        service.envVars = previousState.envVars; service.versionProbe = previousState.versionProbe; service.expectedVersion = previousState.expectedVersion;
      }
      const rollbackNeedsAttention = (!!agentUpgrade && !rollbackSucceeded) || failureDetail.toLowerCase().includes("rollback needs administrator attention");
      service.status = rollbackNeedsAttention ? "error" : beforeStatus;
      service.activity.push({ at: new Date(), action: "software.upgrade.failed", ok: false, detail: failureDetail.slice(0, 300) });
      if (upgradeLocked) await service.save();
      operation.status = "failed"; operation.error = failureDetail.slice(0, 500); operation.completedAt = new Date(); await operation.save();
      await this.audit.log({ actorId: actor.id, action: "software.service.upgrade_failed", targetType: "service", targetId: serviceId, detail: operation._id.toString(), sensitive: true });
      throw error instanceof BadRequestException ? error : new BadRequestException(rollbackNeedsAttention ? "Upgrade failed and rollback could not be verified. The service was marked for administrator attention." : "Software upgrade failed. The previous confirmed software/version was retained.");
    }
  }
  /** Owner opt-in for enabled, built-in Minecraft adapters. Never enables arbitrary images or disabled software. */
  async enableOfficialMinecraftChoices(actor: AuthUser) {
    const result = await this.catalog.updateMany({
      enabled:true, category:"minecraft", identifier:{$in:["minecraft-vanilla","minecraft-paper","minecraft-purpur","minecraft-spigot","minecraft-folia","minecraft-fabric","minecraft-quilt","minecraft-forge","minecraft-neoforge"]},
      "installationConfig.method":"docker-image-template",
      "installationConfig.imageTemplate": /^itzg\/minecraft-server(?::|@|$)/,
      "installationConfig.environment.VERSION":"{version}",
    },{$set:{customerAvailable:true,autoPublish:true}});
    await this.audit.log({actorId:actor.id,action:"software.minecraft.customer_choices",detail:"Enabled official Minecraft adapters"});
    return {matched:result.matchedCount,changed:result.modifiedCount};
  }

  /** Resolve an exact official Java server version without guessing runtime or image tags. */
  async resolveMinecraftVersion(softwareId: string, versionName: string, actor: AuthUser, serviceId?: string) {
    const software = await this.getSoftware(softwareId);
    if (!software.enabled || !software.serviceTypes.includes("minecraft")) throw new BadRequestException("Minecraft software unavailable");
    if (serviceId) {
      const service = await this.services.get(serviceId, actor,"software");
      if (service.type !== "minecraft" || !customerSoftwareAvailable(software, service.type)) throw new BadRequestException("This Minecraft software is not available for your service");
    }
    const kind = officialMinecraftKind(software);
    if (!kind) throw new BadRequestException("No verified official Minecraft adapter");
    if (typeof versionName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(versionName)) throw new BadRequestException("Enter an exact Minecraft version");
    const existing = await this.versions.findOne({softwareId:software._id,version:versionName});
    if (existing && (existing.deprecated || existing.compatible === false || existing.publicationStatus === "disabled")) throw new BadRequestException("This version is disabled or incompatible");
    await minecraftRuntime(versionName,kind);
    const row = await this.versions.findOneAndUpdate({softwareId:software._id,version:versionName,publicationStatus:{$ne:"disabled"},deprecated:{$ne:true},compatible:{$ne:false}},
      {$set:{publicationStatus:"published"},$setOnInsert:{sourceId:versionName,sourceUrl:software.officialWebsite??"https://www.minecraft.net/",importedAt:new Date(),compatible:true}},
      {upsert:true,new:true,setDefaultsOnInsert:true});
    await this.audit.log({actorId:actor.id,action:"software.version.verified",targetId:softwareId,detail:versionName});
    return row;
  }

  private readonly officialGameCache = new Map<string,{expires:number;versions:string[]}>();
  async officialGameVersions(serviceId:string, softwareId:string, actor:AuthUser) {
    const service=await this.services.get(serviceId,actor,"software");
    const software=await this.getSoftware(softwareId);
    const kind=officialMinecraftKind(software);
    if(service.type!=="minecraft"||!kind||!customerSoftwareAvailable(software,service.type))throw new BadRequestException("Official Minecraft adapter unavailable");
    const key=String(software._id);
    const cached=this.officialGameCache.get(key);
    if(cached&&cached.expires>Date.now())return {versions:cached.versions};
    const rows=await this.fetchSource(software);
    const raw=rows.map(row=>row.version);
    const versions=[...new Set(raw.filter((v):v is string=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v)))].sort((a,b)=>b.localeCompare(a,"en",{numeric:true}));
    if(this.officialGameCache.size>=100)this.officialGameCache.clear();
    this.officialGameCache.set(key,{expires:Date.now()+300000,versions});
    return {versions};
  }

  async customerOptions(serviceId: string, actor: AuthUser) {
    const service = await this.services.get(serviceId, actor,"software");
    if (["vps", "vds"].includes(service.type.toLowerCase())) return { serviceType: service.type, currentSoftware: service.software ?? null, currentVersion: service.softwareVersion ?? null, options: [] };
    const options = (await this.catalog.find({ enabled: true, serviceTypes: service.type, ...(service.type !== "minecraft" ? { customerAvailable: true } : {}) }).lean()).filter(software => customerSoftwareAvailable(software, service.type));
    const softwareIds = options.map(software => software._id);
    const [latestSuccess, versionRows] = await Promise.all([
      this.operations.findOne({ serviceId: service._id, status: "completed" }).sort({ completedAt: -1 }).select("completedAt").lean(),
      softwareIds.length
        ? this.versions.find({ softwareId: { $in: softwareIds }, publicationStatus: "published", deprecated: false, compatible: { $ne: false } }).sort({ recommended: -1, releaseDate: -1 }).lean()
        : Promise.resolve([]),
    ]);
    const versionsBySoftware = new Map<string, typeof versionRows>();
    for (const version of versionRows) {
      const key = String(version.softwareId);
      const rows = versionsBySoftware.get(key) ?? [];
      rows.push(version);
      versionsBySoftware.set(key, rows);
    }
    const output = options.map(software => ({
      software: {
        id: software._id, name: software.name, identifier: software.identifier, description: software.description,
        category: software.category, officialWebsite: software.officialWebsite, iconUrl: software.iconUrl,
        supportedOperatingSystems: software.supportedOperatingSystems, supportedArchitectures: software.supportedArchitectures,
        requiredRuntime: software.requiredRuntime, defaultVersion: software.defaultVersion, autoPublish: service.type === "minecraft" ? !!officialMinecraftKind(software) : software.autoPublish,
        installable: software.installationConfig?.method === "docker-image-template" && typeof software.installationConfig?.imageTemplate === "string" && (software.installationConfig.imageTemplate.includes("{version}") || Object.values((software.installationConfig.environment ?? {}) as Record<string, string>).some(value => typeof value === "string" && value.includes("{version}"))),
      },
      versions: (versionsBySoftware.get(String(software._id)) ?? []).filter(v => !["minecraft-forge","minecraft-neoforge"].includes(software.identifier) || v.sourceId === v.version && !v.metadata?.loader),
    }));
    return { serviceType: service.type, currentSoftware: service.software ?? null, currentVersion: service.softwareVersion ?? null, lastSuccessfulUpdate: latestSuccess?.completedAt ?? null, options: output };
  }

  private async getSoftware(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid software id");
    const software = await this.catalog.findById(id);
    if (!software) throw new NotFoundException("Software not found");
    return software;
  }

  private assessCompatibility(software: Software, item: { architectures?: string[]; operatingSystems?: string[]; runtimeRequirements?: Record<string, unknown> }) {
    const reasons: string[] = [];
    const normalize = (value: string) => {
      const lower = value.toLowerCase().replace("x86_64", "amd64").replace("x64", "amd64").replace("aarch64", "arm64");
      if (["ubuntu", "debian", "fedora", "centos", "rhel", "alpine", "linux"].some(os => lower.startsWith(os))) return "linux";
      if (lower.startsWith("win")) return "windows";
      if (lower.startsWith("darwin") || lower.startsWith("mac")) return "macos";
      return lower;
    };
    const supportedArchitectures = (software.supportedArchitectures ?? []).map(normalize);
    const availableArchitectures = (item.architectures ?? []).map(normalize);
    if (supportedArchitectures.length && availableArchitectures.length && !availableArchitectures.some(value => supportedArchitectures.includes(value))) reasons.push("No matching supported CPU architecture");
    const supportedOS = (software.supportedOperatingSystems ?? []).map(normalize);
    const availableOS = (item.operatingSystems ?? []).map(normalize);
    if (supportedOS.length && availableOS.length && !availableOS.some(value => supportedOS.some(supported => value === supported || value.startsWith(supported) || supported.startsWith(value)))) reasons.push("No matching supported operating system");
    if (software.requiredRuntime && item.runtimeRequirements) {
      const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
      const required = compact(software.requiredRuntime);
      const values = Object.entries(item.runtimeRequirements).map(([key, value]) => compact(key + String(value)));
      if (values.length && !values.some(value => value.includes(required))) reasons.push("Runtime requirements do not match the configured runtime");
    }
    return { compatible: reasons.length === 0, incompatibilityReasons: reasons };
  }

  private validateSoftwareMetadata(input: Partial<Software>) {
    if(input.dockerImage!==undefined && (typeof input.dockerImage!=="string"||input.dockerImage.length>255||! /^[A-Za-z0-9._:/@-]*$/.test(input.dockerImage)))throw new BadRequestException("Invalid Docker image reference");
    for (const key of ["officialWebsite", "iconUrl"] as const) {
      const value = input[key];
      if (value === undefined || value === "") continue;
      if (typeof value !== "string" || value.length > 2048) throw new BadRequestException("Software website and icon URLs must be valid HTTPS URLs");
      try { const url = new URL(value); if (url.protocol !== "https:") throw new Error("https required"); }
      catch { throw new BadRequestException("Software website and icon URLs must be valid HTTPS URLs"); }
    }
    for (const key of ["supportedOperatingSystems", "supportedArchitectures"] as const) {
      const values = input[key];
      if (values === undefined) continue;
      if (!Array.isArray(values) || values.length > 20 || values.some(value => typeof value !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(value))) throw new BadRequestException("Software platform compatibility values are invalid");
    }
    if (input.requiredRuntime !== undefined && (typeof input.requiredRuntime !== "string" || input.requiredRuntime.length > 128)) throw new BadRequestException("Required runtime must be 128 characters or fewer");
    if (input.defaultVersion !== undefined && (typeof input.defaultVersion !== "string" || input.defaultVersion.length > 100)) throw new BadRequestException("Default version must be 100 characters or fewer");
  }

  private validateInstallation(config: Record<string, unknown>) {
    if(config.startupCommand!==undefined&&(!Array.isArray(config.startupCommand)||config.startupCommand.length>64||config.startupCommand.some(value=>typeof value!=="string"||value.length>512||value.includes(String.fromCharCode(0)))))throw new BadRequestException("Startup command must be an array of arguments");
    const method = typeof config.method === "string" ? config.method : "";
    const template = typeof config.imageTemplate === "string" ? config.imageTemplate : "";
    if (!method && !template) {
      if (config.environment !== undefined) throw new BadRequestException("Environment overrides require a Docker image-template installer");
      return;
    }
    if (method === "virtualization-image") {
      const provider = config.provider;
      const imageId = config.imageId;
      const minRamMb = config.minRamMb;
      const architecture = config.architecture;
      if (provider !== "kvm-libvirt" || typeof imageId !== "string" || !/^kvm\/[A-Za-z0-9._-]{2,80}$/.test(imageId)) throw new BadRequestException("OS templates must use an approved KVM/libvirt image identifier");
      if (!Number.isInteger(minRamMb) || Number(minRamMb) < 512 || Number(minRamMb) > 262144) throw new BadRequestException("OS template minimum RAM must be between 512 and 262144 MB");
      if (architecture !== undefined && !["amd64", "arm64"].includes(String(architecture))) throw new BadRequestException("Unsupported OS image architecture");
      return;
    }
    const normalizedImage = template.replaceAll("{version}", "version");
    const environment = config.environment ?? {};
    if (!environment || typeof environment !== "object" || Array.isArray(environment) || Object.keys(environment).length > 100) throw new BadRequestException("Installer environment must be an object with at most 100 entries");
    let environmentHasVersion = false;
    for (const [key, value] of Object.entries(environment as Record<string, unknown>)) {
      if (!/^[A-Z_][A-Z0-9_]{0,127}$/.test(key) || typeof value !== "string" || value.length > 4096 || value.indexOf(String.fromCharCode(0)) !== -1) throw new BadRequestException("Installer environment contains an invalid key or value");
      if (value.includes("{version}")) environmentHasVersion = true;
    }
    const imageHasVersion = template.includes("{version}");
    const versionProbe = config.versionProbe;
    const supportedVersionProbes = ["minecraft-log", "nodejs-version", "python-version", "php-version", "go-version", "java-version", "dotnet-version", "mongodb-version"];
    if (typeof versionProbe === "string" && versionProbe !== "" && !supportedVersionProbes.includes(versionProbe)) throw new BadRequestException("Unsupported application version verification probe");
    if (versionProbe === "minecraft-log" && !((environment as Record<string, unknown>).VERSION as string | undefined)?.includes("{version}")) throw new BadRequestException("Minecraft log verification requires VERSION={version} in the installer environment");
    if (environmentHasVersion && !imageHasVersion && !versionProbe) throw new BadRequestException("Environment-based version placeholders require an application version verification probe");
    if (method !== "docker-image-template" || !template || !/^[A-Za-z0-9._:/-]+$/.test(normalizedImage) || (!imageHasVersion && !environmentHasVersion)) {
      throw new BadRequestException("Installer must use a safe Docker image template or a version placeholder in its environment");
    }
  }

  private validateSource(type: string, config: Record<string, string>) {
    if(type==="os-release-page"&&!Object.hasOwn(OS_RELEASE_PAGES,config.family??""))throw new BadRequestException("Choose an approved OS release source");
    if (["github-releases","github-tags"].includes(type) && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config.repository ?? "")) throw new BadRequestException("GitHub source requires an owner/repository");
    if (type === "modrinth" && !/^[A-Za-z0-9_-]{1,64}$/.test(config.projectId ?? "")) throw new BadRequestException("Modrinth source requires a project ID");
    if (type === "dockerhub-tags" && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config.repository ?? "")) throw new BadRequestException("Docker Hub source requires a namespace/repository");
    if (type === "dotnet-index" && !/^\d+\.\d+$/.test(config.channelVersion ?? "")) throw new BadRequestException(".NET source requires a channel version such as 8.0 or 10.0");
    if (type === "php-releases" && config.majorVersion && !/^\d{1,2}(?:\.\d{1,2})?$/.test(config.majorVersion)) throw new BadRequestException("PHP release line must look like 8 or 8.4");
    if (type === "papermc" && !["paper", "folia", "velocity", "waterfall"].includes(config.project ?? "paper")) throw new BadRequestException("Unsupported PaperMC project");
    if (type === "purpur" && config.project && config.project !== "purpur") throw new BadRequestException("Purpur source project must be purpur");
    if (["papermc-v3", "purpur-api"].includes(type) && !/^\d+\.\d+(?:\.\d+)?$/.test(config.minecraftVersion ?? "")) throw new BadRequestException("Minecraft build sources require a valid Minecraft version such as 1.21.11");
    if (type === "papermc-v3" && !["paper", "folia"].includes(config.project ?? "paper")) throw new BadRequestException("PaperMC build source supports Paper or Folia");
    if (!["manual", "github-releases", "minecraft-manifest", "nodejs-index", "modrinth", "dockerhub-tags", "go-index", "dotnet-index", "papermc", "papermc-v3", "purpur", "purpur-api", "forge-promotions", "fabric-meta", "quilt-meta", "java-adoptium", "forge-maven", "neoforge-maven", "python-releases", "php-releases", "lavalink-releases", "mongodb-releases", "github-tags", "ubuntu-lts", "os-release-page"].includes(type)) throw new BadRequestException("Unsupported official source adapter");
  }

  private readonly sourceCache = new Map<string,{until:number;versions:DiscoveredVersion[]}>();
  private async fetchSource(software: SoftwareDocument): Promise<DiscoveredVersion[]> {
    this.validateSource(software.sourceType,software.sourceConfig ?? {});
    const key=JSON.stringify([software.sourceType,software.sourceConfig,software.identifier]);
    const cached=this.sourceCache.get(key);
    if(cached&&cached.until>Date.now())return cached.versions;
    const rows=await this.fetchSourceUncached(software);
    const versions=rows.filter(row=>typeof row.version==="string"&&/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(row.version)).map(row=>{
      const channel=row.channel??releaseChannel(row.version,row.prerelease,!!row.metadata?.lts);
      return {...row,channel,prerelease:!!row.prerelease||!["stable","lts"].includes(channel)};
    });
    if(!versions.length)throw new BadRequestException("Official source returned no valid versions");
    if(this.sourceCache.size>=128)this.sourceCache.delete(this.sourceCache.keys().next().value!);
    this.sourceCache.set(key,{until:Date.now()+300000,versions});
    return versions;
  }
  private async fetchSourceUncached(software: SoftwareDocument): Promise<DiscoveredVersion[]> {
    if(software.sourceType==="os-release-page"){
      const family=software.sourceConfig.family;
      const response=await axios.get(OS_RELEASE_PAGES[family],{timeout:15000,maxRedirects:0,maxContentLength:2*1024*1024,responseType:"text",headers:{"Accept-Language":"en"}});
      return parseOsReleasePage(family,response.data);
    }
    if(software.sourceType==="ubuntu-lts"){
      const response=await axios.get("https://changelogs.ubuntu.com/meta-release-lts",{timeout:15000,maxRedirects:0,maxContentLength:1024*1024,responseType:"text"});
      return parseUbuntuLts(response.data);
    }
    if(software.sourceType==="github-tags"){
      const repository=software.sourceConfig.repository;
      const discovered:DiscoveredVersion[]=[];
      for(let page=1;page<=10;page++){
        const response=await axios.get("https://api.github.com/repos/"+repository+"/tags?per_page=100&page="+page,{timeout:15000,maxRedirects:0,maxContentLength:4*1024*1024,headers:{Accept:"application/vnd.github+json","User-Agent":"NIMBUS-Software-Manager"}});
        if(!Array.isArray(response.data))throw new BadRequestException("Invalid GitHub tag metadata");
        for(const row of response.data){
          if(typeof row.name!=="string"||!/^v?\d[0-9A-Za-z.+_-]*$/.test(row.name)||! /^[a-f0-9]{40}$/.test(row.commit?.sha??""))continue;
          discovered.push({version:row.name,prerelease:/^v?\d+(?:\.\d+)+[-.](?!release$|final$|ga$)[A-Za-z]/i.test(row.name),sourceId:row.commit.sha,sourceUrl:"https://github.com/"+repository+"/tree/"+encodeURIComponent(row.name),metadata:{commit:row.commit.sha,incomplete:true}});
        }
        if(response.data.length<100)break;
      }
      return discovered;
    }

    if (software.sourceType === "github-releases") {
      const repo = software.sourceConfig.repository;
      const results: DiscoveredVersion[] = [];
      const maxPages = 20;
      for (let page = 1; page <= maxPages; page++) {
        const response = await axios.get(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
          timeout: 20000, headers: { Accept: "application/vnd.github+json", "User-Agent": "NIMBUS-Software-Manager" },
        });
        if (!Array.isArray(response.data)) throw new BadRequestException("GitHub returned an invalid releases response");
        const rows = response.data as any[];
        for (const release of rows.filter((item: any) => !item.draft)) results.push({
          version: String(release.tag_name ?? ""), releaseName: String(release.name ?? ""),
          releaseDate: release.published_at, prerelease: !!release.prerelease,
          sourceUrl: String(release.html_url ?? ""), sourceId: String(release.id ?? ""),
          metadata: { draft: !!release.draft },
        });
        if (rows.length < 100) return results;
      }
      throw new BadRequestException("GitHub release history exceeds the 2,000-release safety limit; narrow the source or use a more specific repository");
    }
    if (software.sourceType === "minecraft-manifest") {
      const response = await axios.get("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json", { timeout: 20000, headers: { Accept: "application/json" } });
      const rows = (response.data as any).versions;
      if (!Array.isArray(rows)) throw new BadRequestException("Mojang version manifest returned an invalid response");
      return rows.map((row: any) => ({
        version: String(row.id ?? ""), releaseDate: row.releaseTime,
        prerelease: row.type !== "release", sourceUrl: String(row.url ?? "https://www.minecraft.net/en-us/download/server"),
        checksum: String(row.sha1 ?? ""), metadata: { type: row.type, sha1: row.sha1, manifestUrl: "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json" },
      }));
    }
    if (software.sourceType === "nodejs-index") {
      const response = await axios.get("https://nodejs.org/dist/index.json", { timeout: 15000 });
      return (response.data as any[]).map((row) => ({
        version: String(row.version ?? "").replace(/^v/, ""), releaseDate: row.date, prerelease: /-/.test(String(row.version ?? "")),
        sourceUrl: `https://nodejs.org/dist/${String(row.version ?? "").replace(/^v/, "")}/`,
        metadata: { lts: row.lts || false, npm: row.npm, v8: row.v8 },
      }));
    }
    if (software.sourceType === "go-index") {
      const response = await axios.get("https://go.dev/dl/?mode=json&include=all", { timeout: 20000, headers: { Accept: "application/json" } });
      if (!Array.isArray(response.data)) throw new BadRequestException("Go release source returned an invalid response");
      return response.data.filter((row: any) => typeof row.version === "string").map((row: any) => ({
        version: String(row.version).replace(/^go/, ""), prerelease: row.stable !== true,
        sourceUrl: "https://go.dev/dl/" + String(row.version),
        architectures: Array.isArray(row.files) ? [...new Set<string>(row.files.map((file: any) => String(file.arch ?? "")).filter(Boolean))] : [],
        operatingSystems: Array.isArray(row.files) ? [...new Set<string>(row.files.map((file: any) => String(file.os ?? "").toLowerCase()).filter(Boolean))] : [],
        checksum: Array.isArray(row.files) ? String(row.files.find((file: any) => file.kind === "archive" && file.sha256)?.sha256 ?? "") : "",
        metadata: { officialVersion: row.version, stable: row.stable === true, files: Array.isArray(row.files) ? row.files.map((file: any) => ({ os: file.os, arch: file.arch, kind: file.kind, filename: file.filename, sha256: file.sha256 })) : [] },
      }));
    }
    if (software.sourceType === "dotnet-index") {
      const channelVersion = software.sourceConfig.channelVersion;
      const response = await axios.get("https://builds.dotnet.microsoft.com/dotnet/release-metadata/" + encodeURIComponent(channelVersion) + "/releases.json", { timeout: 20000, headers: { Accept: "application/json" } });
      const rows = (response.data as any).releases;
      if (!Array.isArray(rows)) throw new BadRequestException(".NET release source returned an invalid response");
      return rows.filter((row: any) => typeof row["release-version"] === "string").map((row: any) => ({
        version: String(row["release-version"]), releaseDate: row["release-date"],
        sourceUrl: String(row["release-notes"] ?? "https://dotnet.microsoft.com/download/dotnet"),
        metadata: { channelVersion, sdkVersion: row.sdk?.version, runtimeVersion: row.runtime?.version, aspnetCoreRuntimeVersion: row["aspnetcore-runtime"]?.version },
      }));
    }
    if (software.sourceType === "papermc") {
      const project = software.sourceConfig.project ?? "paper";
      const response = await axios.get("https://fill.papermc.io/v3/projects/" + encodeURIComponent(project), { timeout: 20000, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" } });
      const groups = (response.data as any)?.versions;
      const rows = Array.isArray(groups) ? groups : groups && typeof groups === "object" ? Object.values(groups).flatMap((group: any) => Array.isArray(group) ? group : []) : null;
      if (!Array.isArray(rows)) throw new BadRequestException("PaperMC release source returned an invalid response");
      return [...new Set(rows.filter((version: unknown): version is string => typeof version === "string"))].map((version: string) => ({ version, prerelease: /[-]|snapshot/i.test(version), sourceUrl: "https://papermc.io/downloads/" + project, metadata: { project } }));
    }
    if (software.sourceType === "papermc-v3") {
      const minecraftVersion = software.sourceConfig.minecraftVersion;
      const project = software.sourceConfig.project ?? "paper";
      const response = await axios.get("https://fill.papermc.io/v3/projects/" + encodeURIComponent(project) + "/versions/" + encodeURIComponent(minecraftVersion) + "/builds", {
        timeout: 20000, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" },
      });
      if (!Array.isArray(response.data)) throw new BadRequestException("PaperMC returned an invalid build list");
      return (response.data as any[]).map(build => {
        const buildId = String(build.id ?? "");
        const download = build.downloads?.["server:default"];
        if (!/^\d+$/.test(buildId) || typeof download?.url !== "string" || !download.url.startsWith("https://")) return null;
        return {
          version: minecraftVersion + "-" + buildId, releaseName: project.toUpperCase() + " " + minecraftVersion + " build " + buildId,
          releaseDate: build.time ?? build.createdAt, prerelease: String(build.channel ?? "").toUpperCase() !== "STABLE",
          sourceUrl: download.url, sourceId: buildId, compatibility: [minecraftVersion],
          metadata: { minecraftVersion, build: buildId, channel: String(build.channel ?? "UNKNOWN"), checksums: download.checksums ?? {} },
        } as DiscoveredVersion;
      }).filter((item): item is DiscoveredVersion => item !== null);
    }
    if (software.sourceType === "purpur") {
      const response = await axios.get("https://api.purpurmc.org/v2/purpur", { timeout: 20000, headers: { Accept: "application/json" } });
      const rows = (response.data as any).versions;
      if (!Array.isArray(rows)) throw new BadRequestException("Purpur release source returned an invalid response");
      return rows.map((version: string) => ({ version, sourceUrl: "https://purpurmc.org/downloads", metadata: { project: "purpur" } }));
    }
    if (software.sourceType === "fabric-meta") {
      const [games, loaders] = await Promise.all([
        axios.get("https://meta.fabricmc.net/v2/versions/game", { timeout: 20000, headers: { Accept: "application/json" } }),
        axios.get("https://meta.fabricmc.net/v2/versions/loader", { timeout: 20000, headers: { Accept: "application/json" } }),
      ]);
      if (!Array.isArray(games.data) || !Array.isArray(loaders.data)) throw new BadRequestException("Fabric metadata source returned an invalid response");
      const stableLoader = loaders.data.find((item: any) => item.stable === true);
      return games.data.map((row: any) => ({ version: String(row.version), prerelease: row.stable !== true, sourceUrl: "https://fabricmc.net/use/server/", metadata: { stable: row.stable === true, latestStableLoader: stableLoader?.version ?? null } }));
    }
    if (software.sourceType === "quilt-meta") {
      const response = await axios.get("https://meta.quiltmc.org/v3/versions/game", { timeout: 20000, headers: { Accept: "application/json" } });
      if (!Array.isArray(response.data)) throw new BadRequestException("Quilt metadata source returned an invalid response");
      return response.data.map((row: any) => ({ version: String(row.version), prerelease: row.stable !== true, sourceUrl: "https://quiltmc.org/en/install/server/", metadata: { stable: row.stable === true } }));
    }
    if (software.sourceType === "java-adoptium") {
      const info = await axios.get("https://api.adoptium.net/v3/info/available_releases", { timeout: 20000, headers: { Accept: "application/json" } });
      const majors = (info.data as any).available_lts_releases;
      if (!Array.isArray(majors)) throw new BadRequestException("Adoptium release source returned an invalid response");
      const assets = await Promise.all(majors.map((major: number) => axios.get("https://api.adoptium.net/v3/assets/latest/" + major + "/hotspot?architecture=x64&image_type=jdk&os=linux", { timeout: 20000, headers: { Accept: "application/json" } }).then(response => ({ major, data: response.data })).catch(() => ({ major, data: [] }))));
      return assets.flatMap(({ major, data }: any) => {
        const asset = Array.isArray(data) ? data[0] : undefined;
        const version = asset?.version?.semver;
        if (typeof version !== "string") return [];
        return [{ version, sourceUrl: "https://adoptium.net/temurin/releases/", architectures: ["x64"], operatingSystems: ["linux"], checksum: String(asset.binary?.package?.checksum ?? ""), metadata: { major, build: asset.version.build, architecture: "x64", os: "linux", imageType: "jdk", checksum: asset.binary?.package?.checksum } }];
      });
    }
    if (software.sourceType === "purpur-api") {
      const minecraftVersion = software.sourceConfig.minecraftVersion;
      const response = await axios.get("https://api.purpurmc.org/v2/purpur/" + encodeURIComponent(minecraftVersion), {
        timeout: 20000, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" },
      });
      const builds = response.data?.builds?.all;
      if (!Array.isArray(builds)) throw new BadRequestException("Purpur returned an invalid build list");
      const latest = String(response.data?.builds?.latest ?? "");
      return builds.filter((value: unknown) => /^\d+$/.test(String(value))).map((value: unknown) => {
        const buildId = String(value);
        return {
          version: minecraftVersion + "-" + buildId, releaseName: "Purpur " + minecraftVersion + " build " + buildId,
          prerelease: false, sourceUrl: "https://api.purpurmc.org/v2/purpur/" + encodeURIComponent(minecraftVersion) + "/" + buildId + "/download",
          sourceId: buildId, compatibility: [minecraftVersion], metadata: { minecraftVersion, build: buildId, latest: buildId === latest },
        } as DiscoveredVersion;
      });
    }
    if (software.sourceType === "forge-promotions") {
      const response = await axios.get("https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json", {
        timeout: 20000, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" },
      });
      const promos = response.data?.promos;
      if (!promos || typeof promos !== "object" || Array.isArray(promos)) throw new BadRequestException("Forge returned an invalid promotions index");
      const grouped = new Map<string, { minecraftVersion: string; forgeVersion: string; promotions: Set<string> }>();
      for (const [key, value] of Object.entries(promos as Record<string, unknown>)) {
        const separator = key.lastIndexOf("-");
        if (separator <= 0 || !["latest", "recommended"].includes(key.slice(separator + 1))) continue;
        const minecraftVersion = key.slice(0, separator);
        const forgeVersion = String(value ?? "");
        if (!/^\d+\.\d+(?:\.\d+)?$/.test(minecraftVersion) || !/^\d+\.\d+(?:\.\d+)?$/.test(forgeVersion)) continue;
        const id = minecraftVersion + "-" + forgeVersion;
        const item = grouped.get(id) ?? { minecraftVersion, forgeVersion, promotions: new Set<string>() };
        item.promotions.add(key.slice(separator + 1));
        grouped.set(id, item);
      }
      return [...grouped.values()].map(item => {
        const id = item.minecraftVersion + "-" + item.forgeVersion;
        return {
          version: id, releaseName: "Forge " + item.minecraftVersion + " build " + item.forgeVersion,
          prerelease: false, sourceUrl: "https://maven.minecraftforge.net/net/minecraftforge/forge/" + id + "/forge-" + id + "-installer.jar",
          sourceId: id, compatibility: [item.minecraftVersion], metadata: { minecraftVersion: item.minecraftVersion, forgeVersion: item.forgeVersion, promotions: [...item.promotions] },
        } as DiscoveredVersion;
      });
    }
    if (software.sourceType === "forge-maven" || software.sourceType === "neoforge-maven") {
      const metadataUrl = software.sourceType === "forge-maven"
        ? "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml"
        : "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml";
      const response = await axios.get(metadataUrl, { timeout: 20000, headers: { Accept: "application/xml,text/xml" }, responseType: "text" });
      if (typeof response.data !== "string" || !response.data.includes("<metadata")) throw new BadRequestException("Minecraft loader Maven metadata is invalid");
      const versions = [...response.data.matchAll(/<version>\s*([^<]+?)\s*<\/version>/g)].map(match => match[1].trim()).filter(Boolean);
      if (officialMinecraftKind(software)) {
        const kind=officialMinecraftKind(software)!;
        return [...new Set(versions.map(v=>loaderGameVersion(kind,v)).filter((v):v is string=>!!v))].map(version=>({version,sourceId:version,sourceUrl:metadataUrl,metadata:{gameVersion:version}}));
      }
      return [...new Set(versions)].map(version => ({ version, sourceUrl: metadataUrl, metadata: { loader: software.sourceType === "forge-maven" ? "forge" : "neoforge" } }));
    }
    if (software.sourceType === "python-releases") {
      const response = await axios.get("https://peps.python.org/api/python-releases.json", { timeout: 20000, headers: { Accept: "application/json" } });
      const cycles = (response.data as any)?.releases;
      if (!cycles || typeof cycles !== "object" || Array.isArray(cycles)) throw new BadRequestException("Python official release metadata returned an invalid response");
      const releases: DiscoveredVersion[] = [];
      for (const cycle of Object.values(cycles) as any[]) {
        if (!Array.isArray(cycle)) continue;
        for (const item of cycle) {
          if (item?.state !== "actual" || typeof item.stage !== "string") continue;
          const match = item.stage.match(/(\d+\.\d+\.\d+(?:(?:a|b|rc)\d+)?)/i);
          if (!match) continue;
          const version = match[1];
          releases.push({ version, releaseDate: item.date, prerelease: /(?:a|b|rc)\d+$/i.test(version),
            sourceUrl: "https://www.python.org/downloads/release/python" + version.replace(/\./g, ""),
            metadata: { releaseStage: item.stage, state: item.state, note: item.note ?? "", source: "Python PEP release metadata" } });
        }
      }
      return releases;
    }
    if (software.sourceType === "php-releases") {
      const majorVersion = software.sourceConfig.majorVersion ?? "";
      if (majorVersion && !/^\d{1,2}(?:\.\d{1,2})?$/.test(majorVersion)) throw new BadRequestException("PHP major version must be a number such as 8");
      const url = "https://www.php.net/releases/index.php?json&max=100" + (majorVersion ? "&version=" + encodeURIComponent(majorVersion) : "");
      const response = await axios.get(url, { timeout: 20000, headers: { Accept: "application/json" } });
      const rows = response.data;
      if (!rows || typeof rows !== "object" || Array.isArray(rows)) throw new BadRequestException("PHP official release metadata returned an invalid response");
      return Object.entries(rows).flatMap(([version, metadata]: [string, any]) => {
        if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) return [];
        const source = Array.isArray(metadata?.source) ? metadata.source : [];
        const archive = source.find((item: any) => typeof item?.filename === "string" && /\.tar\.(?:xz|gz|bz2)$/.test(item.filename));
        return [{ version, releaseDate: metadata?.date, sourceUrl: "https://www.php.net/releases/" + version + ".php",
          checksum: typeof archive?.sha256 === "string" ? archive.sha256 : "",
          metadata: { majorVersion: version.split(".")[0], sourceFiles: source.map((item: any) => ({ filename: item.filename, sha256: item.sha256 })) } }];
      });
    }
    if (software.sourceType === "lavalink-releases") {
      const results: DiscoveredVersion[] = [];
      for (let page = 1; page <= 5; page++) {
        const response = await axios.get("https://api.github.com/repos/lavalink-devs/Lavalink/releases?per_page=100&page=" + page, {
          timeout: 20000, headers: { Accept: "application/vnd.github+json", "User-Agent": "NIMBUS-Software-Manager" } });
        if (!Array.isArray(response.data)) throw new BadRequestException("Lavalink official release source returned an invalid response");
        const rows = response.data as any[];
        results.push(...rows.filter(item => !item.draft).map(item => ({
          version: String(item.tag_name ?? "").replace(/^v/, ""), releaseName: String(item.name ?? ""),
          releaseDate: item.published_at, prerelease: !!item.prerelease,
          sourceUrl: String(item.html_url ?? "https://github.com/lavalink-devs/Lavalink/releases"),
          sourceId: String(item.id ?? ""), metadata: { targetCommitish: item.target_commitish ?? "", javaRuntime: "Java 17 or newer" },
        })).filter(item => item.version));
        if (rows.length < 100) break;
      }
      return results;
    }
    if (software.sourceType === "mongodb-releases") {
      const response = await axios.get("https://downloads.mongodb.org/current.json", { timeout: 30000, headers: { Accept: "application/json" } });
      const rows = (response.data as any)?.versions;
      if (!Array.isArray(rows)) throw new BadRequestException("MongoDB official release manifest returned an invalid response");
      return rows.filter((row: any) => typeof row.version === "string" && row.development_release !== true && row.release_candidate !== true)
        .map((row: any) => {
          const supported = Array.isArray(row.downloads) ? row.downloads.filter((item: any) => item.edition === "targeted" && ["ubuntu2204", "ubuntu2404"].includes(String(item.target ?? ""))) : [];
          const architectures = [...new Set<string>(supported.map((item: any) => String(item.arch ?? "")).filter(Boolean))];
          const archive = supported.find((item: any) => item.archive?.sha256);
          return {
            version: String(row.version), releaseDate: row.date ? new Date(row.date).toISOString() : undefined,
            prerelease: false, sourceUrl: "https://www.mongodb.com/docs/manual/release-notes/",
            architectures, operatingSystems: ["linux"], checksum: String(archive?.archive?.sha256 ?? ""),
            compatibility: [...new Set<string>(supported.map((item: any) => String(item.target ?? "")).filter(Boolean))],
            metadata: { stable: true, targets: [...new Set<string>(supported.map((item: any) => String(item.target ?? "")).filter(Boolean))], releaseNotes: row.changes ?? "" },
          };
        });
    }
    if (software.sourceType === "dockerhub-tags") {
      const repository = software.sourceConfig.repository;
      const discovered: DiscoveredVersion[] = [];
      for (let page = 1; page <= 10; page++) {
        const response = await axios.get("https://hub.docker.com/v2/repositories/" + encodeURIComponent(repository.split("/")[0]) + "/" + encodeURIComponent(repository.split("/")[1]) + "/tags?page_size=100&page=" + page, { timeout: 15000, headers: { Accept: "application/json" } });
        const rows = (response.data as { results?: any[] }).results;
        if(!Array.isArray(rows))throw new BadRequestException("Invalid Docker Hub tag metadata");
        discovered.push(...rows.filter(row => typeof row.name==="string" && /^v?\d/.test(row.name) && Array.isArray(row.images)).map(row => ({
          version: String(row.name), releaseDate: row.last_updated, prerelease: releaseChannel(String(row.name))!=="stable",
          sourceUrl: "https://hub.docker.com/r/" + repository + "/tags?name=" + encodeURIComponent(String(row.name)),
          sourceId: String(row.digest ?? row.id ?? ""),
          compatibility: Array.isArray(row.images) ? [...new Set<string>(row.images.map((image: any) => String(image.architecture ?? "")).filter(Boolean))] : [],
          architectures: Array.isArray(row.images) ? [...new Set<string>(row.images.map((image: any) => String(image.architecture ?? "")).filter(Boolean))] : [],
          operatingSystems: Array.isArray(row.images) ? [...new Set<string>(row.images.map((image: any) => String(image.os ?? "").toLowerCase()).filter(Boolean))] : [],
          metadata: { linuxArchitectures: row.images.filter((image:any)=>image.os==="linux"&&typeof image.architecture==="string").map((image:any)=>image.architecture), digest: /^sha256:[a-f0-9]{64}$/.test(row.digest??"")?row.digest:undefined, architectures: Array.isArray(row.images) ? [...new Set(row.images.map((image: any) => String(image.architecture ?? "")).filter(Boolean))] : [], os: Array.isArray(row.images) ? [...new Set<string>(row.images.map((image: any) => String(image.os ?? "")).filter(Boolean))] : [] },
        })));
        if (rows.length < 100) break;
      }
      return discovered;
    }
    if (software.sourceType === "modrinth") {
      const projectId = software.sourceConfig.projectId;
      const discovered: DiscoveredVersion[] = [];
      for (let offset = 0; offset < 1000; offset += 100) {
        const response = await axios.get(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version?limit=100&offset=${offset}`, { timeout: 15000, headers: { "User-Agent": "NIMBUS/1.0 (software catalog)" } });
        const rows = response.data as any[];
        discovered.push(...rows.map((row) => ({
          version: String(row.version_number ?? ""), releaseName: String(row.name ?? ""),
          releaseDate: row.date_published, prerelease: row.version_type !== "release",
          sourceUrl: `https://modrinth.com/${projectId}/version/${String(row.id ?? "")}`, sourceId: String(row.id ?? ""),
          compatibility: Array.isArray(row.game_versions) ? row.game_versions : [],
          metadata: { loaders: row.loaders ?? [], versionType: row.version_type ?? "unknown" },
        })));
        if (rows.length < 100) break;
      }
      return discovered;
    }
    throw new BadRequestException("This software uses manual version management; no automatic source is configured");
  }
}

