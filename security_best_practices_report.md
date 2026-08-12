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

## Before public hosting

1. Use HTTPS, set `MUSIC_ALLOWED_ORIGINS` to your exact web URL, and keep the
   data volume or database private.
2. Put each platform-specific `EXPO_PUBLIC_YOUTUBE_*_API_KEY` under its own
   Android, iOS, or web restriction in Google Cloud. These keys are visible in
   their builds by design, so do not leave any of them unrestricted.
3. Move the data API to a real database before using Vercel. Vercel function
   storage is temporary; a Supabase database in your own account is the planned
   durable store.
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
