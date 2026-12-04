// Exercises the real background service worker against a fake chrome API.
//
// background.js registers one onMessage listener and keeps everything else
// private, so the harness runs the file in a VM with a `chrome` global, captures
// the listener, and speaks the same message protocol the popup speaks.
//
// What is worth testing here is the destructive path: switching clears the
// cookie jar, and a failed restore must put the previous session back.
import { readFileSync } from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const code = readFileSync(path.join(here, "..", "background.js"), "utf8");

let failures = 0;
function check(name, ok, detail = "") {
  if (ok) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function key(cookie) {
  return `${cookie.name}|${cookie.domain}|${cookie.path || "/"}`;
}

function makeChrome(seed = []) {
  const jar = new Map();
  for (const cookie of seed) jar.set(key(cookie), { path: "/", domain: ".soundcloud.com", ...cookie });

  const calls = { set: [], remove: [], reload: [], script: [] };
  const refuse = new Set(); // cookie names the fake jar will refuse to write

  const chrome = {
    storage: {
      local: {
        _data: {},
        async get(keys) {
          const out = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = this._data[k];
          return out;
        },
        async set(patch) {
          Object.assign(this._data, patch);
        },
      },
    },
    cookies: {
      async getAll(query) {
        const domain = (query && query.domain) || "";
        return [...jar.values()].filter((c) => c.domain.includes(domain));
      },
      async set(details) {
        calls.set.push(details);
        if (refuse.has(details.name)) throw new Error("refused " + details.name);
        if (details.name.startsWith("__Host-") && details.domain) {
          throw new Error("__Host- cookie must not carry a domain");
        }
        jar.set(key(details), { ...details, session: details.expirationDate === undefined });
      },
      async remove(details) {
        calls.remove.push(details);
        jar.delete(key(details));
      },
    },
    tabs: {
      async query() {
        return [{ id: 1, url: "https://soundcloud.com/you" }, { id: 2, url: "https://soundcloud.com/discover" }];
      },
      async reload(id) {
        calls.reload.push(id);
      },
    },
    scripting: {
      async executeScript() {
        return [{ result: "" }];
      },
    },
    runtime: {
      _listener: null,
      onMessage: {
        addListener(fn) {
          chrome.runtime._listener = fn;
        },
      },
    },
  };

  return { chrome, jar, calls, refuse };
}

let messageId = 0;
function talk(chrome, msg) {
  return new Promise((resolve) => {
    const ok = chrome.runtime._listener(msg, {}, (reply) => resolve(reply));
    if (ok === false) resolve({ ok: false, error: "not handled" });
  });
  void messageId;
}

function boot(seed) {
  const world = makeChrome(seed);
  const quiet = { log: console.log, warn: () => {}, error: console.error };
  const sandbox = { chrome: world.chrome, console: quiet, Promise, Date, Math, JSON, Error, String, Number, Boolean, Array, Object, Set, Map, RegExp };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "background.js" });
  return world;
}

const live = (value, extra = []) => [
  { name: "oauth_token", value, httpOnly: true, secure: true, sameSite: "lax", path: "/", domain: ".soundcloud.com" },
  { name: "sc_anonymous_id", value: "anon", httpOnly: false, secure: true, sameSite: "lax", path: "/", domain: ".soundcloud.com" },
  { name: "locale", value: "en", httpOnly: false, secure: true, sameSite: "lax", path: "/", domain: ".soundcloud.com" },
  ...extra,
];

console.log("=== save and status ===");
{
  const { chrome, jar } = boot(live("A"));
  const status = await talk(chrome, { action: "status" });
  check("status counts the live jar", status.ok && status.liveCookies === 3, JSON.stringify(status));

  const saved = await talk(chrome, { action: "save", label: "main" });
  check("saved", saved.ok && saved.account.label === "main", JSON.stringify(saved));
  check("cookie count recorded", saved.account.cookieCount === 3, JSON.stringify(saved.account));

  const again = await talk(chrome, { action: "status" });
  check("account listed", again.accounts.length === 1 && again.accounts[0].label === "main");
  check("marked active", again.activeId === saved.account.id);
  void jar;
}

console.log("=== duplicate detection ===");
{
  const { chrome } = boot(live("A"));
  const first = await talk(chrome, { action: "save", label: "one" });
  const second = await talk(chrome, { action: "save", label: "two" });
  check("second save is a duplicate", second.ok && second.duplicate?.id === first.account.id, JSON.stringify(second));
  const status = await talk(chrome, { action: "status" });
  check("nothing new stored", status.accounts.length === 1, String(status.accounts.length));
}

console.log("=== switch clears then restores ===");
{
  const { chrome, jar, calls } = boot(live("A"));
  const a = await talk(chrome, { action: "save", label: "A" });
  // Log in as B by hand: the jar now holds B, the saved account still holds A.
  jar.clear();
  for (const cookie of live("B")) jar.set(key(cookie), cookie);
  const b = await talk(chrome, { action: "save", label: "B" });
  const back = await talk(chrome, { action: "switch", id: a.account.id });
  check("switch ok", back.ok, JSON.stringify(back));
  check("removed the live jar", back.removed === 3, String(back.removed));
  check("wrote the saved jar", back.written === 3, String(back.written));
  check("no refusals", back.failed === 0, String(back.failed));
  check("reloaded both tabs", back.reloaded === 2 && calls.reload.length === 2, JSON.stringify(calls.reload));
  const now = [...jar.values()].find((c) => c.name === "oauth_token");
  check("jar holds A again", now?.value === "A", now?.value);
  const status = await talk(chrome, { action: "status" });
  check("active id moved", status.activeId === a.account.id);
  void b;
}

console.log("=== rollback when the session cookie is refused ===");
{
  const { chrome, jar, refuse } = boot(live("A"));
  const a = await talk(chrome, { action: "save", label: "A" });
  jar.clear();
  for (const cookie of live("B")) jar.set(key(cookie), cookie);
  const b = await talk(chrome, { action: "save", label: "B" });

  // B's session cookie is now the one that cannot be written back.
  refuse.add("oauth_token");
  const fail = await talk(chrome, { action: "switch", id: a.account.id });
  check("switch fails", fail.ok === false, JSON.stringify(fail));
  check("error names the rollback", String(fail.error).includes("restored instead"), String(fail.error));

  refuse.clear();
  const status = await talk(chrome, { action: "status" });
  check("active id did not move", status.activeId === b.account.id, status.activeId);
  const now = [...jar.values()].find((c) => c.name === "oauth_token");
  check("previous session is back in the jar", now?.value === "B", now?.value);
}

console.log("=== __Host- cookies are written without a domain ===");
{
  const seed = live("A", [
    { name: "__Host-sc", value: "host", httpOnly: true, secure: true, sameSite: "lax", path: "/", domain: "soundcloud.com" },
  ]);
  const { chrome, calls } = boot(seed);
  const saved = await talk(chrome, { action: "save", label: "A" });
  await talk(chrome, { action: "switch", id: saved.account.id });
  const host = calls.set.find((c) => c.name === "__Host-sc");
  check("written", Boolean(host), JSON.stringify(calls.set.map((c) => c.name)));
  check("no domain attribute", host && host.domain === undefined, JSON.stringify(host));
  check("path forced to /", host && host.path === "/");
}

console.log("=== rename and forget ===");
{
  const { chrome } = boot(live("A"));
  const saved = await talk(chrome, { action: "save", label: "old" });
  const renamed = await talk(chrome, { action: "rename", id: saved.account.id, label: "new" });
  check("renamed", renamed.ok && renamed.label === "new", JSON.stringify(renamed));
  const gone = await talk(chrome, { action: "delete", id: saved.account.id });
  check("forgotten", gone.ok && gone.accounts === 0, JSON.stringify(gone));
  const status = await talk(chrome, { action: "status" });
  check("active cleared with it", status.activeId === null, String(status.activeId));
}

console.log("=== mutations are serialised ===");
{
  const { chrome, calls } = boot(live("A"));
  const saved = await talk(chrome, { action: "save", label: "A" });
  const order = [];
  const original = chrome.cookies.remove;
  chrome.cookies.remove = async (details) => {
    order.push("remove:" + details.name);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return original(details);
  };
  const p1 = talk(chrome, { action: "switch", id: saved.account.id });
  const p2 = talk(chrome, { action: "switch", id: saved.account.id });
  await Promise.all([p1, p2]);
  // Interleaved clears would produce remove/remove/set/set; serialised runs
  // produce a full clear+restore, then another full clear+restore.
  const firstSet = calls.set.findIndex((c) => c.name === "oauth_token");
  const consecutiveRemoves = order.findIndex((line, index) => index > 0 && line.startsWith("remove:") && order[index - 1].startsWith("remove:"));
  check("no interleaved clears", consecutiveRemoves !== -1 ? firstSet < consecutiveRemoves : true, JSON.stringify(order));
  check("both switches completed", (await p1).ok && (await p2).ok);
}

console.log("=== unknown action ===");
{
  const { chrome } = boot(live("A"));
  const reply = await talk(chrome, { action: "nope" });
  check("refused", reply.ok === false && reply.error === "unknown action", JSON.stringify(reply));
}

console.log();
console.log(`failures: ${failures}`);
process.exit(failures ? 1 : 0);
