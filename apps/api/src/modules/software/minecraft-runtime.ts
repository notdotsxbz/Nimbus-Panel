import { BadRequestException } from "@nestjs/common";
import axios from "axios";

const options = { timeout: 15000, maxRedirects: 0, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" } };
const manifest = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
type ResolvedRuntime = { major: number; expires: number; paperDownloadUrl?: string; loaderVersion?: string };
const cache = new Map<string, ResolvedRuntime>();

/** Use the exact project's official content-addressed JAR rather than letting an
 * older image helper parse newer Minecraft version names. Never accept URLs from users. */
export function selectPaperDownload(builds: unknown, kind: "PAPER" | "FOLIA", version: string): string {
  const valid = Array.isArray(builds) ? builds.flatMap(build => {
    const artifact = build?.downloads?.["server:default"];
    if (!artifact || typeof artifact.url !== "string") return [];
    try {
      const url = new URL(artifact.url);
      const match = /^\/v1\/objects\/([a-f0-9]{64})\/([A-Za-z0-9._-]+[.]jar)$/.exec(url.pathname);
      if (url.protocol !== "https:" || url.hostname !== "fill-data.papermc.io" || url.port || url.username || url.password || url.search || url.hash || !match) return [];
      // Scoped endpoint + expected artifact name means no fallback to another game version.
      const prefix = kind.toLowerCase()+"-"+version+"-";
      if (!match[2].startsWith(prefix) || !/^\d+[.]jar$/.test(match[2].slice(prefix.length)) || (artifact.name && artifact.name !== match[2])) return [];
      if (artifact.checksums?.sha256 && artifact.checksums.sha256.toLowerCase() !== match[1]) return [];
      return [{url:url.href, stable:build.channel === "STABLE", id:Number(build.id)||0}];
    } catch { return []; }
  }) : [];
  valid.sort((a,b)=>Number(b.stable)-Number(a.stable)||b.id-a.id);
  if (!valid.length) throw new BadRequestException("No verified downloadable "+kind+" build exists for Minecraft "+version);
  return valid[0].url;
}

function applyResolvedDownload(kind: string, version: string, resolved: ResolvedRuntime, environment?: Record<string,string>) {
  if (!environment) return;
  if (resolved.loaderVersion && (kind === "FORGE" || kind === "NEOFORGE")) {
    delete environment.FORGE_VERSION;
    delete environment.NEOFORGE_VERSION;
    environment[kind === "FORGE" ? "FORGE_VERSION" : "NEOFORGE_VERSION"] = resolved.loaderVersion;
  }
  if (!resolved.paperDownloadUrl) return;
  // Explicit URL bypasses the helper's incompatible --version parser.
  // Clear competing overrides so retrying cannot accidentally reuse an old JAR.
  delete environment.PAPER_CUSTOM_JAR;
  delete environment.PAPER_DOWNLOAD_URL;
  delete environment.FOLIA_DOWNLOAD_URL;
  environment.VERSION = version;
  environment[kind === "FOLIA" ? "FOLIA_DOWNLOAD_URL" : "PAPER_DOWNLOAD_URL"] = resolved.paperDownloadUrl;
}

export const loaderMetadataUrl = (kind:string) => kind === "FORGE"
  ? "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml"
  : "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml";

/** Map official loader coordinates to exact game versions. Never infer snapshot
 * compatibility from a numbered release. NeoForge changed its numbering in 26.x. */
export function loaderGameVersion(kind:string, coordinate:string): string | undefined {
  if(kind==="FORGE") return /^(\d+\.\d+(?:\.\d+)?)-\d+(?:\.\d+){1,3}$/.exec(coordinate)?.[1];
  const modern=/^(\d{2,})\.(\d+)\.(\d+)\.\d+(?:-beta)?$/.exec(coordinate);
  if(modern && Number(modern[1])>=26) return modern[1]+"."+modern[2]+(modern[3]==="0"?"":"."+modern[3]);
  const legacy=/^(\d+)\.(\d+)\.\d+(?:-beta)?$/.exec(coordinate);
  if(legacy && Number(legacy[1])>=20 && Number(legacy[1])<26) return "1."+legacy[1]+(legacy[2]==="0"?"":"."+legacy[2]);
  return undefined;
}
export function loaderVersions(xml:unknown):string[]{
  if(typeof xml!=="string"||!xml.includes("<metadata"))throw new BadRequestException("Invalid official loader metadata");
  return [...new Set([...xml.matchAll(/<version>\s*([^<]+?)\s*<\/version>/g)].map(x=>x[1].trim()))];
}
export function selectLoader(kind:string, version:string, coordinates:string[]):string{
  const matches=coordinates.filter(c=>loaderGameVersion(kind,c)===version);
  matches.sort((a,b)=>Number(a.endsWith("-beta"))-Number(b.endsWith("-beta"))||b.localeCompare(a,"en",{numeric:true}));
  if(!matches.length)throw new BadRequestException("No compatible "+kind+" installer is published for "+version);
  return kind==="FORGE"?matches[0].slice(version.length+1):matches[0];
}
// Keep the API deadline longer than the agent's bounded image pull, health and version checks.
export function installationRequestTimeout(image: string, versionProbe = ""): number {
  return versionProbe === "minecraft-log" || isMinecraftImage(image) ? 35 * 60_000 : 15 * 60_000;
}
export function isMinecraftImage(image: string): boolean {
  return /^itzg[/]minecraft-server(?::|@|$)/.test(image);
}
export async function minecraftRuntime(version: string, type: string, environment?: Record<string,string>): Promise<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version)) throw new BadRequestException("Select an exact Minecraft game version");
  const kind = type.toUpperCase();
  const key = kind + ":" + version;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    applyResolvedDownload(kind,version,cached,environment);
    return "itzg/minecraft-server:java" + cached.major;
  }
  try {
    const { data } = await axios.get(manifest, options);
    const row = Array.isArray(data?.versions) ? data.versions.find((v: any) => v.id === version) : undefined;
    if (!row) throw new BadRequestException("This Minecraft game version is not present in the official Mojang manifest");
    const url = new URL(row.url);
    if (url.protocol !== "https:" || !["piston-meta.mojang.com", "launchermeta.mojang.com"].includes(url.hostname) || url.port || url.username || url.password) throw new BadRequestException("Invalid official Minecraft metadata URL");
    const details = (await axios.get(url.href, options)).data;
    if (details?.id !== version || !details?.downloads?.server?.url) throw new BadRequestException("This version has no verified Java server download");
    let major = details?.javaVersion?.majorVersion;
    if (!Number.isInteger(major)) {
      const old = /^1[.](\d+)(?:[.]\d+)?$/.exec(version);
      if (old && Number(old[1]) <= 16) major = 8;
    }
    if (!Number.isInteger(major) || major < 8 || major > 99) throw new BadRequestException("Official Java runtime requirement is unavailable for this version");
    if (kind === "PAPER" || kind === "FOLIA" || kind === "PURPUR") {
      const legacy = /^1[.](\d+)(?:[.](\d+))?$/.exec(version);
      if (legacy) {
        const minor = Number(legacy[1]), patch = Number(legacy[2] ?? 0);
        const recommended = minor >= 20 ? 21 : minor >= 17 ? 17 : minor === 16 && patch >= 5 ? 16 : minor >= 12 ? 11 : 8;
        major = Math.max(major, recommended);
      }
    }
    let paperDownloadUrl: string | undefined;
    let loaderVersion: string | undefined;
    if (kind === "PAPER" || kind === "FOLIA") {
      const builds = (await axios.get("https://fill.papermc.io/v3/projects/" + kind.toLowerCase() + "/versions/" + encodeURIComponent(version) + "/builds", options)).data;
      paperDownloadUrl = selectPaperDownload(builds,kind,version);
    } else if (kind === "PURPUR") {
      const builds = (await axios.get("https://api.purpurmc.org/v2/purpur/" + encodeURIComponent(version), options)).data;
      if (!Array.isArray(builds?.builds?.all) || !builds.builds.all.length) throw new BadRequestException("No Purpur build exists for this version");
    } else if (kind === "FABRIC" || kind === "QUILT") {
      const base = kind === "FABRIC" ? "https://meta.fabricmc.net/v2/versions/loader/" : "https://meta.quiltmc.org/v3/versions/loader/";
      const loaders = (await axios.get(base + encodeURIComponent(version), options)).data;
      if (!Array.isArray(loaders) || !loaders.length) throw new BadRequestException("No compatible " + kind + " loader exists for this version");
    } else if (kind === "FORGE" || kind === "NEOFORGE") {
      const xml=(await axios.get(loaderMetadataUrl(kind),{...options,responseType:"text",headers:{...options.headers,Accept:"application/xml,text/xml"}})).data;
      loaderVersion=selectLoader(kind,version,loaderVersions(xml));
    } else if (kind === "SPIGOT") {
      if (row.type !== "release") throw new BadRequestException("Spigot prerelease builds are not verified");
      // Spigot availability is ultimately confirmed by the image installer.
    } else if (kind !== "VANILLA") {
      throw new BadRequestException("Unsupported Minecraft installation adapter");
    }
    const tags = (await axios.get("https://raw.githubusercontent.com/itzg/docker-minecraft-server/refs/heads/master/images.json", options)).data;
    const imageRows = Array.isArray(tags) ? tags : Array.isArray(tags?.images) ? tags.images : [];
    if (!imageRows.some((item: any) => item?.tag === "java" + major)) throw new BadRequestException("No supported Minecraft Docker runtime exists for Java " + major);
    if (cache.size >= 500) cache.clear();
    const resolved = { major, paperDownloadUrl, loaderVersion, expires: Date.now() + 300000 };
    cache.set(key, resolved);
    applyResolvedDownload(kind,version,resolved,environment);
    return "itzg/minecraft-server:java" + major;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException("Unable to verify Minecraft runtime or software availability; retry when official metadata is reachable");
  }
}
export function applyMinecraftMemory(environment: Record<string, string>, ramMb: number): void {
  if (!Number.isInteger(ramMb) || ramMb < 1024) throw new BadRequestException("Minecraft requires at least 1024 MB container RAM");
  environment.MEMORY = Math.min(Math.floor(ramMb * 0.75), ramMb - 256) + "M";
  delete environment.INIT_MEMORY;
  delete environment.MAX_MEMORY;
}
