import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CheckCheck, Settings2, X } from "lucide-react";
import { useAuthStore } from "../../store/authStore";

const base = import.meta.env.VITE_NOTIFICATION_URL;
const categories = ["auth_security", "groups", "messaging", "calls", "expenses", "payments", "location", "events"];
const button = "rounded-xl border border-[var(--cu-border)] px-3 py-2 text-sm hover:bg-[var(--cu-accent-soft)] disabled:opacity-50";

export function NotificationCenter({ userId, groups, open, navigate, setCount }) {
  const token = useAuthStore(s => s.accessToken);
  const cache = useQueryClient();
  const [filter, setFilter] = useState("");
  const [settings, setSettings] = useState(false);
  const [connected, setConnected] = useState(false);
  const [denied, setDenied] = useState(false);
  const key = ["notifications", userId];
  async function request(path, method = "GET", body) {
    const res = await fetch(base + "/notifications" + path, {
      method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error([401,403].includes(res.status) ? "Access denied" : "Could not update notifications");
    return res.status === 204 ? null : res.json();
  }
  useEffect(() => {
    if (!base || !token || !userId) return;
    const controller = new AbortController();
    let timer;
    async function connect() {
      try {
        const res = await fetch(base + "/notifications/stream", {
          headers: { Authorization: "Bearer " + token }, signal: controller.signal,
        });
        if (!res.ok) throw Error();
        let buffer = "";
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk;
          const frames = buffer.split("\n\n");
          buffer = frames.pop();
          for (const frame of frames) {
            if (!frame.startsWith("data: ")) continue;
            setConnected(true);
            setCount(JSON.parse(frame.slice(6)).unread);
            cache.invalidateQueries({ queryKey: ["notifications", userId] });
          }
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (!controller.signal.aborted) {
        setConnected(false);
        setCount(0);
        timer = setTimeout(connect, 5000);
      }
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
      setCount(0);
      cache.removeQueries({ queryKey: ["notifications", userId] });
    };
  }, [token, userId, cache, setCount]);

  const feed = useInfiniteQuery({
    queryKey: [...key, filter], enabled: Boolean(open && token && base),
    initialPageParam: "", getNextPageParam: page => page.next || undefined,
    queryFn: ({ pageParam }) => request("?category=" + filter + "&cursor=" + pageParam),
    retry: false, gcTime: 0,
  });
  const prefs = useQuery({ queryKey: [...key, "preferences"], queryFn: () => request("/preferences"),
    enabled: Boolean(open && settings && token && base), retry: false, gcTime: 0 });
  const save = useMutation({
    mutationFn: patch => request("/preferences", "PATCH", patch),
    onSuccess: data => cache.setQueryData([...key, "preferences"], data),
  });
  const mark = useMutation({
    mutationFn: path => request(path, "POST"),
    onSuccess: () => cache.invalidateQueries({queryKey: key}),
  });
  const deviceKey = "circleup.push." + userId;
  const [device, setDevice] = useState(() => localStorage.getItem(deviceKey));
  const subscription = useMutation({
    mutationFn: async () => {
      if (!window.isSecureContext || !("PushManager" in window) || !navigator.serviceWorker)
        throw new Error("Web Push is unavailable on this browser");
      if (!device && await Notification.requestPermission() !== "granted")
        throw new Error("Notification permission denied");
      const worker = await navigator.serviceWorker.register("/notification-worker.js", {scope:"/notification-device/"});
      if (device) {
        await request("/subscriptions/" + device, "DELETE");
        localStorage.removeItem(deviceKey);
        setDevice(null);
        await (await worker.pushManager.getSubscription())?.unsubscribe();
        return;
      }
      if (!worker.active) await new Promise((resolve,reject) => {
        const installing = worker.installing || worker.waiting;
        if (!installing) return reject(new Error("Worker unavailable"));
        installing.addEventListener("statechange", () => {
          if (installing.state === "activated") resolve();
          if (installing.state === "redundant") reject(new Error("Worker unavailable"));
        });
      });
      const sub = await worker.pushManager.subscribe({userVisibleOnly:true,
        applicationServerKey:import.meta.env.VITE_NOTIFICATION_VAPID_PUBLIC_KEY});
      const registered = await request("/subscriptions", "POST", sub.toJSON());
      localStorage.setItem(deviceKey, registered.id);
      setDevice(registered.id);
    },
  });
  if (!open || !token) return null;
  const items = feed.data?.pages.flatMap(p => p.items) || [];
  const p = prefs.data;
  const error = feed.error || prefs.error || save.error || mark.error;
  return <section className="mx-auto h-full w-full max-w-3xl overflow-y-auto p-4 md:p-8" aria-label="Notification center">
    <header className="flex items-center gap-3">
      <BellRing className="text-[var(--cu-accent)]" />
      <h1 className="flex-1 text-xl font-semibold">{settings ? "Preferences" : "Notifications"}</h1>
      <button className={button} onClick={() => setSettings(!settings)} aria-label={settings ? "Back to inbox" : "Preferences"}>
        {settings ? "Inbox" : <Settings2 size={18}/>}
      </button>
    </header>
    {!connected && <p role="status" className="my-3 text-sm">Disconnected · Reconnecting…</p>}
    {error && <p role="alert">{error.message} <button className={button} onClick={() => settings ? prefs.refetch() : feed.refetch()}>Retry</button></p>}
    {denied && <p role="alert">This destination is unavailable or you no longer have access.</p>}
    {(settings ? prefs : feed).isLoading && <p>Loading…</p>}
    {connected && settings && p && !prefs.isError && <fieldset disabled={save.isPending} className="mt-6 grid gap-4">
      {import.meta.env.VITE_NOTIFICATION_VAPID_PUBLIC_KEY && <button className={button} disabled={subscription.isPending}
        onClick={() => subscription.mutate()}>{device ? "Remove browser" : "Register browser"}</button>}
      {subscription.isError && <p role="alert">Browser registration failed. Check notification permission.</p>}
      {["in_app_enabled","email_enabled","push_enabled","quiet_hours_enabled"].map(k =>
        <label key={k} className="flex justify-between capitalize">{k.replaceAll("_"," ")}
          <input type="checkbox" checked={p[k]} onChange={e => save.mutate({[k]:e.target.checked})}/>
        </label>)}
      {p.quiet_hours_enabled && <div className="flex flex-wrap gap-4">
        {["start","end"].map(k => <label key={k}>{k} <input type="time" value={p["quiet_hours_"+k]}
          onChange={e => e.target.value && save.mutate({["quiet_hours_"+k]:e.target.value})}/></label>)}
        <label>Timezone <select className="max-w-48" value={p.timezone} onChange={e => save.mutate({timezone:e.target.value})}>
          {[...new Set([p.timezone,"UTC",...Intl.supportedValuesOf("timeZone")])].map(z => <option key={z}>{z}</option>)}
        </select></label>
      </div>}
      <h2 className="font-semibold">Categories</h2>
      {Object.entries(p.category_prefs).map(([name,state]) => <div key={name} className="flex flex-wrap items-center justify-between gap-2">
        <span className="capitalize">{name.replace("_"," ")}</span>
        <div className="flex gap-3 text-xs">{["inApp","push","email"].map(c => <label key={c}>
          <input aria-label={name+" "+c} type="checkbox" checked={state[c]} onChange={e => save.mutate({
            category_prefs:{...p.category_prefs,[name]:{...state,[c]:e.target.checked}},
          })}/> {c}
        </label>)}</div>
      </div>)}
      <h2 className="font-semibold">Mute groups</h2>
      {groups.map(g => <label key={g.id} className="flex justify-between">{g.name}
        <input type="checkbox" checked={Boolean(p.muted_groups[g.id])}
          onChange={e => save.mutate({muted_groups:{...p.muted_groups,[g.id]:e.target.checked}})}/>
      </label>)}
      <p className="text-xs">Push and email use local simulations. Quiet hours pause these channels.</p>
    </fieldset>}
    {connected && !settings && !feed.isError && <>
      <div className="my-6 flex flex-wrap justify-between gap-2">
        <select aria-label="Category" className={button} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">All categories</option>
          {categories.map(c => <option key={c} value={c}>{c.replace("_"," ")}</option>)}
        </select>
        <button className={button} disabled={mark.isPending} onClick={() => mark.mutate("/read-all")}>
          <CheckCheck size={16} className="mr-2 inline"/>Mark all read
        </button>
      </div>
      {feed.isSuccess && !items.length && <p className="py-14 text-center">You’re all caught up.</p>}
      {items.map(n => <article key={n.id} className={"mb-2 flex items-center gap-3 rounded-2xl p-4 "+(n.is_read ? "opacity-70" : "bg-[var(--cu-accent-soft)]")}>
        <button className="min-w-0 flex-1 text-left" onClick={() => {
          mark.mutate("/"+n.id+"/read");
          setDenied(!navigate(n));
        }}>
          <strong>{!n.is_read && "● "}{n.title}</strong>
          <p className="text-sm">{n.body_preview}</p>
          <time className="text-xs">{new Date(n.created_at).toLocaleString()}</time>
        </button>
        {!n.is_read && <button aria-label="Mark read" onClick={() => mark.mutate("/"+n.id+"/read")}><CheckCheck size={18}/></button>}
        <button aria-label="Dismiss" onClick={() => mark.mutate("/"+n.id+"/archive")}><X size={18}/></button>
      </article>)}
      {feed.hasNextPage && <button className={button} onClick={() => feed.fetchNextPage()}>Load older</button>}
    </>}
  </section>;
}
