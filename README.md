# Nocturne

Source-available for private, non-commercial use. See [LICENSE](LICENSE).

Nocturne is a personal music app for Android and iOS. It plays supported online
music through short-lived streams without putting audio files in the account
database. A listener can also save a private pocket copy inside the phone app
for offline playback. An account is optional: Guest mode keeps listening data on
that device, while an account keeps a local copy and syncs music-reference data
to the listener's server.

The server remembers the person, not the recording: account identity, hardened
password data, session digests, track references, heartmarks, play history,
genre choices, playlists, and recommendation signals. The web target is kept for
fast UI testing; an installed native build is the intended product.

## What is included

- Username/password account creation, sign-in, sign-out, and isolated listener data
- Guest listening with device-only history, taste, playlists, and downloads
- One-time migration from the old listener-key accounts without losing history
- Home, Tune, and Library views with genre filters and sorting
- Live recommendations built from each listener's plays, heartmarks, recency, artists, and genres
- Neighboring-genre discovery generated from the listener's strongest taste, with no fixed genre shelves
- YouTube search and supported YouTube/Spotify link resolution
- Live online playback through an expiring, no-store stream capability
- App-private phone downloads with storage, file-size, bitrate/quality, and clear-all controls
- Background audio, lock-screen controls, seek, reorderable queue, shuffle, and repeat
- Playlist creation, rename, deletion, and per-track playlist actions
- Reduced-motion-aware spring controls, a weighted tonearm, playback bars, and a record that keeps its speed
- A standalone local catalogue for audio you already own

Spotify links use Spotify's official embed when a direct, permitted audio source
is unavailable. Embed playback is controlled by Spotify and may require sign-in.
Nocturne does not download protected Spotify audio or bypass DRM. Only stream or
download media you have permission to use, and follow the source service's terms.

## Where data lives

Guest history, likes, playlists, recommendation taste, and download references
stay in the app's private storage on that device. Anonymous discovery requests
can search, resolve a live stream, or build recommendations from the guest's
local taste without creating an account or writing guest data to the account
database. Search terms and the recommendation request are still processed by the
server and relevant music source; resolved stream capabilities live only in
server memory for a limited time.

Choosing **Create account** imports the current guest library, history, likes,
playlists, and taste once as part of signup. The account then keeps those records
both in its device-local account space and on its server. Signing in to an
existing account does not import the current guest profile. Downloaded audio and
private file paths are never included in the signup import.

The account database is the atomic JSON file selected by
`MUSIC_USER_STATE_FILE`. It contains user and music-reference metadata only. It
does **not** contain audio bytes, resolved upstream media URLs, request headers,
or stream tickets. Passwords are stored as salted scrypt hashes; session tokens
are random and only their SHA-256 digests are stored.

Successful account-state writes maintain one current snapshot per day in a
sibling `backups` directory, retaining the newest 14 copies. Set
`MUSIC_BACKUP_DIR`, `MUSIC_BACKUP_INTERVAL_MS`, or `MUSIC_BACKUP_KEEP` to change
those defaults. Backups contain the same password hashes and session digests as
the primary file, so protect them the same way. Audio is never included.

When a song is selected online, `/api/online` resolves a fresh mobile-friendly
stream and keeps its upstream capability in server memory for a limited time.
The phone receives audio through the authenticated proxy. A saved track reference
can therefore be played again after a restart by resolving a new temporary
stream—no permanent audio URL is needed in the database.

Searches, stream resolution, and downloads do not alter recommendations. For an
account, playback stores a canonical public YouTube or Spotify history reference
plus its play and taste signals; it never stores the temporary audio URL or audio
bytes. Guest playback updates the device-only profile instead. Nocturne uses the
strongest signals to search the live catalogue for that artist, more of that
genre, and nearby sounds. A new account receives guidance to search and listen
instead of pretending a generic chart is personalized.

On Android and iOS, **Save a pocket copy** writes the proxied audio into the
app's private document storage. Its local reference is kept in the separate
guest space or namespaced by server and account. It is not uploaded to the
server, shared with another account, or placed in the public photo/music
library. Cached track details let downloaded music remain identifiable after a
cold start.

Nocturne never scans or imports another project's files. Its optional local
catalogue lives under this project's own `server/data` and `server/music`
directories. Playing or saving an online result does not add audio to either.

## Run locally

Requirements:

- Node.js 20.19.4 or newer
- Python with `yt-dlp` for online search and direct audio resolution
- Windows uses `py` by default; macOS/Linux uses `python3`. Override with `YTDLP_PYTHON` if needed

Install and start the account/stream broker:

```powershell
npm install
npm run server
```

Then start the app:

```powershell
npm start
```

Listening can begin in Guest mode without an account. To sync the guest profile,
open the account sheet, choose **Create account**, and enter a server address:

- Android emulator: `http://10.0.2.2:8787`
- iOS simulator: `http://localhost:8787`
- Physical phone on the same Wi-Fi: `http://YOUR_COMPUTER_LAN_IP:8787`
- Away from home: a private VPN address or HTTPS URL

Self-service signup is intentionally simple for a personal server. Anyone who
can reach the server can create an account, so keep port `8787` on a trusted LAN
or private VPN, or put it behind an HTTPS access layer before exposing it.

On Android and iOS, the session token is stored with Expo SecureStore. The web
preview keeps it only for the current browser tab. A network outage does not sign
the listener out or erase local pocket copies.

For online YouTube results, Nocturne tries a direct AAC/M4A-compatible stream.
If YouTube requires a challenge or login, it can fall back to the official embed.
An operator with a compliant exported cookies file or PO-token configuration may
set `YTDLP_COOKIES_FILE` or `YTDLP_EXTRACTOR_ARGS`. Do not point the service at a
live browser profile. Direct YouTube URLs work without a search key; set
`YOUTUBE_API_KEY` for more reliable text search when anonymous yt-dlp search is
challenged.

Source resolution is capped at 45 seconds, and the stream proxy cancels its
upstream request when the phone disconnects or no bytes arrive for 60 seconds.
The optional `MUSIC_SOURCE_TIMEOUT_MS` and `MUSIC_STREAM_IDLE_TIMEOUT_MS`
settings change those limits.

Expo Go is suitable for UI and foreground playback checks. Background audio and
lock-screen controls require an installed native build. Direct streams and pocket
copies use the native audio session; an official Spotify/YouTube WebView embed may
stop when the app is backgrounded.

## Migrate old listener keys

Existing version-1 listener state is migrated automatically. Start the server
once with the old values so each old key can be exchanged for a username and
password in the app:

```powershell
$env:MUSIC_TOKEN = "the-existing-owner-key"
$env:MUSIC_OWNER_NAME = "A.K.A"
$env:MUSIC_USERS_JSON = '{"naraa":{"name":"Naraa","token":"the-existing-naraa-key"}}'
npm run server
```

The app opens a blocking **Keep this listening history** flow for a legacy key.
Successful claiming rotates the old key, preserves that listener's data, and
issues a normal expiring session. These environment variables are migration
inputs, not the normal sign-in system.

## Install on a phone

The checked-in `preview` profile creates an installable Android APK or ad hoc iOS
build:

```powershell
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
npx eas-cli@latest build --platform ios --profile preview
```

iOS device installation requires an Apple Developer account and registered
device. Android's preview output can be installed directly.

## Docker

The standalone service persists account metadata under `server/runtime-data`:

```powershell
docker compose up -d --build
```

That mounted directory now includes the automatic rotating snapshots; copy it to
another device as well if loss of the host disk matters. Optional legacy
migration variables can be supplied as shown above before the first start.
Docker does not turn the service into a public multi-tenant platform; keep it
private or protect it with HTTPS and network access control.

## Checks

```powershell
npm run typecheck
npm test
npx expo-doctor
npx expo export --platform android --output-dir .expo/export-android
npx expo export --platform ios --output-dir .expo/export-ios
```
