const api = globalThis.chrome;
const $ = (id) => document.getElementById(id);
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : new Date(t).toLocaleString();
};

async function render() {
  const { status = {} } = await api.storage.local.get("status");
  const el = $("state");
  if (status.busy) { el.className = "state busy"; el.textContent = "Saving changes…"; }
  else if (status.connected) { el.className = "state ok"; el.textContent = "Connected to Linkeeper"; }
  else if (status.error) { el.className = "state err"; el.textContent = "Not connected"; }
  else { el.className = "state"; el.textContent = "Checking…"; }
  const r = status.lastResult;
  $("detail").textContent = status.error && !status.connected
    ? status.error
    : status.lastSync
      ? `Last saved ${ago(status.lastSync)}${r ? ` · ${r.applied} change${r.applied === 1 ? "" : "s"}${r.errors?.length ? `, ${r.errors.length} failed` : ""}` : ""}`
      : status.profile ? `Profile: ${status.profile}` : "Changes from Linkeeper are applied automatically.";
}

$("sync").addEventListener("click", async () => {
  $("sync").disabled = true;
  await api.runtime.sendMessage({ type: "syncNow" });
  $("sync").disabled = false;
  render();
});
api.storage.onChanged.addListener(render);
render();
