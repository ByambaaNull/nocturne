# Security review — 2026-08-11

## Executive summary

Nocturne does not accept device-file uploads or execute user-provided files.
The server stores music references rather than audio, validates supported source
URLs, hashes passwords with salted scrypt, and uses short-lived stream tickets.
No committed credentials or populated account data were found.

Two code-level transport and URL-trust issues were corrected in this release
preparation. Hosting remains blocked until the dependency advisories are
resolved with a compatible Expo/React Native upgrade, and the deployed server
has a restrictive browser-origin policy and public-request rate limiting.

## Findings

### S-001 — High — cleartext traffic was enabled for native builds — corrected

**Evidence:** `app.json` previously set iOS `NSAllowsArbitraryLoads` and loaded
`plugins/withCleartextTraffic` for Android.

**Impact:** an HTTP server connection can expose passwords, session tokens,
music metadata, and audio in transit to a network attacker.

**Fix:** both overrides were removed. Release builds now require an HTTPS music
server. Local HTTP development must remain limited to an emulator or a separate
development build.

### S-002 — High — production dependency advisories remain open

**Evidence:** `npm audit --omit=dev --json` reports 18 advisories (11 high, 7
moderate) in the installed Expo/React Native dependency tree; `package.json`
uses Expo 57 and React Native 0.86.

**Impact:** a vulnerable bundled dependency can affect the app or its build
tooling.

**Mitigation required before hosting:** perform an Expo-supported upgrade to
patched, mutually compatible package versions, then repeat `npm audit`, Expo
Doctor, native exports, typecheck, and server tests. Do not run `npm audit fix
--force`: its current suggestion changes the Expo SDK incompatibly.

### S-003 — Medium — browser origin policy must be locked down before hosting

**Evidence:** `server/server.mjs` sends `Access-Control-Allow-Origin: *` in the
JSON and streaming response helpers (for example lines 1218, 1353, 1547, and
2240).

**Impact:** every website may make browser requests to a public server. Bearer
tokens prevent ordinary CSRF, but an allowlist reduces token-exposure and abuse
surface for the web build.

**Mitigation required before hosting:** configure an explicit production web
origin allowlist, preserve no-origin native requests, and return no CORS header
for other browser origins.

### S-004 — Medium — public source routes need request rate limiting

**Evidence:** unauthenticated guest discovery routes at
`server/server.mjs:2270-2280` can trigger music search, source resolution, and
recommendation work. Resolution already has cancellation and timeouts, but no
per-client request budget.

**Impact:** an internet-facing server could be used to consume worker slots,
bandwidth, or upstream music-source quota.

**Mitigation required before hosting:** add a bounded per-client rate limiter to
`/api/search`, `/api/online`, and `/api/guest/recommendations`; enforce provider
limits at the deployment edge as well.

### S-005 — Medium — mutable device data should not control external navigation — corrected

**Evidence:** `App.tsx:3875` and `App.tsx:4634` pass `sourceUrl` directly to
`Linking.openURL`. Cached device data is not a trust boundary on a compromised
or rooted device.

**Impact:** altered local data could attempt to open an unintended URL scheme or
host.

**Fix:** `trustedMusicUrl` now validates HTTPS, rejects embedded credentials,
and permits only the supported YouTube/Spotify hosts immediately before opening
an external browser or WebView.

### S-006 — Informational — malware limits

**Evidence:** the API has no file-upload or file-execution endpoint. Persisted
track metadata is restricted by `server/server.mjs:498-600` to public HTTPS
YouTube/Spotify references, and transient stream fields are discarded.

**Impact:** this avoids accepting arbitrary files from a device. It cannot make
a rooted or malware-compromised phone trustworthy; mobile OS sandboxing,
official-store signing, HTTPS, and server-side validation remain the relevant
defences.

## Publication checks

- No `.env` files, private keys, tokens, or populated server state are tracked.
- `server/data/` and build caches are ignored by Git.
- The public repository contains source, tests, documentation, and this report
  only; it does not contain audio, account records, password hashes, or
  downloads.
