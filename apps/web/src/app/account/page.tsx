"use client";
import { SlideAction, confirmDeletion } from "@/components/action-confirmation";
import { LoginSessions } from "@/components/login-sessions";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { imageData } from "@/components/portal-content";
import { HostingAssistant } from "@/components/hosting-assistant";
import { api, logout } from "@/lib/api";
import { GlassCard, Toast, useToast } from "@/components/glass";
import { DiscordMfaSettings } from "@/components/discord-mfa-settings";
import { syncAppearance } from "@/lib/theme";
import { ANIMATION_PRESETS } from "@nimbus/shared";

interface ThemeRow {
  key: string;
  name: string;
  mode: string;
  isBuiltIn: boolean;
}

interface PublicSettings {
  allowCustomerThemes: boolean;
  allowCustomerAnimations: boolean;
  defaultThemeKey: string;
  defaultAnimationPreset: string;
}

interface MeAppearance {
  themeKey: string;
  colorMode: "light" | "dark" | "system";
  animationsEnabled: boolean;
  reducedMotion: boolean;
  animationPreset: string;
}

export default function AccountSettings() {
  const router = useRouter();
  const [user, setUser] = useState<{ username: string; email: string; role: string; mustChangePassword?: boolean; createdAt?:string } | null>(null);
  const [profile,setProfile]=useState({banner:"",avatar:""});
  const [uploading,setUploading]=useState(false);
  const [themes, setThemes] = useState<ThemeRow[]>([]);
  const [pub, setPub] = useState<PublicSettings | null>(null);
  const [prefs, setPrefs] = useState<MeAppearance | null>(null);
  const { show, node } = useToast();
  // Visible Back navigation — Settings must never be a dead end.
  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push("/dashboard");
  };

  useEffect(() => {
    void (async () => {
      try {
        setUser(await api.get<typeof user>("/auth/me"));
        void api.get<typeof profile>("/portal/profile").then(setProfile).catch(()=>{});
      } catch {
        router.replace("/login");
        return;
      }
      try {
        const [t, s, me] = await Promise.all([
          api.get<{ items?: ThemeRow[] } | ThemeRow[]>("/appearance/themes"),
          api.get<PublicSettings>("/appearance/public-settings"),
          api.get<MeAppearance>("/appearance/me"),
        ]);
        setThemes(Array.isArray(t) ? t : t.items ?? []);
        setPub(s);
        setPrefs(me);
      } catch {
        /* appearance is optional — leave defaults */
      }
    })();
  }, [router]);

  const savePrefs = async (patch: Partial<MeAppearance>) => {
    try {
      setPrefs(await api.put<MeAppearance>("/appearance/me", patch));
      await syncAppearance(true); // apply immediately across the whole app
      show("Appearance updated", "ok");
    } catch (err) {
      show(err instanceof Error ? err.message : "Update failed", "err");
    }
  };

  const resetPrefs = async () => {
    if (!confirm("Reset your appearance preferences to the panel defaults?")) return;
    await api.post("/appearance/me/reset");
    await syncAppearance(true);
    const me = await api.get<MeAppearance>("/appearance/me");
    setPrefs(me);
    show("Appearance reset to defaults", "ok");
  };

  const changePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if(f.get("next")!==f.get("confirm")){show("Passwords do not match","err");return;}
    try {
      await api.post("/users/me/password", { current: f.get("current"), next: f.get("next") });
      logout();
      router.replace("/login");
    } catch (err) {
      show(err instanceof Error ? err.message : "Change failed", "err");
    }
  };

  const changeUsername = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.patch("/users/me/username", { username: f.get("username") });
      const refreshed=await api.get<typeof user>("/auth/me");setUser(refreshed);
      const saved=localStorage.getItem("nimbus.user");if(saved&&refreshed)localStorage.setItem("nimbus.user",JSON.stringify({...JSON.parse(saved),username:refreshed.username}));
      show("Username updated", "ok");
    } catch (err) {
      show(err instanceof Error ? err.message : "Change failed", "err");
    }
  };

  async function updateImage(field:"banner"|"avatar",file?:File){
    if (!file && !await confirmDeletion(field === "banner" ? "Remove your profile banner?" : "Remove your profile picture?")) return;
    setUploading(true);try{const data=file?await imageData(file,field==="banner"?600000:300000):"";setProfile(await api.patch<typeof profile>("/portal/profile",{[field]:data}));show("Profile updated","ok");}catch(e){show(e instanceof Error?e.message:"Upload failed","err");}finally{setUploading(false);}
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-8">
      {user?.mustChangePassword ? (
        <GlassCard className="border-amber-400/30 p-5" role="alert">
          <p className="text-sm text-amber-300">
            You are using initial credentials. Change your password below — this is required.
          </p>
        </GlassCard>
      ) : null}

      <header className="flex items-center justify-between gap-3">
        <button className="btn-ghost !px-3" onClick={goBack} aria-label="Go back">← Back</button>
        <h1 className="text-2xl font-semibold">Account Settings</h1>
      </header>
      <GlassCard className="relative overflow-hidden !p-0">
        <div className="relative h-56 bg-[radial-gradient(ellipse_at_20%_20%,#315476,transparent_55%),linear-gradient(140deg,#14233a,#153b36)] sm:h-72">
          {profile.banner&&<img src={profile.banner} alt="" className="absolute inset-0 h-full w-full object-cover"/>}
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#101827]/10 to-[#101827]"/>
          <div className="absolute right-4 top-4 flex flex-wrap gap-2"><label className="btn-ghost cursor-pointer bg-black/40">Change banner<input className="sr-only" disabled={uploading} type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)void updateImage("banner",f);}}/></label>{profile.banner&&<button disabled={uploading} className="btn-ghost bg-black/40" onClick={()=>void updateImage("banner")}>Remove</button>}</div>
        </div>
        <div className="relative -mt-16 flex flex-wrap items-end gap-5 bg-gradient-to-b from-transparent to-[#101827]/65 px-6 pb-6">
          <div className="grid h-28 w-28 shrink-0 place-items-center overflow-hidden rounded-3xl border-4 border-[#101827] bg-[#24425d] text-4xl font-semibold text-white shadow-xl">{profile.avatar?<img src={profile.avatar} className="h-full w-full object-cover" alt="Profile picture"/>:user?.username.slice(0,2).toUpperCase()||"N"}</div>
          <div className="min-w-0 flex-1"><h2 className="break-words text-2xl font-semibold">{user?.username||"Loading…"}</h2><p className="break-all text-sm text-muted">{user?.email}</p><p className="mt-1 text-xs text-muted capitalize">{user?.role}{user?.createdAt?" · Joined "+new Date(user.createdAt).toLocaleDateString(undefined,{month:"long",year:"numeric"}):""}</p></div>
          <div className="flex flex-wrap gap-2"><label className="btn-ghost cursor-pointer">Choose profile picture<input className="sr-only" disabled={uploading} type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];if(f)void updateImage("avatar",f);}}/></label>{profile.avatar&&<button className="btn-ghost" disabled={uploading} onClick={()=>void updateImage("avatar")}>Remove picture</button>}</div>
        </div>
      </GlassCard>
      <GlassCard className="grid gap-4 p-6 sm:grid-cols-[1fr_2fr]"><div><h2 className="font-semibold">Email address</h2><p className="mt-1 text-sm text-muted">Your sign-in and contact address. Contact support to change it securely.</p></div><input className="input w-full" readOnly aria-label="Account email" value={user?.email??""}/></GlassCard>

      <GlassCard className="p-6">
        <h2 className="mb-4 font-semibold">Change password</h2>
        <form onSubmit={changePassword} className="space-y-4">
          <div>
            <label className="label" htmlFor="p-current">Current password</label>
            <input id="p-current" name="current" type="password" required className="input" autoComplete="current-password" />
          </div>
          <div>
            <label className="label" htmlFor="p-next">New password (min 8 chars)</label>
            <input id="p-next" name="next" type="password" required minLength={8} className="input" autoComplete="new-password" />
          </div>
          <div><label className="label" htmlFor="p-confirm">Confirm new password</label><input id="p-confirm" name="confirm" type="password" required minLength={8} className="input" autoComplete="new-password"/></div>
          <SlideAction submit label="Update password & sign out" className="w-full" />
        </form>
      </GlassCard>

      <GlassCard className="p-6">
        <h2 className="mb-4 font-semibold">Change username</h2>
        <form onSubmit={changeUsername} className="space-y-4">
          <div>
            <label className="label" htmlFor="u-new">New username</label>
            <input
              id="u-new"
              name="username"
              required
              className="input"
              pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,31}"
              defaultValue={user?.username}
            />
          </div>
          <button className="btn-ghost">Update username</button>
        </form>
      </GlassCard>

      <DiscordMfaSettings />
      <LoginSessions />
      <GlassCard className="p-6">
        <h2 className="mb-2 font-semibold">Appearance</h2>
        {pub && prefs ? (
          <div className="space-y-4 text-sm">
            <div>
              <label className="label" htmlFor="ap-theme">Theme</label>
              {pub.allowCustomerThemes ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {themes.map((t) => (
                    <button
                      key={t.key}
                      onClick={() => void savePrefs({ themeKey: t.key })}
                      className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors ${
                        prefs.themeKey === t.key || (prefs.themeKey === undefined && t.key === pub.defaultThemeKey)
                          ? "bg-white/10 font-medium"
                          : "glass-soft hover:bg-white/5"
                      }`}
                    >
                      <span>{t.name}</span>
                      <span className="text-[10px] uppercase tracking-wider text-muted">{t.mode}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="glass-soft px-3.5 py-2.5 text-muted">Theme selection is managed by your administrator.</p>
              )}
            </div>

            <div>
              <label className="label" htmlFor="ap-mode">Color mode</label>
              <select
                id="ap-mode"
                className="input"
                value={prefs.colorMode}
                onChange={(e) => void savePrefs({ colorMode: e.target.value as MeAppearance["colorMode"] })}
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <span>Animations</span>
              <input
                type="checkbox" className="h-5 w-5 accent-white" aria-label="Animations enabled"
                checked={prefs.animationsEnabled}
                onChange={(e) => void savePrefs({ animationsEnabled: e.target.checked })}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <span>Reduced motion</span>
              <input
                type="checkbox" className="h-5 w-5 accent-white" aria-label="Reduced motion"
                checked={prefs.reducedMotion}
                onChange={(e) => void savePrefs({ reducedMotion: e.target.checked })}
              />
            </div>

            {pub.allowCustomerAnimations ? (
              <div>
                <label className="label" htmlFor="ap-preset">Animation preset</label>
                <select
                  id="ap-preset"
                  className="input"
                  value={prefs.animationPreset ?? pub.defaultAnimationPreset}
                  onChange={(e) => void savePrefs({ animationPreset: e.target.value })}
                >
                  {ANIMATION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="glass-soft px-3.5 py-2.5 text-muted">Animation preferences are managed by your administrator.</p>
            )}

            <button className="btn-ghost" onClick={() => void resetPrefs()}>Reset to default</button>
          </div>
        ) : (
          <p className="text-sm text-muted">Loading appearance preferences…</p>
        )}
      </GlassCard>

      <GlassCard className="p-6">
        <h2 className="mb-2 font-semibold">Install as app (PWA)</h2>
        <p className="text-sm text-muted">
          Android: open the browser menu → “Install app”. iPhone: Share → “Add to Home Screen”.
          Desktop: use the install icon in the address bar. NIMBUS runs standalone and keeps
          essential controls available; no private data is cached offline.
        </p>
      </GlassCard>

      <Link href="/terms" className="text-xs text-muted underline">Terms and Conditions</Link>
      {!!user&&<HostingAssistant/>}
      {node}
    </div>
  );
}

