# Security notes

Checked: 2026-08-11

This is a practical release checklist, not a promise that software can make a
compromised phone safe. The aim is simple: keep the app from accepting unsafe
files, leaking private account details, or becoming an easy target when it goes
online.

## What looks good

- No passwords, API keys, account data, downloads, or server runtime files are
  included in the public repository.
- There is no file-upload or file-execution feature. The server only accepts
  public HTTPS YouTube and Spotify references and drops local paths, raw audio
  URLs, and stream headers before saving anything.
- Passwords are salted and hashed with scrypt. Session tokens are short-lived
  and only their SHA-256 digests are kept on the server.
- Stream tickets are temporary. Audio files and temporary stream URLs are not
  written into the account database.
- Guest data stays in the app's private device storage. Account downloads still
  stay on the device; only music-reference data is synced.

## Fixed in this release

### HTTPS only for installed apps

The iOS and Android projects used to allow normal HTTP traffic so local testing
was easier. That is not safe for a release build: a person on the same network
could read passwords, session tokens, music details, or audio traffic.

The cleartext overrides were removed from `app.json`. Installed builds now need
an HTTPS server. Local HTTP is still fine for an emulator, simulator, or a
separate development build.

### Only trusted music links can open

Cached phone data is not trustworthy on a rooted or infected device. Before
Nocturne opens an external page or a WebView, `App.tsx` now checks that the URL
uses HTTPS, has no embedded login details, and belongs to YouTube or Spotify.
Anything else is ignored.

## Do these before public hosting

### 1. Update the Expo and React Native dependency tree - high priority

`npm audit --omit=dev --json` currently reports 18 advisories: 11 high and 7
moderate. They come from the Expo and React Native dependency tree in
`package.json`.

Do not run `npm audit fix --force`. Its suggested change does not keep the Expo
SDK versions compatible. Instead, move to a supported patched Expo release,
then run the audit, Expo Doctor, native exports, typecheck, and tests again.

### 2. Restrict browser access to the server - medium priority

`server/server.mjs` currently sends `Access-Control-Allow-Origin: *`. That is
convenient while developing, but a public server should only allow the official
web app's domain. Native phone requests do not need a browser origin header.

Before deployment, change the server to use a small origin allowlist and send no
CORS header to unknown websites.

### 3. Put a limit on anonymous music requests - medium priority

Guest search, online resolution, and guest recommendations are deliberately
available without an account. They can start source lookups, so an open server
needs a per-IP request limit on `/api/search`, `/api/online`, and
`/api/guest/recommendations`.

The server already cancels disconnected streams and stops stalled source work.
Rate limiting is the next protection before placing it on the public internet.

## About viruses and infected phones

Nocturne cannot scan, remove, or fully defend against malware that already owns
a phone. Android and iOS sandbox apps from each other, and this app does not
accept arbitrary device files, which is the useful boundary here.

Use a current phone OS, install the signed app only from a source you trust, and
keep the server on HTTPS. A rooted or seriously compromised device should not be
used for an account you care about.

## Before publishing

- [x] No secrets or real user data in Git.
- [x] Server data, downloads, environment files, and build caches ignored.
- [x] HTTP disabled for release builds.
- [x] External music links checked against a small allowlist.
- [ ] Upgrade the vulnerable dependency tree.
- [ ] Add a production CORS allowlist.
- [ ] Add public request rate limiting.
