/* SoundCloud Account Switcher - popup. */

const listEl = document.getElementById("list");
const statusEl = document.getElementById("status");
const subEl = document.getElementById("sub");
const labelEl = document.getElementById("label");
const saveBtn = document.getElementById("save");

let busy = false;

function send(action, extra) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(Object.assign({ action }, extra || {}), (reply) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(reply || { ok: false, error: "no reply" });
    });
  });
}

function say(text, isError) {
  statusEl.textContent = text;
  statusEl.classList.toggle("err", Boolean(isError));
}

function when(stamp) {
  const days = Math.floor((Date.now() - stamp) / 86400000);
  if (days <= 0) return "saved today";
  if (days === 1) return "saved yesterday";
  if (days < 30) return "saved " + days + " days ago";
  return "saved " + new Date(stamp).toLocaleDateString();
}

function setBusy(value) {
  busy = value;
  saveBtn.disabled = value;
  for (const btn of listEl.querySelectorAll("button")) btn.disabled = value;
}

function render(state) {
  listEl.textContent = "";

  if (!state.accounts.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Nothing saved yet. Log in on soundcloud.com, then hit Save.";
    listEl.appendChild(empty);
    return;
  }

  for (const account of state.accounts) {
    const li = document.createElement("li");
    if (account.id === state.activeId) li.className = "active";

    const meta = document.createElement("div");
    meta.className = "meta";

    const label = document.createElement("div");
    label.className = "label";
    label.textContent = account.label;

    const detail = document.createElement("div");
    detail.className = "detail";
    detail.textContent = account.cookieCount + " cookies · " + when(account.savedAt);

    meta.appendChild(label);
    meta.appendChild(detail);

    const use = document.createElement("button");
    use.className = "tiny";
    use.textContent = account.id === state.activeId ? "Current" : "Switch";
    use.disabled = account.id === state.activeId;
    use.addEventListener("click", () => switchTo(account.id, account.label));

    const del = document.createElement("button");
    del.className = "tiny danger";
    del.textContent = "Forget";
    del.addEventListener("click", () => forget(account.id, account.label));

    li.appendChild(meta);
    li.appendChild(use);
    li.appendChild(del);
    listEl.appendChild(li);
  }
}

async function refresh() {
  const state = await send("status");
  if (!state.ok) {
    say(state.error || "could not read the saved accounts", true);
    return;
  }
  subEl.textContent =
    state.liveCookies > 0
      ? state.liveCookies + " live cookies on soundcloud.com"
      : "not logged in to soundcloud.com right now";
  render(state);
}

async function save() {
  if (busy) return;
  setBusy(true);
  say("Saving…");
  const reply = await send("save", { label: labelEl.value });
  setBusy(false);
  if (!reply.ok) {
    say(reply.error || "save failed", true);
    return;
  }
  if (reply.duplicate) {
    say("Already saved as “" + reply.duplicate.label + "” — nothing new to save.");
    return;
  }
  labelEl.value = "";
  say("Saved “" + reply.account.label + "” (" + reply.account.cookieCount + " cookies).");
  await refresh();
}

async function switchTo(id, label) {
  if (busy) return;
  setBusy(true);
  say("Switching to " + label + "…");
  const reply = await send("switch", { id });
  setBusy(false);
  if (!reply.ok) {
    say(reply.error || "switch failed", true);
    return;
  }
  say(
    "Now on " + reply.label + " — wrote " + reply.written + " cookies, reloaded " + reply.reloaded + " tab(s)." +
      (reply.failed ? " " + reply.failed + " cookie(s) refused." : "")
  );
  await refresh();
}

async function forget(id, label) {
  if (busy) return;
  setBusy(true);
  const reply = await send("delete", { id });
  setBusy(false);
  if (!reply.ok) {
    say(reply.error || "could not remove that account", true);
    return;
  }
  say("Forgot “" + label + "”. Its cookies are untouched in the browser.");
  await refresh();
}

saveBtn.addEventListener("click", save);
labelEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") save();
});

/* ----- export / import / auto-save ----- */

const exportBtn = document.getElementById("export");
const importBtn = document.getElementById("import");
const autoBtn = document.getElementById("auto");
const fileEl = document.getElementById("file");

function stamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) +
    "-" + pad(now.getHours()) + pad(now.getMinutes())
  );
}

async function doExport() {
  if (busy) return;
  setBusy(true);
  const reply = await send("export");
  setBusy(false);
  if (!reply.ok) {
    say(reply.error || "export failed", true);
    return;
  }
  if (!reply.backup.accounts.length) {
    say("Nothing saved yet, so there is nothing to export.", true);
    return;
  }
  const text = JSON.stringify(reply.backup, null, 2);
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "soundcloud-accounts-" + stamp() + ".json";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  say(
    "Exported " + reply.backup.accounts.length +
    " account(s). That file holds every one of their cookies — keep it like a password."
  );
}

async function doImport(file) {
  if (busy || !file) return;
  setBusy(true);
  say("Reading " + file.name + "…");
  let text;
  try {
    text = await file.text();
  } catch (err) {
    setBusy(false);
    say("could not read that file", true);
    return;
  }
  const reply = await send("import", { backup: text });
  setBusy(false);
  if (!reply.ok) {
    say(reply.error || "import failed", true);
    return;
  }
  say(
    "Imported " + reply.added + " account(s)" +
    (reply.skipped ? ", skipped " + reply.skipped + " already saved" : "") +
    ". " + reply.accounts + " total."
  );
  await refresh();
}

async function syncAuto() {
  const blob = await chrome.storage.local.get("autoCapture");
  const on = blob.autoCapture !== false;
  autoBtn.classList.toggle("on", on);
  autoBtn.textContent = on ? "Auto-save on" : "Auto-save off";
  autoBtn.title = on
    ? "Every new SoundCloud session is saved as soon as it appears"
    : "New sessions are not saved automatically";
}

exportBtn.addEventListener("click", doExport);
importBtn.addEventListener("click", () => fileEl.click());
fileEl.addEventListener("change", async () => {
  const file = fileEl.files && fileEl.files[0];
  fileEl.value = "";
  await doImport(file);
});
autoBtn.addEventListener("click", async () => {
  if (busy) return;
  const reply = await send("autoCapture");
  if (!reply.ok) {
    say(reply.error || "could not change that setting", true);
    return;
  }
  await syncAuto();
  say(reply.autoCapture ? "Auto-save is on." : "Auto-save is off.");
});

syncAuto();
refresh();
