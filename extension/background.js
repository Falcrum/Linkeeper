// Linkeeper Connector – applies changes prepared in the Linkeeper app through the browser's own
// bookmarks API, so the browser (and its account sync) sees them as ordinary edits.
const HOST = "com.falcrum.linkeeper";
const api = globalThis.chrome;
let running = null;

api.runtime.onInstalled.addListener(() => setup());
api.runtime.onStartup.addListener(() => setup());
api.alarms.onAlarm.addListener((a) => { if (a.name === "poll") syncNow("poll"); });
api.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === "syncNow") {
    syncNow("manual").then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String(e) }));
    return true;
  }
});

function setup() {
  api.alarms.create("poll", { periodInMinutes: 0.5 });
  syncNow("startup");
}

async function setStatus(patch) {
  const { status = {} } = await api.storage.local.get("status");
  await api.storage.local.set({ status: { ...status, ...patch } });
}

async function allUrls() {
  const out = [];
  const walk = (n) => { if (n.url) out.push(n.url); (n.children || []).forEach(walk); };
  (await api.bookmarks.getTree()).forEach(walk);
  return [...new Set(out)];
}

function syncNow(reason) {
  if (!running) running = doSync(reason).finally(() => { running = null; });
  return running;
}

async function doSync(reason) {
  let port;
  try {
    port = api.runtime.connectNative(HOST);
  } catch (e) {
    await setStatus({ connected: false, error: "Linkeeper app is not installed.", checkedAt: Date.now() });
    return;
  }
  const inbox = [];
  let waiter = null;
  let closed = null;
  port.onMessage.addListener((m) => { if (waiter) { const w = waiter; waiter = null; w(m); } else inbox.push(m); });
  port.onDisconnect.addListener(() => {
    closed = api.runtime.lastError?.message || "disconnected";
    if (waiter) { const w = waiter; waiter = null; w(null); }
  });
  const next = () => (inbox.length ? Promise.resolve(inbox.shift()) : closed ? Promise.resolve(null) : new Promise((r) => (waiter = r)));

  port.postMessage({ type: "hello", reason, version: api.runtime.getManifest().version, ua: navigator.userAgent, urls: await allUrls() });
  const welcome = await next();
  if (!welcome) {
    const missing = /not found|not exist|forbidden/i.test(closed || "");
    await setStatus({ connected: false, error: missing ? "Linkeeper app is not installed or has not been started yet." : closed, checkedAt: Date.now() });
    return;
  }
  await setStatus({ connected: true, error: null, profile: welcome.profile || null, checkedAt: Date.now() });

  for (let i = 0; i < (welcome.jobs || 0); i++) {
    const job = await next();
    if (!job || job.type !== "job") break;
    await setStatus({ busy: true });
    const result = await applyJob(job);
    port.postMessage({ type: "done", jobId: job.jobId, ...result });
    await next(); // ack
    await setStatus({ busy: false, lastSync: Date.now(), lastResult: result });
  }
  // Linkeeper may already have closed the connection after the last acknowledgement.
  if (!closed) {
    try { port.postMessage({ type: "bye" }); port.disconnect(); } catch { /* already closed */ }
  }
}

async function applyJob(job) {
  const tmp = new Map();
  const resolve = (id) => (id.startsWith("tmp:") ? tmp.get(id) : id);
  let applied = 0;
  const errors = [];
  const skipped = [];
  for (const a of job.actions) {
    try {
      switch (a.t) {
        case "title":
          await api.bookmarks.update(a.id, { title: a.title });
          break;
        case "url":
          await api.bookmarks.update(a.id, { url: a.url });
          break;
        case "folder": {
          const parentId = resolve(a.parent);
          const kids = await api.bookmarks.getChildren(parentId);
          const same = kids.find((k) => !k.url && k.title.toLowerCase() === a.title.toLowerCase());
          tmp.set(a.tmp, same ? same.id : (await api.bookmarks.create({ parentId, title: a.title })).id);
          break;
        }
        case "add": {
          const parentId = resolve(a.parent);
          const kids = await api.bookmarks.getChildren(parentId);
          if (!kids.some((k) => k.url === a.url)) await api.bookmarks.create({ parentId, title: a.title, url: a.url });
          break;
        }
        case "move": {
          const parentId = resolve(a.parent);
          const [n] = await api.bookmarks.get(a.id);
          if (n.parentId !== parentId) await api.bookmarks.move(a.id, { parentId });
          break;
        }
        case "remove": {
          const [n] = await api.bookmarks.get(a.id);
          if (n.url) await api.bookmarks.remove(a.id);
          else await api.bookmarks.removeTree(a.id);
          break;
        }
      }
      applied++;
    } catch (e) {
      const msg = String(e?.message ?? e);
      // Already gone – the change is in effect, nothing to do.
      if (a.t === "remove" && /can't find|not found/i.test(msg)) applied++;
      // The browser does not let extensions touch this bookmark (e.g. Opera Speed Dial) – skip it.
      else if (/can't find parent|can't modify|not modifiable|unmodifiable/i.test(msg)) skipped.push(`${a.t} ${a.id ?? a.title}`);
      else errors.push(`${a.t} ${a.id ?? a.title}: ${msg}`);
    }
  }
  return { ok: errors.length === 0, applied, skipped: skipped.length, errors: errors.slice(0, 20) };
}
