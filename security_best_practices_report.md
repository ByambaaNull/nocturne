# Security notes

Checked: 2026-08-12

This is a practical release checklist. It does not claim that an app can make a
phone already controlled by malware safe. The goal is to keep Nocturne from
accepting unsafe data, leaking account information, or turning your server
into an audio relay.

## What changed

The server no longer searches music sites, resolves provider streams, proxies
audio, serves media files, or offers audio downloads. It stores account and
music-reference data only. The phone contacts supported providers directly for
online discovery and playback.

The data API rejects saved stream URLs, download URLs, audio payloads, and
private device paths. It accepts only validated public YouTube or Spotify track
references, plus small metadata needed for the library and recommendations.

## Current protections

- Passwords use salted scrypt hashes. Session tokens are stored only as SHA-256
  digests and expire.
- Guest data stays in the app sandbox. Account data is synced only after the
  user creates or signs in to an account on their own server.
- External pages and embeds are restricted to HTTPS YouTube and Spotify hosts.
- Release builds do not allow cleartext HTTP traffic.
- Browser CORS is an explicit allowlist through `MUSIC_ALLOWED_ORIGINS`.
- There is no arbitrary file upload, code execution, audio upload, or audio
  forwarding endpoint.

## Hosted setup

Nocturne's hosted account API runs in your Vercel project. Its only database
credential is a Supabase secret key stored as a Vercel environment variable.
That key is not in the mobile app, the repository, or the Supabase browser
client. The public Supabase roles have no privileges on Nocturne's tables; row
level security is enabled as an additional barrier. Every API request is still
checked against the signed-in account before any user data is read or changed.

Account creation, sign-in, and anonymous recommendation requests are rate
limited. Passwords are salted and hashed with scrypt, while sessions are stored
only as hashes and expire after 30 days. A stolen database row therefore does
not reveal a usable password or a live session token.

## Before public hosting

1. Use HTTPS. If you later add a web client, set `NOCTURNE_ALLOWED_ORIGINS` to
   that exact site URL. Keep the Supabase secret key in Vercel only.
2. Put each platform-specific `EXPO_PUBLIC_YOUTUBE_*_API_KEY` under its own
   Android, iOS, or web restriction in Google Cloud. These keys are visible in
   their builds by design, so do not leave any of them unrestricted.
3. Run [supabase/schema.sql](supabase/schema.sql) only in the Supabase project
   you control. Keep the Data API public roles denied, as the schema does.
4. Update the Expo and React Native dependency tree before public release.
   `npm audit --omit=dev --json` previously reported high and moderate issues.
   Do not use `npm audit fix --force`; update within a compatible Expo SDK,
   then run Expo Doctor, typecheck, and tests again.

## About infected phones

Nocturne cannot remove malware from a rooted or compromised device. Do not use
such a device for an account you care about. Keep the operating system current,
install only builds you trust, and use an HTTPS data API. The app's sandbox and
the rejection of file paths and arbitrary uploads limit what an infected app can
make Nocturne send, but they cannot protect secrets already visible to malware.
