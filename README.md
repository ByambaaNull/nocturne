# Nocturne

Nocturne is a small, personal music player for Android and iOS. I wanted a calm
place to search, play, save, and come back to music without turning the app into
a social network or a giant music library in the cloud.

This project is source-available for private, non-commercial use. Please read
[LICENSE](LICENSE) before using or changing it.

## What it can do

- Search supported YouTube music and open supported Spotify links.
- Play online music without saving the audio in the account database.
- Save a private offline copy on the phone when the source allows it.
- Keep playing in the background, with lock-screen controls on a native build.
- Build recommendations from what you actually play, like, and save.
- Make playlists, reorder the queue, filter by genre, shuffle, repeat, and use a
  sleep timer.

Spotify playback uses Spotify's own embed when a direct permitted stream is not
available. Nocturne does not download protected Spotify audio or bypass DRM.
Only use music you are allowed to stream or save.

## Guest or account

You do not need an account to use Nocturne.

Guest mode keeps your listening history, likes, playlists, taste profile, and
download references in the app's private storage on that one device. It is a
good fit if this is only for you.

Creating an account imports the current guest profile once. After that, the app
keeps the same music-reference data on your phone and on the Nocturne server
instance that **you deploy and control**. There is no shared Nocturne cloud or
someone else's server involved. It does not upload downloaded audio, private
device paths, or temporary stream links. Signing in to an existing account does
not merge the current guest profile into it.

That self-hosted server stores account details, password hashes, track
references, play history, playlists, and recommendation signals. It does not
store audio files. Account state is backed up daily by default; protect those
backups the same way you would protect the main data file.

## Run it on your computer

You need Node.js 20.19.4 or newer. Online YouTube search and direct audio
resolution also need Python and `yt-dlp`.

Start the local music server:

```powershell
npm install
npm run server
```

In a second terminal, start the app:

```powershell
npm start
```

Guest mode works without signing in. If you want an account while testing
locally, use one of these server addresses in the account screen:

- Android emulator: `http://10.0.2.2:8787`
- iOS simulator: `http://localhost:8787`
- A phone on the same Wi-Fi: `http://YOUR_COMPUTER_LAN_IP:8787`

Use HTTP only for local development. A real phone build that connects over the
internet needs an HTTPS server.

## Install it on a phone

Expo Go is fine for checking the interface. Background playback and lock-screen
controls need a native build.

```powershell
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview
npx eas-cli@latest build --platform ios --profile preview
```

Android preview builds can be installed directly. iPhone installation needs an
Apple Developer account and a registered device.

Before making a public build, point the app at the secure HTTPS Nocturne server
that you control. Guest mode and downloads stay on the device; online search,
streaming, and account sync need that server running.

## Hosting the server

The service needs a normal long-running Node container because it resolves and
proxies audio. Vercel is useful for the web preview, but not for this server.
Use a container host such as Railway, Render, or Fly.io, keep the data volume
private, and put HTTPS in front of it.

Render users can use the included `render.yaml`. It creates one Docker web
service in Singapore, checks `/health`, and attaches a 1 GB disk at `/data` for
your user data and backups. Render requires a paid web service for persistent
disks.

If you use the web version, set `MUSIC_ALLOWED_ORIGINS` to its exact HTTPS URL
(for example, `https://music.example.com`). Native Android and iOS apps do not
need this setting.

For a local Docker run:

```powershell
docker compose up -d --build
```

The account data and automatic snapshots live in `server/runtime-data` inside
the mounted volume. Copy that volume somewhere safe if the listening history
matters to you.

Do not expose port `8787` directly to the public internet. The current
deployment checklist is in [security_best_practices_report.md](security_best_practices_report.md).

## A few useful settings

- `YTDLP_PYTHON`: choose the Python command if `py` or `python3` is not right.
- `YTDLP_COOKIES_FILE` or `YTDLP_EXTRACTOR_ARGS`: optional yt-dlp setup for
  sources that require it. Never point this at a live browser profile.
- `YOUTUBE_API_KEY`: optional. It makes text search more reliable when
  anonymous yt-dlp search is limited.
- `MUSIC_SOURCE_TIMEOUT_MS` and `MUSIC_STREAM_IDLE_TIMEOUT_MS`: change the
  default 45-second source timeout and 60-second idle stream timeout.
- `MUSIC_ALLOWED_ORIGINS`: a comma-separated list of web app URLs allowed to
  call a production server. Leave it empty when you use native apps only.

## Checks

```powershell
npm run typecheck
npm test
npx expo-doctor
```

## Older listener-key setup

If you are moving from the first private version of this app, start the server
once with your old key values. The app will then offer to convert that history
to a normal username and password.

```powershell
$env:MUSIC_TOKEN = "the-existing-owner-key"
$env:MUSIC_OWNER_NAME = "A.K.A"
$env:MUSIC_USERS_JSON = '{"naraa":{"name":"Naraa","token":"the-existing-naraa-key"}}'
npm run server
```

Those values are only for migration. They are not the usual sign-in method.
