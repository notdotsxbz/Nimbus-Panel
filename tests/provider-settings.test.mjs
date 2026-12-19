import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
require("reflect-metadata");
const { ProxmoxClient } = require("../apps/api/dist/modules/virtualization/proxmox.client.js");
const { IntegrationsService } = require("../apps/api/dist/modules/integrations/integrations.service.js");

test("Proxmox configuration discovers real templates, persists approved IDs and never returns token", async () => {
  let saved = null;
  const client = new ProxmoxClient({ readProxmoxSettings: async()=>saved, saveProxmoxSettings: async value=>{saved=value;} });
  await client.onModuleInit();
  client.request = async (_method,path) => {
    assert.equal(path,"/nodes/pve/qemu");
    return [{vmid:100,name:"Ubuntu",template:1},{vmid:101,name:"Customer",template:0}];
  };
  const input = {origin:"https://pve.example.com:8006",node:"pve",token:"user@pve!nimbus=test-token",ca:"",templates:[100]};
  const result = await client.configure(input,"owner",false);
  assert.deepEqual(result.available,[{vmid:100,name:"Ubuntu"}]);
  assert.deepEqual(result.templates,[100]);
  assert.equal(Object.hasOwn(result,"token"),false);
  assert.equal(saved.token,input.token);
  await assert.rejects(client.configure({...input,templates:[101]},"owner",true),/actual QEMU templates/);
  await assert.rejects(client.configure({...input,node:"different"},"owner",true),/fixed/);
  const restored = new ProxmoxClient({ readProxmoxSettings: async()=>saved });
  await restored.onModuleInit();
  assert.equal(restored.connection().node,"pve");
  assert.deepEqual(restored.allowedTemplates(),[100]);
});

test("Discord credentials are encrypted and cannot switch an enrolled bot identity", async () => {
  let row = null;
  const settings = {
    findOne: () => ({ lean: async()=>row, select:()=>({lean:async()=>row}) }),
    updateOne: async (_query,update)=>{row=update.$set;return {modifiedCount:1,upsertedCount:0};}
  };
  const service = new IntegrationsService(settings);
  const originalFetch=globalThis.fetch;
  const token = "fake-test-discord-token-12345";
  let id="123456789012345678";
  globalThis.fetch = async (url,init)=>{
    assert.equal(url,"https://discord.com/api/v10/users/@me");
    assert.equal(init.redirect,"error");
    return {ok:true,json:async()=>({bot:true,id})};
  };
  try {
    const status=await service.connectDiscordMfa(token,"owner");
    assert.equal(status.botId,id);
    assert.equal(Object.hasOwn(status,"botToken"),false);
    assert.ok(!row.encryptedValue.includes(token));
    assert.equal(await service.discordMfaToken(),token);
    id="987654321098765432";
    await assert.rejects(service.connectDiscordMfa("different-test-token-12345","owner"),/existing bot identity/);
    assert.equal(await service.discordMfaToken(),token);
  } finally { globalThis.fetch=originalFetch; }
});
