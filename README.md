# SoundCloud Account Switcher

Save every SoundCloud account you log into and jump between them with one click,
one keyboard shortcut, or not at all. No re-login, no password re-entry, no
second browser profile.

## Why this is an extension and not a userscript

SoundCloud stores the session in cookies marked `HttpOnly`. A page script cannot
read them and cannot write them — the browser hides them from JavaScript on
purpose. `chrome.cookies` can, which is the whole reason this exists as an
extension.

## Install

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Pin the extension so the icon stays on the toolbar.

Edge and Brave use the same steps on their own `extensions` pages.

## Use

| Step | What happens |
| --- | --- |
| Log in to SoundCloud as account A | normal login — auto-save takes it without being asked |
| Click the icon, type a label, hit **Save** | every `soundcloud.com` cookie is stored under that label |
| Log out, log in as account B | captured the same way |
| Click **Switch** on account A | current cookies are cleared, A's are written back, SoundCloud tabs reload |
| Press `Alt+Shift+1` | jumps straight to the first saved account, popup closed |

Saving the same account twice is refused: the popup says which saved entry
already owns that session.

### Slots

`Alt+Shift+1`, `Alt+Shift+2` and `Alt+Shift+3` switch to the first three saved
accounts in the order they appear in the list, without opening the popup. Chrome
limits an extension to four suggested shortcuts, so three is the ceiling without
going through `chrome://extensions/shortcuts`. Rebind them there if they clash
with something else.

### Auto-save

A new login overwrites the session cookie that was already in the jar. That makes
the previous session the one thing in the browser you cannot get back by
accident. Auto-save watches `chrome.cookies.onChanged` for a new `oauth_token`
or `_session_id`, waits 2.5 s for the login to finish writing, and if the
resulting session is not one already saved, stores it under the tab's own
username.

It ignores:

- removals — a logout is not an account,
- jars with fewer than three cookies — that is a login still in progress,
- sessions already in the list.

The **Auto-save on/off** button in the popup is the switch, persisted in
`chrome.storage.local`.

### Export and import

**Export** writes `soundcloud-accounts-<date>.json` — the whole ledger, every
cookie of every account. **Import** reads one back and merges it: accounts whose
session cookie is already present are skipped, everything else is added.

This is the only way to survive clearing browser data, or to move the set to
another machine. The file is exactly as sensitive as the accounts themselves,
because it is the accounts themselves — keep it like a password.

## The switch is transactional

Switching is the only destructive operation — it clears the live cookie jar
before writing the saved one — so it is built to undo itself:

1. The current live cookies are snapshotted first.
2. The jar is cleared, then the saved snapshot is written.
3. If the session cookie (`oauth_token`, or `_session_id`) did not land, the
   first snapshot is written back and the popup reports the failure. The active
   account does not move.

Switches, saves, imports, renames and forgets are serialised through one promise
chain. Two clicks cannot interleave a clear and a write and leave the browser
holding half of each account.

## What is stored

Each snapshot is the full cookie set for `soundcloud.com` and every subdomain:
name, value, domain, path, `secure`, `httpOnly`, `sameSite`, expiry and the
partition key when the cookie has one. All of those are restored, because a
session that loses the `httpOnly` flag or the domain is a session that silently
does not work. `__Host-` prefixed cookies are written back with no domain and
`path=/`, which is the only shape Chrome accepts for them.

Snapshots live in `chrome.storage.local`, which stays on this machine. Nothing
leaves the browser, nothing is synced.

## What this does not do

- **It does not steal or share anything.** The cookies never leave
  `chrome.storage.local` on the machine you saved them on, unless you press
  Export.
- **Expired snapshots stay expired.** If a saved session's cookies had already
  expired, restoring them gives you a logged-out SoundCloud. Save the account
  again after logging back in.
- **A password change or a logout elsewhere kills the snapshot.** SoundCloud
  invalidates the session server-side; the cookies still restore, the site just
  sends you to the login page.
- **It clears `soundcloud.com` cookies when switching**, including any the
  currently-saved account did not have. That is deliberate — leftovers from the
  previous account cause session mix-ups — but it means an unsaved login is
  lost. Auto-save is on for exactly that reason.

## Permissions

| Permission | Why |
| --- | --- |
| `cookies` | read and write the `soundcloud.com` session |
| `storage` | keep the snapshots |
| `tabs` | reload the SoundCloud tabs after a switch |
| `scripting` | read the username off the open tab, to label a saved account |

No `host_permissions` beyond `soundcloud.com`, and no network requests at all.

## Tests

```
node tests/harness.mjs
```

48 checks against the real `background.js` running in a VM with a fake
`chrome.cookies`, `chrome.storage`, `chrome.tabs`, `chrome.scripting` and
`chrome.commands`: save, status, duplicate detection, a full switch, reload
count, `__Host-` handling, rename, forget, message routing, mutation
serialisation, the rollback path where the session cookie is refused and the
previous account has to be put back, export shape, import merge and re-import
no-op, the three import-refusal paths for junk files, auto-capture including the
off switch and the removal-ignored case, and the `Alt+Shift+1` shortcut actually
putting the first account back in the jar.

The harness runs the shipping file. Nothing is reimplemented for the test.
