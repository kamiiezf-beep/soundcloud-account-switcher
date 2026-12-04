# SoundCloud Account Switcher

Save the SoundCloud account you are logged into and jump between saved accounts
with one click. No re-login, no password re-entry, no second browser profile.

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
| Log in to SoundCloud as account A | normal login |
| Click the icon, type a label, hit **Save** | every `soundcloud.com` cookie is stored under that label |
| Log out, log in as account B, save it too | second snapshot |
| Click **Switch** on account A | current cookies are cleared, A's are written back, SoundCloud tabs reload |

Saving the same account twice is refused: the popup says which saved entry
already owns that session.

## The switch is transactional

Switching is the only destructive operation — it clears the live cookie jar
before writing the saved one — so it is built to undo itself:

1. The current live cookies are snapshotted first.
2. The jar is cleared, then the saved snapshot is written.
3. If the session cookie (`oauth_token`, or `_session_id`) did not land, the
   first snapshot is written back and the popup reports the failure. The active
   account does not move.

Switches, saves, renames and forgets are serialised. Two clicks cannot interleave
a clear and a write and leave the browser holding half of each account.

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
  `chrome.storage.local` on the machine you saved them on.
- **Expired snapshots stay expired.** If a saved session's cookies had already
  expired, restoring them gives you a logged-out SoundCloud. Save the account
  again after logging back in.
- **A password change or a logout elsewhere kills the snapshot.** SoundCloud
  invalidates the session server-side; the cookies still restore, the site just
  sends you to the login page.
- **It clears `soundcloud.com` cookies when switching**, including any the
  currently-saved account did not have. That is deliberate — leftovers from the
  previous account cause session mix-ups — but it means an unsaved login is
  lost. Save before switching.

## Tests

```
node tests/harness.mjs
```

30 checks against the real `background.js` running in a VM with a fake
`chrome.cookies`, `chrome.storage`, `chrome.tabs` and `chrome.scripting`: save,
status, duplicate detection, a full switch, reload count, `__Host-` handling,
rename, forget, message routing, mutation serialisation, and the rollback path
where the session cookie is refused and the previous account has to be put back.

