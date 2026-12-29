"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, currentUser } from "@/lib/api";
type RecycleItem={id:string;path:string;deletedAt:string;expiresAt:string};
import { GlassCard, Modal, useToast } from "@/components/glass";

interface FileEntry {
  name: string;
  type: "file" | "dir";
  size: number;
  mode: string;
  modTime: string;
}

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Universal file manager — browses and edits files inside the service's own
 *  directory on its node. All operations go through the authenticated panel
 *  API; path traversal is rejected server-side. */
export function FileManager({
  serviceId,
  initialPath,
  onPathConsumed,
}: {
  serviceId: string;
  initialPath?: string;
  onPathConsumed?: () => void;
}) {
  const [path, setPath] = useState(initialPath ?? "/");
  useEffect(() => {
    if (initialPath) onPathConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [binOpen,setBinOpen]=useState(false);
  const [bin,setBin]=useState<RecycleItem[]|null>(null);
  const [binError,setBinError]=useState("");
  const [binBusy,setBinBusy]=useState(false);
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [editor, setEditor] = useState<{ path: string; content: string; dirty: boolean } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const actionLock = useRef(false);
  const [menu, setMenu] = useState<{ entry: FileEntry; left: number; top: number } | null>(null);
  const menuAnchor = useRef<HTMLButtonElement | null>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { show, node } = useToast();

  const loadSequence = useRef(0);
  const load = useCallback(async (p: string) => {
    const sequence = ++loadSequence.current;
    try {
      const out = await api.get<{ entries: FileEntry[] }>(`/services/${serviceId}/files?path=${encodeURIComponent(p)}`);
      if (sequence === loadSequence.current) setEntries(out.entries ?? []);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      show(err instanceof Error ? err.message : "Failed to list files", "err");
      setEntries([]);
    }
  }, [serviceId, show]);

  useEffect(() => {
    setEntries(null);
    void load(path);
  }, [load, path]);

  useEffect(() => {
    if (!menu) return;
    const close = () => { setMenu(null); menuAnchor.current?.focus(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const buttons = Array.from(menuPanel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (!buttons.length) return;
        event.preventDefault();
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    };
    menuPanel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    window.addEventListener("keydown",onKey);
    window.addEventListener("resize",close);
    return () => { window.removeEventListener("keydown",onKey); window.removeEventListener("resize",close); };
  }, [menu]);

  const join = (base: string, name: string) => (base === "/" ? `/${name}` : `${base}/${name}`);

  const openFile = async (name: string) => {
    const p = join(path, name);
    try {
      const out = await api.get<{ content: string }>(`/services/${serviceId}/files/content?path=${encodeURIComponent(p)}`);
      setEditor({ path: p, content: out.content, dirty: false });
    } catch (err) {
      show(err instanceof Error ? err.message : "Cannot open file", "err");
    }
  };

  const saveFile = async () => {
    if (!editor) return;
    try {
      await api.post(`/services/${serviceId}/files/write`, { path: editor.path, content: editor.content });
      setEditor({ ...editor, dirty: false });
      show("File saved", "ok");
    } catch (err) {
      show(err instanceof Error ? err.message : "Save failed", "err");
    }
  };

  const createEntry = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    if (!name || name.includes("/") || name.includes("..")) return show("Invalid name", "err");
    const p = join(path, name);
    try {
      if (f.get("kind") === "dir") await api.post(`/services/${serviceId}/files/mkdir`, { path: p });
      else await api.post(`/services/${serviceId}/files/write`, { path: p, content: "" });
      setCreateOpen(false);
      void load(path);
    } catch (err) {
      show(err instanceof Error ? err.message : "Create failed", "err");
    }
  };

  const loadBin=async()=>{
    setBin(null);setBinError("");
    try{const result=await api.get<{entries:RecycleItem[]}>(`/services/${serviceId}/files/recycle`);setBin(result.entries??[]);}
    catch(error){setBinError(error instanceof Error?error.message:"Recycle bin unavailable");}
  };
  const binAction=async(entry:RecycleItem,action:"restore"|"purge")=>{
    if(binBusy)return;
    if(action==="purge"&&!await confirmDeletion("Permanently delete "+entry.path+"?"))return;
    setBinBusy(true);try{
      await api.post(`/services/${serviceId}/files/recycle/${action}`,{id:entry.id});
      show(action==="restore"?"File restored":"File permanently removed","ok");
      await loadBin();await load(path);
    }catch(error){show(error instanceof Error?error.message:"Recycle operation failed","err");}finally{setBinBusy(false);}
  };
  const runAction = async (action: string, entry: FileEntry) => {
    setMenu(null);
    menuAnchor.current?.focus();
    if (actionLock.current || uploading) return;
    if (action === "Edit") { await openFile(entry.name); return; }
    const source = join(path,entry.name);
    let to: string | undefined;
    if (action === "Delete") {
      if (!await confirmDeletion('Move "' + entry.name + '" to the recycle bin? It is automatically removed after 24 hours.')) return;
    } else if (action === "Rename") {
      const name = prompt("New name:",entry.name);
      if (!name || name === entry.name) return;
      if (name.includes("/") || name.includes("\\") || name === "." || name === "..") return show("Invalid name","err");
      to = join(path,name);
    } else if (action === "Move" || action === "Copy" || action === "Compress") {
      const fallback = action === "Copy" ? source + "-copy" : action === "Compress" ? source + ".zip" : source;
      const value = prompt(action === "Compress" ? "ZIP archive path:" : action + " to (full path, including name):",fallback);
      if (!value || value === source) return;
      if (!value.startsWith("/")) return show("Enter a path starting with /","err");
      to = value;
    }
    actionLock.current = true;
    setActiveAction(action);
    try {
      if (action === "Download") {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(),125_000);
        try {
          const response = await api.raw("/services/"+serviceId+"/files/download?path="+encodeURIComponent(source),{signal:controller.signal});
          if (!response.ok) throw new Error((await response.json().catch(()=>({}))).message || "Download failed (HTTP "+response.status+")");
          const length = Number(response.headers.get("content-length"));
          if (!response.headers.has("content-length") || !Number.isSafeInteger(length) || length < 0 || length > 100*1024*1024) throw new Error("Invalid download size");
          const blob = await response.blob();
          if (blob.size !== length) throw new Error("Incomplete download");
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = entry.name + (entry.type === "dir" ? ".zip" : "");
          document.body.appendChild(link);
          try { link.click(); } finally { link.remove(); setTimeout(()=>URL.revokeObjectURL(url),60_000); }
          show("Download ready","ok");
        } finally { clearTimeout(timer); }
      } else {
        await api.post("/services/"+serviceId+"/files/"+action.toLowerCase(),{path:source,to});
        show(action==="Delete"?"Moved to recycle bin for 24 hours":action+" completed","ok");
        await load(path);
      }
    } catch (err) {
      show(err instanceof Error ? err.message : action+" failed","err");
    } finally {
      setActiveAction(null);
      actionLock.current = false;
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        if (file.size > 100 * 1024 * 1024) { show(`"${file.name}" exceeds 100 MiB`, "err"); continue; }
        try {
          const result = await api.raw(`/services/${serviceId}/files/upload?path=${encodeURIComponent(join(path,file.name))}`, { method:"POST", headers:{"content-type":"application/octet-stream"}, body:file });
          if (!result.ok) throw new Error((await result.json().catch(()=>({}))).message || `HTTP ${result.status}`);
          show(`Uploaded ${file.name}`, "ok");
        } catch (error) { show(`Upload failed: ${error instanceof Error ? error.message : file.name}`, "err"); }
      }
    } finally { setUploading(false); if(fileInput.current) fileInput.current.value = ""; }
    void load(path);
  };

  const crumbs = path.split("/").filter(Boolean);

  return (
    <GlassCard className="p-4">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="glass-soft flex flex-1 flex-wrap items-center gap-1 px-3 py-2 font-mono text-xs">
          <button className="hover:underline" disabled={!!activeAction || uploading} onClick={() => setPath("/")}>root</button>
          {crumbs.map((c, i) => (
            <span key={i}>
              {" / "}
              <button className="hover:underline" disabled={!!activeAction || uploading} onClick={() => setPath("/" + crumbs.slice(0, i + 1).join("/"))}>{c}</button>
            </span>
          ))}
        </div>
        <button className="btn-ghost !px-3 text-xs" disabled={!!activeAction || uploading} onClick={()=>{setBinOpen(true);void loadBin();}}>Recycle bin</button>
        <button className="btn-ghost !px-3 text-xs" disabled={!!activeAction || uploading} onClick={() => setCreateOpen(true)}>+ New</button>
        <button className="btn-ghost !px-3 text-xs" disabled={uploading || !!activeAction} onClick={() => fileInput.current?.click()}>{uploading ? "Uploading…" : "Upload (100 MiB)"}</button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
      </div>

      {binOpen&&<section className="mt-4 rounded-xl border border-white/10 p-4">
        <div className="flex items-center justify-between"><h3 className="font-semibold">Recycle bin</h3><button className="btn-ghost text-xs" onClick={()=>setBinOpen(false)}>Close</button></div>
        <p className="my-2 text-xs text-muted">Files expire 24 hours after deletion. Restores never overwrite an existing file; recreate a missing parent directory first.</p>
        {binError?<p role="alert" className="text-sm text-err">{binError} <button className="btn-ghost" onClick={()=>void loadBin()}>Retry</button></p>:bin===null?<p className="text-sm text-muted">Loading…</p>:!bin.length?<p className="text-sm text-muted">Recycle bin is empty.</p>:bin.map(entry=><div key={entry.id} className="flex flex-wrap items-center gap-2 border-t border-white/10 py-2"><div className="min-w-0 flex-1"><p className="break-all text-sm">{entry.path}</p><p className="text-xs text-muted">Expires {new Date(entry.expiresAt).toLocaleString()}</p></div><button className="btn-ghost text-xs" disabled={binBusy} onClick={()=>void binAction(entry,"restore")}>Restore</button>{["owner","admin"].includes(currentUser()?.role??"")&&<button className="btn-danger text-xs" disabled={binBusy} onClick={()=>void binAction(entry,"purge")}>Permanently delete</button>}</div>)}
      </section>}
      {activeAction ? <p role="status" className="mt-2 text-xs text-muted">{activeAction} in progress…</p> : null}
      {/* listing */}
      <div className="mt-3 overflow-x-auto">
        {entries === null ? (
          <p className="py-8 text-center text-sm text-muted">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">Empty directory.</p>
        ) : (
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-muted">
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Size</th>
                <th className="px-3 py-2 font-medium">Modified</th>
                <th className="px-3 py-2 font-medium">Perms</th>
                <th className="px-3 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {path !== "/" ? (
                <tr className="border-b border-white/5">
                  <td className="px-3 py-2" colSpan={5}>
                    <button className="text-muted hover:underline" disabled={!!activeAction || uploading} onClick={() => setPath(path.split("/").slice(0, -1).join("/") || "/")}>← parent directory</button>
                  </td>
                </tr>
              ) : null}
              {entries.map((e) => {
                const p = join(path, e.name);
                return (
                  <tr key={e.name} className="border-b border-white/5 hover:bg-white/[0.03]">
                    <td className="px-3 py-2">
                      {e.type === "dir" ? (
                        <button className="inline-flex items-center gap-2 text-left font-medium hover:underline" disabled={!!activeAction || uploading} onClick={() => setPath(p)}><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-sky-300" fill="currentColor" fillOpacity=".2" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 10h18" fill="none"/></svg>{e.name}</button>
                      ) : (
                        <button className="inline-flex items-center gap-2 text-left hover:underline" disabled={!!activeAction || uploading} onClick={() => void openFile(e.name)}><svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-slate-300" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d="M6 3h8l4 4v14H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" fill="currentColor" fillOpacity=".09"/><path d="M14 3v5h4M9 12h5m-5 4h5"/></svg>{e.name}</button>
                      )}
                    </td>
                    <td className="tnum px-3 py-2 text-xs text-muted">{e.type === "dir" ? "—" : fmtSize(e.size)}</td>
                    <td className="px-3 py-2 text-xs text-muted">{new Date(e.modTime).toLocaleString()}</td>
                    <td className="px-3 py-2 font-mono text-xs text-muted">{e.mode}</td>
                    <td className="px-3 py-2 text-right">
                      <button className="btn-ghost !px-3 !py-1 text-lg leading-none" aria-label={"Actions for "+e.name} aria-haspopup="dialog" aria-expanded={menu?.entry.name === e.name} disabled={!!activeAction || uploading} onClick={(event) => {
                        menuAnchor.current = event.currentTarget;
                        const rect = event.currentTarget.getBoundingClientRect();
                        setMenu({entry:e,left:Math.max(8,Math.min(rect.right-224,window.innerWidth-232)),top:Math.max(8,Math.min(rect.bottom+6,window.innerHeight-350))});
                      }}>⋯</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {menu && createPortal(
        <div className="fixed inset-0 z-[80]" onClick={() => { setMenu(null); menuAnchor.current?.focus(); }}>
          <div ref={menuPanel} role="dialog" aria-label={"Actions for "+menu.entry.name} onClick={event=>event.stopPropagation()} className="fixed w-56 max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto rounded-xl border border-white/15 bg-[#17191f] p-2 text-white shadow-2xl" style={{left:menu.left,top:menu.top}}>
            <p className="truncate px-2 pb-2 pt-1 text-xs text-white/50" title={menu.entry.name}>{menu.entry.name}</p>
            {[
              ["Edit","M4 16v4h4L20 8l-4-4L4 16zm10-10 4 4"],
              ["Rename","M4 5h16M12 5v14M8 19h8"],
              ["Move","M4 12h16m-6-6 6 6-6 6M4 5v14"],
              ["Copy","M8 8h12v12H8zM4 16V4h12"],
              ["Download","M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"],
              ["Compress","M4 5h16v4H4zM6 9v11h12V9m-8 4h4"],
              ["Delete","M4 6h16M9 6V3h6v3M7 6l1 14h8l1-14M10 10v6m4-6v6"],
            ].map(([label,d])=>(
              <button key={label} type="button" disabled={label==="Edit" && (menu.entry.type==="dir" || menu.entry.size>512*1024)} onClick={()=>void runAction(label,menu.entry)} className={"flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm outline-none hover:bg-white/10 focus-visible:bg-white/10 disabled:opacity-30 "+(label==="Delete"?"mt-1 border-t border-white/10 text-rose-300":"")}>
                <svg aria-hidden="true" className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>
                {label}
              </button>
            ))}
          </div>
        </div>, document.body
      )}

      {/* editor */}
      <Modal wide open={editor !== null} title={`Edit: ${editor?.path ?? ""}`} onClose={() => editor?.dirty && !confirm("Discard unsaved changes?") ? undefined : setEditor(null)}>
        {editor ? (
          <div className="flex h-full min-h-0 flex-col gap-3">
            <textarea
              className="input min-h-0 flex-1 resize-none font-mono text-sm leading-6"
              value={editor.content}
              onChange={(e) => setEditor({ ...editor, content: e.target.value, dirty: true })}
              spellCheck={false}
              aria-label="File content"
            />
            <div className="flex gap-2">
              <button className="btn-primary flex-1" onClick={() => void saveFile()} disabled={!editor.dirty}>
                {editor.dirty ? "Save changes" : "Saved"}
              </button>
              <button className="btn-ghost flex-1" onClick={() => (editor.dirty && !confirm("Discard unsaved changes?") ? undefined : setEditor(null))}>Close</button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* create */}
      <Modal open={createOpen} title="Create file or folder" onClose={() => setCreateOpen(false)}>
        <form onSubmit={createEntry} className="space-y-4">
          <div>
            <label className="label" htmlFor="f-name">Name</label>
            <input id="f-name" name="name" required className="input font-mono" />
          </div>
          <div>
            <label className="label" htmlFor="f-kind">Kind</label>
            <select id="f-kind" name="kind" className="input" defaultValue="file">
              <option value="file">File</option>
              <option value="dir">Folder</option>
            </select>
          </div>
          <button className="btn-primary w-full">Create</button>
        </form>
      </Modal>

      {node}
    </GlassCard>
  );
}
