import { BadRequestException } from "@nestjs/common";
import axios from "axios";

const options = { timeout: 15000, maxRedirects: 0, headers: { Accept: "application/json", "User-Agent": "NIMBUS-Software-Manager/1.0" } };
const manifest = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const cache = new Map<string, { major: number; expires: number }>();
// Keep the API deadline longer than the agent's bounded image pull, health and version checks.
export function installationRequestTimeout(image: string, versionProbe = ""): number {
  return versionProbe === "minecraft-log" || isMinecraftImage(image) ? 35 * 60_000 : 15 * 60_000;
}
export function isMinecraftImage(image: string): boolean {
  return /^itzg[/]minecraft-server(?::|@|$)/.test(image);
}
export async function minecraftRuntime(version: string, type: string): Promise<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version)) throw new BadRequestException("Select an exact Minecraft game version");
  const kind = type.toUpperCase();
  const key = kind + ":" + version;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return "itzg/minecraft-server:java" + cached.major;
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
    if (kind === "PAPER" || kind === "FOLIA") {
      const builds = (await axios.get("https://fill.papermc.io/v3/projects/" + kind.toLowerCase() + "/versions/" + encodeURIComponent(version) + "/builds", options)).data;
      if (!Array.isArray(builds) || !builds.some((x: any) => typeof x?.downloads?.["server:default"]?.url === "string")) throw new BadRequestException("No downloadable " + kind + " build exists for this Minecraft version");
    } else if (kind === "PURPUR") {
      const builds = (await axios.get("https://api.purpurmc.org/v2/purpur/" + encodeURIComponent(version), options)).data;
      if (!Array.isArray(builds?.builds?.all) || !builds.builds.all.length) throw new BadRequestException("No Purpur build exists for this version");
    } else if (kind === "FABRIC" || kind === "QUILT") {
      const base = kind === "FABRIC" ? "https://meta.fabricmc.net/v2/versions/loader/" : "https://meta.quiltmc.org/v3/versions/loader/";
      const loaders = (await axios.get(base + encodeURIComponent(version), options)).data;
      if (!Array.isArray(loaders) || !loaders.length) throw new BadRequestException("No compatible " + kind + " loader exists for this version");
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
    cache.set(key, { major, expires: Date.now() + 300000 });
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
