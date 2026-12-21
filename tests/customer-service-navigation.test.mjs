import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const id = "6b28fee8670d33e45ff9aec4";
const row = { _id: id, name: "OakMC", type: "minecraft", status: "online" };
const Box = ({ children }) => React.createElement("div", null, children);

// Render the actual page JSX with deterministic hooks and isolated network dependencies.
function renderPage(path, state, overrides = {}) {
  const source = readFileSync(new URL("../apps/web/src/app/dashboard/services/" + path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const mod = { exports: {} };
  const mocks = {
    react: { ...React, useState: (initial) => [state.length ? state.shift() : initial, () => {}],
      useEffect: () => {}, useCallback: (fn) => fn },
    "next/link": ({ children, ...props }) => React.createElement("a", props, children),
    "next/navigation": { useParams: () => ({ id }) },
    "@/lib/api": {},
    "@/components/glass": { GlassCard: Box, StatusBadge: ({ status }) => React.createElement("span", null, status),
      EmptyState: ({ title }) => React.createElement("p", null, title), CopyField: Box, Modal: () => null,
      Toast: () => null, useToast: () => ({ show: () => {}, node: null }) },
    "@/components/console-v2": { ConsoleV2: () => React.createElement("p", null, "console component") },
    "@/components/file-manager": { FileManager: ({ initialPath }) => React.createElement("p", null, "file path: " + initialPath) },
    "@/components/minecraft-properties": { MinecraftProperties: Box },
    "@/components/software-manager": { SoftwareManager: Box },
    "@/components/plugin-browser": { PluginBrowser: () => React.createElement("p",null,"Modrinth plugin browser") },
    "@/components/service-resource-graphs": { ServiceResourceGraphs: () => React.createElement("p",null,"CPU RAM Disk graphs") },
    "@/components/service-backup-download": { ServiceBackupDownload: () => React.createElement("p",null,"Create & download backup") },
    ...overrides,
  };
  new Function("require", "module", "exports", outputText)(
    (name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name), mod, mod.exports);
  return renderToStaticMarkup(React.createElement(mod.exports.default));
}

test("customer service cards link to the actual service ID regardless of status", () => {
  const html = renderPage("page.tsx", [[row, { ...row, _id: "offline-id", status: "offline" }], null]);
  assert.match(html, new RegExp('href="/dashboard/services/' + id + '"'));
  assert.match(html, /href="\/dashboard\/services\/offline-id"/);
  assert.match(html, /aria-label="Manage OakMC"/);
});

test("list request failure is shown instead of an empty service list", () => {
  const html = renderPage("page.tsx", [null, "Network failed"]);
  assert.match(html, /Network failed/);
  assert.match(html, /Retry/);
  assert.doesNotMatch(html, /No services yet/);
});

test("Minecraft detail page exposes management tabs and Modrinth browser and log folders", () => {
  const service = { ...row, ramMb: 1024, diskGb: 10, cpuPercent: 100 };
  const render = (tab) => renderPage("[id]/page.tsx", [null, null, service, tab]);
  const html = render("Overview");
  for (const tab of ["Console", "Files", "Plugins", "Logs", "Properties", "Software", "Backups"]) {
    assert.match(html, new RegExp(">" + tab + "</button>"));
  }
  assert.match(render("Plugins"), /Modrinth plugin browser/);
  assert.match(html,/CPU RAM Disk graphs/);
  assert.match(render("Backups"),/Create &amp; download backup/);
  assert.match(render("Logs"), /file path: \/logs/);
  assert.match(render("Backups"), /href="\/dashboard\/backups"/);
});

test("unavailable detail provides a retry and return link", () => {
  const html = renderPage("[id]/page.tsx", ["This service is no longer available to your account.", null, null]);
  assert.match(html, /no longer available/);
  assert.match(html, /Retry/);
  assert.match(html, /href="\/dashboard\/services"/);
});

test("private backup downloads and dashboard navigation bypass the service worker cache",()=>{
 const handlers={};
 const self={location:{origin:"https://panel.example"},addEventListener:(name,fn)=>{handlers[name]=fn}};
 const source=readFileSync(new URL("../apps/web/public/sw.js",import.meta.url),"utf8");
 new Function("self",source)(self);
 for(const path of ["/api/v1/backups/abc/download","/dashboard/services/abc"]){
   handlers.fetch({request:{method:"GET",url:self.location.origin+path,mode:"navigate"},respondWith:()=>assert.fail("private content intercepted")});
 }
});
