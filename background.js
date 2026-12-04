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
  if (cookie.sameSite === "no_restriction") {
    details.sameSite = "unspecified";
  } else if (cookie.sameSite && cookie.sameSite !== "unspecified") {
    details.sameSite = cookie.sameSite;
  }
  if (typeof cookie.expirationDate === "number") {
    details.expirationDate = cookie.expirationDate;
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
  for (const cookie of saved) {
    try {
      await chrome.cookies.set(toSetDetails(cookie));
      written += 1;
    } catch (err) {
      console.warn("could not restore cookie", cookie.name, err);
    }
  }
  return written;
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

  const removed = await clearCookies();
  const written = await restoreCookies(account.cookies);
  await saveState(state.accounts, id);

  if (!written) throw new Error("no cookies could be written back");

  const reloaded = await reloadSoundCloudTabs();
  return { ok: true, removed, written, reloaded, label: account.label };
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

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  const handler = msg && ROUTES[msg.action];
  if (!handler) {
    respond({ ok: false, error: "unknown action" });
    return false;
  }
  Promise.resolve()
    .then(() => handler(msg))
    .then((result) => respond(result))
    .catch((err) => respond({ ok: false, error: (err && err.message) || String(err) }));
  return true;
});
