/*
 * SoundCloud Account Switcher - service worker.
 *
 * SoundCloud keeps the session in HttpOnly cookies, so a page script cannot
 * read or move them. The cookies API can, which is the entire reason this is
 * an extension and not a userscript.
 *
 * An account snapshot is every cookie the browser holds for soundcloud.com at
 * the moment it was saved: domain, path, secure, httpOnly, sameSite and expiry
 * included, because a restored session that loses one of those is a session
 * that silently does not work.
 */

const COOKIE_QUERY = { domain: "soundcloud.com" };
const STORE_KEY = "accounts";
const ACTIVE_KEY = "activeId";

/* ----- storage ----- */

async function loadState() {
  const blob = await chrome.storage.local.get([STORE_KEY, ACTIVE_KEY]);
  const accounts = Array.isArray(blob[STORE_KEY]) ? blob[STORE_KEY] : [];
  return { accounts, activeId: blob[ACTIVE_KEY] || null };
}

async function saveState(accounts, activeId) {
  await chrome.storage.local.set({
    [STORE_KEY]: accounts,
    [ACTIVE_KEY]: activeId || null,
  });
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ----- guards ----- */

// One writer at a time. Switching, saving and forgetting all read the stored
// state, touch the cookie jar, then write the state back; two of those running
// together would leave the jar and the ledger disagreeing about which account
// is live.
let queue = Promise.resolve();

function locked(work) {
  const run = queue.then(work, work);
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// The cookie every SoundCloud session actually hangs on. If this one is not
// written back, the restore did not produce a usable session no matter how many
// other cookies landed.
const SESSION_COOKIE = /^(oauth_token|_session_id)$/;

function sessionValue(cookies) {
  for (const cookie of cookies) {
    if (SESSION_COOKIE.test(cookie.name)) return cookie.name + "=" + cookie.value;
  }
  return "";
}

/* ----- cookies ----- */

function cookieUrl(cookie) {
  const host = (cookie.domain || "soundcloud.com").replace(/^\./, "");
  return "https://" + host + (cookie.path || "/");
}

function toSetDetails(cookie) {
  const details = {
    url: cookieUrl(cookie),
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || "/",
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (cookie.domain) {
    details.domain = cookie.domain.startsWith(".") ? cookie.domain : "." + cookie.domain;
  }
  // A `__Host-` cookie is only accepted with path=/ and no domain attribute.
  // Setting domain on one makes Chrome reject the whole write.
  if (cookie.name.startsWith("__Host-")) {
    delete details.domain;
    details.path = "/";
    details.secure = true;
  }
  if (cookie.sameSite === "no_restriction") {
    details.sameSite = "unspecified";
  } else if (cookie.sameSite && cookie.sameSite !== "unspecified") {
    details.sameSite = cookie.sameSite;
  }
  if (typeof cookie.expirationDate === "number") {
    details.expirationDate = cookie.expirationDate;
  }
  // Partitioned cookies (CHIPS) only restore back into the same partition.
  if (cookie.partitionKey && typeof cookie.partitionKey === "object") {
    details.partitionKey = cookie.partitionKey;
  }
  return details;
}

async function snapshotCookies() {
  const cookies = await chrome.cookies.getAll(COOKIE_QUERY);
  if (!cookies.length) {
    throw new Error("no SoundCloud cookies in this browser - are you logged in?");
  }
  return cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    session: c.session,
    expirationDate: c.expirationDate,
    partitionKey: c.partitionKey,
  }));
}

async function clearCookies() {
  const cookies = await chrome.cookies.getAll(COOKIE_QUERY);
  await Promise.all(
    cookies.map((cookie) =>
      chrome.cookies.remove({ url: cookieUrl(cookie), name: cookie.name }).catch(() => null)
    )
  );
  return cookies.length;
}

async function restoreCookies(saved) {
  let written = 0;
  const failed = [];
  for (const cookie of saved) {
    try {
      await chrome.cookies.set(toSetDetails(cookie));
      written += 1;
    } catch (err) {
      failed.push(cookie.name);
      console.warn("could not restore cookie", cookie.name, err);
    }
  }
  return { written, failed };
}

/* ----- tabs ----- */

async function reloadSoundCloudTabs() {
  const tabs = await chrome.tabs.query({ url: ["https://soundcloud.com/*", "https://*.soundcloud.com/*"] });
  await Promise.all(
    tabs.map((tab) => (tab.id ? chrome.tabs.reload(tab.id).catch(() => null) : null))
  );
  return tabs.length;
}

async function activeTabLabel() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/soundcloud\.com/.test(tab.url || "")) return "";
    const text = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const nodes = document.querySelectorAll(
          ".header__userNavUsernameButton, .userNav__username, .profileMenu a[href^='/']"
        );
        for (const node of nodes) {
          const value = (node.textContent || "").trim();
          if (value) return value;
        }
        return "";
      },
    });
    return (text && text[0] && text[0].result) || "";
  } catch (err) {
    return "";
  }
}

/* ----- actions ----- */

async function doSave(rawLabel) {
  const state = await loadState();
  const cookies = await snapshotCookies();

  // Saving the session that is already saved is a no-op that would otherwise
  // leave two entries that look identical and switch to the same account.
  const fingerprint = sessionValue(cookies);
  if (fingerprint) {
    const twin = state.accounts.find((a) => sessionValue(a.cookies) === fingerprint);
    if (twin) {
      return { ok: true, duplicate: { id: twin.id, label: twin.label }, accounts: state.accounts.length };
    }
  }

  let label = String(rawLabel || "").trim();
  if (!label) label = await activeTabLabel();
  if (!label) label = "Account " + (state.accounts.length + 1);

  const account = {
    id: newId(),
    label,
    savedAt: Date.now(),
    cookieCount: cookies.length,
    cookies,
  };

  const accounts = state.accounts.concat([account]);
  await saveState(accounts, account.id);
  return { ok: true, account: { id: account.id, label: account.label, cookieCount: account.cookieCount }, accounts: accounts.length };
}

async function doSwitch(id) {
  const state = await loadState();
  const account = state.accounts.find((a) => a.id === id);
  if (!account) throw new Error("that account is no longer saved");

  // Clearing the jar is destructive: whatever the browser is holding right now
  // is the only copy of that session. Keep it until the new one has landed, and
  // put it back if the restore wrote nothing usable.
  let safety = null;
  try {
    safety = await snapshotCookies();
  } catch (err) {
    safety = null;
  }

  const removed = await clearCookies();
  const result = await restoreCookies(account.cookies);

  const restoredSession = sessionValue(
    result.failed.length ? account.cookies.filter((c) => !result.failed.includes(c.name)) : account.cookies
  );
  if (!result.written || !restoredSession) {
    if (safety && safety.length) {
      const rolled = await restoreCookies(safety);
      throw new Error(
        "the saved session could not be written back (" +
          (result.failed.length ? "refused: " + result.failed.slice(0, 3).join(", ") : "no session cookie") +
          "); the previous account was restored instead" +
          (rolled.written ? "" : " - but that also failed, so log in again")
      );
    }
    throw new Error("no cookies could be written back");
  }

  await saveState(state.accounts, id);
  const reloaded = await reloadSoundCloudTabs();
  return { ok: true, removed, written: result.written, failed: result.failed.length, reloaded, label: account.label };
}

async function doDelete(id) {
  const state = await loadState();
  const accounts = state.accounts.filter((a) => a.id !== id);
  const activeId = state.activeId === id ? null : state.activeId;
  await saveState(accounts, activeId);
  return { ok: true, accounts: accounts.length };
}

async function doRename(id, label) {
  const state = await loadState();
  const account = state.accounts.find((a) => a.id === id);
  if (!account) throw new Error("no such account");
  account.label = String(label || "").trim() || account.label;
  await saveState(state.accounts, state.activeId);
  return { ok: true, label: account.label };
}

async function doStatus() {
  const state = await loadState();
  let live = 0;
  try {
    live = (await chrome.cookies.getAll(COOKIE_QUERY)).length;
  } catch (err) {
    live = 0;
  }
  return {
    ok: true,
    activeId: state.activeId,
    liveCookies: live,
    accounts: state.accounts.map((a) => ({
      id: a.id,
      label: a.label,
      savedAt: a.savedAt,
      cookieCount: a.cookieCount,
    })),
  };
}

/* ----- message router ----- */

const ROUTES = {
  status: () => doStatus(),
  save: (msg) => doSave(msg.label),
  switch: (msg) => doSwitch(msg.id),
  delete: (msg) => doDelete(msg.id),
  rename: (msg) => doRename(msg.id, msg.label),
};

// Every mutation is serialised; status only reads, so it stays outside the lock.
const MUTATIONS = new Set(["save", "switch", "delete", "rename"]);

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const handler = msg && ROUTES[msg.action];
  if (!handler) {
    respond({ ok: false, error: "unknown action" });
    return false;
  }
  const work = () => handler(msg);
  const run = MUTATIONS.has(msg.action) ? locked(work) : work();
  Promise.resolve()
    .then(() => run)
    .then((result) => respond(result))
    .catch((err) => respond({ ok: false, error: (err && err.message) || String(err) }));
  return true;
});
