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

Saving the same account twice makes two entries. Use **Forget** to drop one.

## What is stored

Each snapshot is the full cookie set for `soundcloud.com` and every subdomain:
name, value, domain, path, `secure`, `httpOnly`, `sameSite` and expiry. All of
those are restored, because a session that loses the `httpOnly` flag or the
domain is a session that silently does not work.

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
