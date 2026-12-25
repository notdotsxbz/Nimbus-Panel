import type { Software } from "./software.schema";

type Preset = Partial<Software>;
const docker = (name:string,identifier:string,category:string,serviceTypes:string[],repository:string,website:string):Preset => ({
  name,identifier,category,serviceTypes,officialWebsite:website,sourceType:"dockerhub-tags",
  sourceConfig:{repository},dockerImage:repository.replace(/^library\//,""),
  description:"Container image versions from the upstream Docker Hub repository. Review compatibility and installation configuration before provisioning.",
  installationConfig:category==="database"||identifier==="web-wordpress"?{}:{method:"docker-image-template",imageTemplate:repository.replace(/^library\//,"")+":{version}"},syncFrequency:"24h",
});
const tags = (name:string,identifier:string,category:string,serviceTypes:string[],repository:string,website:string):Preset => ({
  name,identifier,category,serviceTypes,officialWebsite:website,sourceType:"github-tags",sourceConfig:{repository},
  description:"Upstream project versions. Requires a reviewed application installation and startup configuration; not a standalone container image.",
  installationConfig:{},syncFrequency:"24h",
});
const os = (name:string,identifier:string,website:string,sourceType:Software["sourceType"]="manual",dockerImage=""):Preset=>({
  name,identifier,category:"operating-system",serviceTypes:["vps","vds"],officialWebsite:website,sourceType,dockerImage,
  description:"OS release metadata only. Provision VPS instances using an approved hypervisor image; Docker images are not VM images.",
  supportedOperatingSystems:["linux"],installationConfig:{},syncFrequency:sourceType==="manual"?"manual":"6h",
});
export const HOSTING_PRESETS:Preset[] = [
  {...tags("Bun","runtime-bun","runtime",["nodejs","discord","website","backend"],"oven-sh/bun","https://github.com/oven-sh/bun/releases"),sourceType:"github-releases",dockerImage:"oven/bun"},
  docker("Ruby","runtime-ruby","runtime",["backend","website"],"library/ruby","https://www.ruby-lang.org/en/downloads/releases/"),
  docker("Rust","runtime-rust","runtime",["backend"],"library/rust","https://static.rust-lang.org/dist/channel-rust-stable.toml"),
  docker("Valkey","database-valkey","database",["database"],"valkey/valkey","https://github.com/valkey-io/valkey/releases"),
  tags("SQLite","database-sqlite","database",["database"],"sqlite/sqlite","https://www.sqlite.org/download.html"),
  os("Ubuntu","os-ubuntu","https://changelogs.ubuntu.com/meta-release-lts","ubuntu-lts","ubuntu"),
  os("Debian","os-debian","https://www.debian.org/releases/","manual","debian"),
  os("AlmaLinux","os-almalinux","https://repo.almalinux.org/almalinux/"),
  os("Rocky Linux","os-rockylinux","https://download.rockylinux.org/pub/rocky/"),
  os("Fedora","os-fedora","https://fedoraproject.org/releases/"),
  os("Alpine Linux","os-alpine","https://alpinelinux.org/releases/","manual","alpine"),
  docker("Nginx","web-nginx","web-hosting",["website"],"library/nginx","https://nginx.org/en/download.html"),
  docker("Apache HTTP Server","web-apache","web-hosting",["website"],"library/httpd","https://httpd.apache.org/download.cgi"),
  docker("Caddy","web-caddy","web-hosting",["website"],"library/caddy","https://caddyserver.com/download"),
  tags("OpenLiteSpeed","web-openlitespeed","web-hosting",["website"],"litespeedtech/openlitespeed","https://openlitespeed.org/downloads/"),
  {...docker("PHP-FPM","web-php-fpm","web-hosting",["website"],"library/php","https://www.php.net/releases/index.php"),sourceType:"php-releases",sourceConfig:{},installationConfig:{}},
  docker("WordPress","web-wordpress","web-hosting",["website"],"library/wordpress","https://wordpress.org/download/"),
  tags("Laravel","web-laravel","web-hosting",["website"],"laravel/framework","https://laravel.com/docs"),
  docker("Node.js Web Hosting","web-nodejs","web-hosting",["website"],"library/node","https://nodejs.org/"),
  docker("Static HTML Hosting","web-static","web-hosting",["website"],"library/nginx","https://nginx.org/en/download.html"),
  docker("Node.js Discord Bot","discord-nodejs","discord-hosting",["discord"],"library/node","https://nodejs.org/"),
  docker("Python Discord Bot","discord-python","discord-hosting",["discord"],"library/python","https://www.python.org/"),
  tags("Discord.js","discord-js","discord-hosting",["discord"],"discordjs/discord.js","https://discord.js.org/"),
  tags("Discord.py","discord-py","discord-hosting",["discord"],"Rapptz/discord.py","https://discordpy.readthedocs.io/"),
  tags("Eris","discord-eris","discord-hosting",["discord"],"abalabahaha/eris","https://github.com/abalabahaha/eris"),
  tags("Java JDA","discord-jda","discord-hosting",["discord"],"discord-jda/JDA","https://github.com/discord-jda/JDA"),
  {name:"Custom Discord Bot Docker",identifier:"discord-custom-docker",category:"discord-hosting",serviceTypes:["discord"],sourceType:"manual",description:"Administrator-reviewed custom bot container.",installationConfig:{}},
  docker("Node.js Backend","backend-nodejs","backend-hosting",["backend"],"library/node","https://nodejs.org/"),
  tags("Express.js","backend-express","backend-hosting",["backend"],"expressjs/express","https://expressjs.com/"),
  tags("NestJS","backend-nestjs","backend-hosting",["backend"],"nestjs/nest","https://nestjs.com/"),
  docker("Python Backend","backend-python","backend-hosting",["backend"],"library/python","https://www.python.org/"),
  tags("Django","backend-django","backend-hosting",["backend"],"django/django","https://www.djangoproject.com/"),
  tags("Flask","backend-flask","backend-hosting",["backend"],"pallets/flask","https://flask.palletsprojects.com/"),
  tags("FastAPI","backend-fastapi","backend-hosting",["backend"],"fastapi/fastapi","https://fastapi.tiangolo.com/"),
  docker("Go Backend","backend-go","backend-hosting",["backend"],"library/golang","https://go.dev/"),
  tags("Java Spring Boot","backend-spring","backend-hosting",["backend"],"spring-projects/spring-boot","https://spring.io/projects/spring-boot"),
  {...tags(".NET ASP.NET Core","backend-aspnet","backend-hosting",["backend"],"dotnet/aspnetcore","https://dotnet.microsoft.com/"),sourceType:"dotnet-index",sourceConfig:{channelVersion:"10.0"},dockerImage:"mcr.microsoft.com/dotnet/aspnet"},
  tags("PHP Laravel","backend-laravel","backend-hosting",["backend"],"laravel/framework","https://laravel.com/docs"),
  tags("Ruby on Rails","backend-rails","backend-hosting",["backend"],"rails/rails","https://rubyonrails.org/"),
  {name:"VPS Hosting",identifier:"vps-hosting",category:"vps-hosting",serviceTypes:["vps","vds"],sourceType:"manual",description:"Requires an approved virtualization provider and bootable OS template.",installationConfig:{}},
];
// Container source annotations for existing entries; no change to their installation configuration.
export const EXISTING_IMAGES:Record<string,string>={"runtime-nodejs":"node","runtime-python":"python","runtime-php":"php","runtime-go":"golang","runtime-java-temurin":"eclipse-temurin","runtime-dotnet":"mcr.microsoft.com/dotnet/aspnet","database-mongodb":"mongo","database-mariadb":"mariadb","database-mysql":"mysql","database-postgresql":"postgres","database-redis":"redis"};
export function releaseChannel(version:string,prerelease=false,lts=false):string {
  if (/(?:^|[.\-_/\d])(?:alpha|a)(?:\d|[.\-]|$)/i.test(version)) return "alpha";
  if (/(?:^|[.\-_/\d])(?:beta|b)(?:\d|[.\-]|$)/i.test(version)) return "beta";
  if (prerelease||/(?:^|[.\-_/\d])(?:rc|preview|snapshot|nightly|dev|pre|milestone|ea)(?:\d|[.\-]|$)/i.test(version)) return "prerelease";
  return lts?"lts":"stable";
}
export function parseUbuntuLts(text:string) {
  if(typeof text!=="string")throw new Error("Invalid Ubuntu release metadata");
  return text.split(/\r?\n\s*\r?\n/).flatMap(block=>{
    const version=/^Version:\s*(\d+\.\d+(?:\.\d+)?)\s+LTS\s*$/m.exec(block)?.[1];
    if(!version)return [];
    return [{version,prerelease:false,channel:"lts",deprecated:/^Supported:\s*0\s*$/m.test(block),sourceUrl:"https://changelogs.ubuntu.com/meta-release-lts",metadata:{lts:true}}];
  });
}
