# Nocturne

Nocturne is a personal Android and iOS music player with a private listening
room feel. It keeps your taste, saved references, and playlists close to you
without turning the app or your server into an audio-hosting service.

The project is source-available for private, non-commercial use. See
[LICENSE](LICENSE).

## Where things live

The split is deliberate:

- **Your phone** searches YouTube Music-category results, opens YouTube or
  Spotify embeds, plays files already stored on that phone, and keeps guest
  data locally.
- **Your server** stores only account data: password hashes, session records,
  public track references, likes, listening history, playlists, and
  recommendation signals.

Your server does **not** search providers, resolve audio, proxy audio, host
audio, download audio, store device paths, or store temporary stream URLs.
Online playback goes from the provider to the phone. A track reference may be
saved to your account; the audio itself is not.

Generic online downloading is intentionally unavailable. Use provider-approved
offline options or add music files you own directly to your phone.

## Guest or account

Guest mode needs no sign-in. Your history, likes, playlists, taste profile,
and references remain in the app's private storage on that device.

Creating an account imports the current guest profile once. From then on, the
same account data is kept on your phone and on **the server that you deploy and
control**. Nothing is sent to an unrelated Nocturne server. Downloaded files,
private device paths, and temporary provider links never sync. Signing in to
an existing account does not merge the current guest profile into it.

## Run locally

You need Node.js 20.19.4 or newer.

```powershell
npm install
npm run server
```

In a second terminal:

```powershell
npm start
```

For text search, copy `.env.example` to `.env` and set the platform-specific
YouTube keys. Restrict Android keys to `com.personal.nocturnemusic` and its
signing certificate SHA-1, iOS keys to `com.personal.nocturnemusic`, and web
keys to the exact web origin. They are used by the app, so they must be
restricted rather than treated as secrets.

For local account testing, use one of these server addresses in the account
screen:

- Android emulator: `http://10.0.2.2:8787`
- iOS simulator or web: `http://localhost:8787`
- Phone on the same Wi-Fi: `http://YOUR_COMPUTER_LAN_IP:8787`

Use HTTPS for any installed app connecting over the internet.

## Install on a phone

Expo Go is useful for interface checks. Native background playback and
lock-screen controls need a native build.

```powershell
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
npx eas-cli@latest build --platform ios --profile preview
```

Android preview builds can be installed directly. iPhone installation needs an
Apple Developer account and registered device.

## Hosting your account data

The deployable account-data API is in `api/index.mjs`. It is designed for
Vercel and uses a database in your own Supabase project. The older `server/`
folder is for local development only; its JSON file is not a Vercel database.

The hosted layout is:

```text
phone ── provider embeds / YouTube Data API
  │
  └── your Vercel data API ── your Supabase database
```

That database must be in **your** Supabase project and connected to **your**
Vercel project. It will hold only the account data listed above, never audio.
The database schema is in [supabase/schema.sql](supabase/schema.sql). Apply it
once in the Supabase SQL Editor, then add only these Vercel environment values:

- `SUPABASE_URL` — your Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY` — a Supabase secret key, stored only in Vercel.

The server key must never be placed in `.env`, an Expo build, Git, a screenshot,
or a chat. Vercel keeps it server-side; the app only receives the public API
address through `EXPO_PUBLIC_NOCTURNE_API_URL`.

For a web build later, set `NOCTURNE_ALLOWED_ORIGINS` to the exact HTTPS site
origin. Leave it unset for the native app: native requests have no browser
origin header.

For a private always-on self-hosted setup today, use the included Docker
configuration with a persistent `/data` volume:

```powershell
docker compose up -d --build
```

Set `MUSIC_ALLOWED_ORIGINS` to the exact HTTPS URL of a web build if you host
one. Native applications do not send a browser origin header.

## Checks

```powershell
npm run typecheck
npm test
npx expo-doctor
```
