import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(HERE, "data");
const USER_STATE_FILE =
  process.env.MUSIC_USER_STATE_FILE ||
  path.join(DATA_DIR, "user_state.json");
const LEGACY_TOKEN = process.env.MUSIC_TOKEN || "change-me";
const LEGACY_USERS_JSON = process.env.MUSIC_USERS_JSON || "";
const LEGACY_OWNER_NAME = process.env.MUSIC_OWNER_NAME || "Owner";
const HOST = process.env.MUSIC_HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || process.env.MUSIC_PORT || 8787);
const USER_BACKUP_DIR =
  process.env.MUSIC_BACKUP_DIR ||
  path.join(path.dirname(USER_STATE_FILE), "backups");
const USER_BACKUP_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env.MUSIC_BACKUP_INTERVAL_MS) || 24 * 60 * 60 * 1000,
);
const USER_BACKUP_KEEP = Math.max(
  1,
  Math.min(100, Number(process.env.MUSIC_BACKUP_KEEP) || 14),
);
const ALLOWED_WEB_ORIGINS = new Set(
  String(process.env.MUSIC_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const loginFailures = new Map();
const loginIpAttempts = new Map();
const signupAttempts = new Map();
const scryptAsync = promisify(scryptCallback);

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 10;
const SCRYPT_OPTIONS = {
  N: 32_768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
};

export function parseListenerAccounts(
  ownerToken,
  configuredJson = "",
  ownerName = "Owner",
) {
  const accounts = [
    {
      id: "owner",
      name:
        String(ownerName).replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40) ||
        "Owner",
      token: String(ownerToken),
    },
  ];
  let configured = {};
  if (configuredJson.trim()) {
    configured = JSON.parse(configuredJson);
    if (
      !configured ||
      typeof configured !== "object" ||
      Array.isArray(configured)
    ) {
      throw new Error("MUSIC_USERS_JSON must be a JSON object");
    }
  }
  for (const [id, raw] of Object.entries(configured)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || id === "owner") {
      throw new Error(`Invalid listener id: ${id}`);
    }
    const token =
      typeof raw === "string" ? raw : String(raw?.token || "");
    const name =
      typeof raw === "string"
        ? id
        : String(raw?.name || id)
            .replace(/[\u0000-\u001f]/g, "")
            .trim()
            .slice(0, 40);
    if (!token) throw new Error(`Listener ${id} has no token`);
    accounts.push({ id, name: name || id, token });
  }
  if (new Set(accounts.map((account) => account.token)).size !== accounts.length) {
    throw new Error("Every listener must have a unique token");
  }
  return accounts;
}

function legacyListenerAccounts() {
  return parseListenerAccounts(
    LEGACY_TOKEN,
    LEGACY_USERS_JSON,
    LEGACY_OWNER_NAME,
  );
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cleanText(value, limit) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, limit);
}

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateUsername(value) {
  const username = normalizeUsername(value);
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) {
    throw new HttpError(
      400,
      "Username must be 3-32 lowercase letters, numbers, dots, dashes, or underscores",
    );
  }
  return username;
}

function validateDisplayName(value) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Display name is required");
  }
  const name = cleanText(value, 40);
  if (!name) throw new HttpError(400, "Display name is required");
  return name;
}

function validatePassword(value) {
  if (
    typeof value !== "string" ||
    value.length < 12 ||
    Buffer.byteLength(value, "utf8") > 256
  ) {
    throw new HttpError(
      400,
      "Password must be at least 12 characters and at most 256 bytes",
    );
  }
  return value;
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32, SCRYPT_OPTIONS);
  return {
    algorithm: "scrypt",
    n: SCRYPT_OPTIONS.N,
    r: SCRYPT_OPTIONS.r,
    p: SCRYPT_OPTIONS.p,
    salt: salt.toString("base64url"),
    hash: Buffer.from(hash).toString("base64url"),
  };
}

async function derivePassword(password, salt) {
  return Buffer.from(
    await scryptAsync(password, salt, 32, SCRYPT_OPTIONS),
  );
}

export async function verifyPassword(password, record) {
  const validRecord =
    record?.algorithm === "scrypt" &&
    record?.n === SCRYPT_OPTIONS.N &&
    record?.r === SCRYPT_OPTIONS.r &&
    record?.p === SCRYPT_OPTIONS.p &&
    typeof record?.salt === "string" &&
    typeof record?.hash === "string";
  let salt = Buffer.alloc(16);
  let expected = Buffer.alloc(32);
  if (validRecord) {
    try {
      salt = Buffer.from(record.salt, "base64url");
      expected = Buffer.from(record.hash, "base64url");
    } catch {
      // The dummy derivation below keeps malformed records on the slow path.
    }
  }
  const actual = await derivePassword(password, salt);
  return Boolean(
    validRecord &&
      salt.length === 16 &&
      expected.length === actual.length &&
      timingSafeEqual(expected, actual),
  );
}

function sessionTokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function findUserByUsername(state, username) {
  return Object.entries(state.users).find(
    ([, user]) => normalizeUsername(user.username) === username,
  );
}

function pruneSessions(state, now = Date.now()) {
  for (const [digest, session] of Object.entries(state.sessions)) {
    if (!state.users[session?.userId] || Number(session?.expiresAt || 0) <= now) {
      delete state.sessions[digest];
    }
  }
}

function issueSession(state, userId, now = Date.now()) {
  pruneSessions(state, now);
  const existing = Object.entries(state.sessions)
    .filter(([, session]) => session.userId === userId)
    .sort(([, left], [, right]) => left.createdAt - right.createdAt);
  for (const [digest] of existing.slice(0, -(MAX_SESSIONS_PER_USER - 1))) {
    delete state.sessions[digest];
  }
  const token = randomBytes(32).toString("base64url");
  state.sessions[sessionTokenHash(token)] = {
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    legacy: false,
  };
  return token;
}

function listenerView(user, id) {
  return {
    id,
    username: user.username,
    name: user.name,
    needsPassword: !user.passwordHash,
  };
}

function rateEntry(map, key, windowMs, now = Date.now()) {
  const current = map.get(key);
  if (!current || current.resetAt <= now) {
    const created = { count: 0, resetAt: now + windowMs };
    map.set(key, created);
    return created;
  }
  return current;
}

function retryAfter(map, key, limit, windowMs, now = Date.now()) {
  const entry = rateEntry(map, key, windowMs, now);
  return entry.count >= limit
    ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    : 0;
}

function recordAttempt(map, key, windowMs, now = Date.now()) {
  rateEntry(map, key, windowMs, now).count += 1;
  if (map.size > 10_000) {
    for (const [candidate, entry] of map) {
      if (entry.resetAt <= now) map.delete(candidate);
    }
  }
}

function rateLimited(res, seconds) {
  json(
    res,
    429,
    { error: "Too many attempts; try again later" },
    { "Retry-After": String(seconds) },
  );
}

function allowedBrowserOrigin(req) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return "";
  if (ALLOWED_WEB_ORIGINS.has(origin)) return origin;
  if (
    process.env.NODE_ENV !== "production" &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  ) {
    return origin;
  }
  return "";
}

function applyCors(req, res) {
  const origin = allowedBrowserOrigin(req);
  if (!origin) return "";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  return origin;
}

function backupTimestamp(name) {
  const matched = /^user-state-(\d+)\.json$/.exec(name);
  return matched ? Number(matched[1]) : 0;
}

export function writeRotatingBackup(
  backupDir,
  serialized,
  now = Date.now(),
  keep = USER_BACKUP_KEEP,
) {
  mkdirSync(backupDir, { recursive: true });
  const name = `user-state-${now}.json`;
  const destination = path.join(backupDir, name);
  const temporary = `${destination}.tmp`;
  writeFileSync(temporary, serialized, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporary, destination);
  const backups = readdirSync(backupDir)
    .filter(backupTimestamp)
    .sort((left, right) => backupTimestamp(left) - backupTimestamp(right));
  for (const expired of backups.slice(0, -keep)) {
    unlinkSync(path.join(backupDir, expired));
  }
  return name;
}

function maybeBackupUserState(serialized, now = Date.now()) {
  try {
    const snapshotAt =
      Math.floor(now / USER_BACKUP_INTERVAL_MS) * USER_BACKUP_INTERVAL_MS;
    writeRotatingBackup(USER_BACKUP_DIR, serialized, snapshotAt);
  } catch (error) {
    console.error(`Could not back up listener state: ${error.message}`);
  }
}

function atomicWrite(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  const serialized = JSON.stringify(value, null, 2);
  writeFileSync(temporary, serialized, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(temporary, file);
  if (path.resolve(file) === path.resolve(USER_STATE_FILE)) {
    maybeBackupUserState(serialized);
  }
}

function youtubeId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1);
    if (parsed.hostname.includes("youtube.com")) {
      if (parsed.searchParams.get("v")) return parsed.searchParams.get("v");
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (["shorts", "embed", "live"].includes(parts[0])) return parts[1] || "";
    }
  } catch {
    return "";
  }
  return "";
}

export function artworkUrl(sourceUrl) {
  const id = youtubeId(sourceUrl);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : "";
}

const GENRE_RULES = [
  ["Lo-fi", /\b(lo-?fi|chillhop|study beats?|sleep mix)\b/i],
  ["Soundtrack", /\b(soundtrack|ost|movie score|anime music|ghibli)\b/i],
  ["Metal", /\b(metal|slipknot|black sabbath|ozzy osbourne|metallica|megadeth|iron maiden|system of a down)\b/i],
  ["Rock", /\b(rock|guns n['’]? roses|rage against|the hu|nirvana|queen|ac\/dc|foo fighters|led zeppelin)\b/i],
  ["Hip-hop", /\b(hip[ -]?hop|rap|rokit bay|eminem|kendrick|drake)\b/i],
  ["R&B", /\b(r&b|rhythm and blues|soul|john legend|the weeknd|sza)\b/i],
  ["Pop", /\b(pop|michael jackson|taylor swift|dua lipa|bruno mars)\b/i],
  ["Electronic", /\b(electronic|edm|house|techno|trance|massive attack|trip[ -]?hop|galimatias)\b/i],
  ["Classical", /\b(classical|mozart|beethoven|chopin|symphony|orchestra)\b/i],
  ["Jazz", /\b(jazz|bebop|swing)\b/i],
  ["Country", /\b(country|bluegrass)\b/i],
  ["Folk", /\b(folk|traditional)\b/i],
];

export function guessGenre(raw) {
  const stored = String(raw.genre || "").trim();
  if (stored) return stored;
  const metadata = Array.isArray(raw.genres)
    ? raw.genres.find((value) => value && !/^music$/i.test(value))
    : "";
  if (metadata) return String(metadata);
  const text = `${raw.title || ""} ${raw.artist || ""}`;
  return GENRE_RULES.find(([, pattern]) => pattern.test(text))?.[0] || "Other";
}

const MUSIC_TITLE_HINT =
  /\b(?:official audio|audio only|official music video|music video|lyric(?:s)? video|visuali[sz]er|theme song|soundtrack|ost)\b/i;
const NON_MUSIC_TITLE =
  /\b(?:trailer|teaser|gameplay|walkthrough|playthrough|reaction|reacts? to|review|news|podcast|interview|documentary|cutscene|tv spot|behind the scenes|making of|explained|full movie|game movie|all missions)\b/i;

export function isLikelyMusicResult(raw = {}) {
  const title = cleanText(raw.title, 300);
  if (!title) return false;
  if (MUSIC_TITLE_HINT.test(title)) return true;
  return !NON_MUSIC_TITLE.test(title);
}

export function isMusicSearchEntry(raw = {}) {
  return Array.isArray(raw.categories)
    ? raw.categories.some(
        (category) => String(category).trim().toLocaleLowerCase() === "music",
      )
    : false;
}

const SAVED_SOURCE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "open.spotify.com",
]);
const SAVED_ARTWORK_HOSTS = new Set([
  "i.ytimg.com",
  "img.youtube.com",
  "i.scdn.co",
  "image-cdn-ak.spotifycdn.com",
  "mosaic.scdn.co",
]);

function publicSourceUrl(value) {
  if (typeof value !== "string" || value.length > 500) {
    throw new HttpError(400, "A public YouTube or Spotify source URL is required");
  }
  try {
    const parsed = new URL(value);
    const youtube =
      parsed.hostname !== "open.spotify.com"
        ? youtubeId(parsed.toString())
        : "";
    const spotify =
      parsed.hostname === "open.spotify.com"
        ? /^\/track\/([a-zA-Z0-9]+)\/?$/.exec(parsed.pathname)?.[1] || ""
        : "";
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      !SAVED_SOURCE_HOSTS.has(parsed.hostname) ||
      (!youtube && !spotify)
    ) {
      throw new Error();
    }
    return youtube
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(youtube)}`
      : `https://open.spotify.com/track/${encodeURIComponent(spotify)}`;
  } catch {
    throw new HttpError(400, "A public YouTube or Spotify source URL is required");
  }
}

function publicArtworkUrl(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > 500) {
    throw new HttpError(400, "Artwork URL must be a public HTTPS URL");
  }
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      !SAVED_ARTWORK_HOSTS.has(parsed.hostname)
    ) {
      throw new Error();
    }
    parsed.hash = "";
    return parsed.toString();
  } catch {
    throw new HttpError(400, "Artwork URL must be a public HTTPS URL");
  }
}

function savedTrackMetadata(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "Track metadata is required");
  }
  for (const forbidden of [
    "streamUrl",
    "stream_url",
    "downloadUrl",
    "download_url",
    "embedUrl",
    "embed_url",
    "fallbackEmbedUrl",
    "fallback_embed_url",
    "localPath",
    "local_path",
    "audio",
  ]) {
    if (forbidden in raw) {
      throw new HttpError(400, "Audio and stream locations cannot be saved");
    }
  }
  if (
    typeof raw.title !== "string" ||
    typeof raw.artist !== "string" ||
    (raw.genre !== undefined && typeof raw.genre !== "string")
  ) {
    throw new HttpError(400, "Track title and artist are required");
  }
  const title = cleanText(raw.title, 160);
  const artist = cleanText(raw.artist, 120);
  if (!title || !artist) {
    throw new HttpError(400, "Track title and artist are required");
  }
  const sourceUrl = publicSourceUrl(raw.sourceUrl);
  if (raw.duration !== undefined && typeof raw.duration !== "number") {
    throw new HttpError(400, "Track duration is invalid");
  }
  const duration = raw.duration || 0;
  if (!Number.isFinite(duration) || duration < 0 || duration > 24 * 60 * 60) {
    throw new HttpError(400, "Track duration is invalid");
  }
  return {
    title,
    artist,
    source_url: sourceUrl,
    artwork_url: publicArtworkUrl(raw.artworkUrl),
    duration,
    genre: cleanText(raw.genre, 40) || "Other",
  };
}

function savedTrackId(sourceUrl) {
  return `saved_${createHash("sha256").update(sourceUrl).digest("hex").slice(0, 24)}`;
}

function mapSavedTrack(raw, id, personal = {}) {
  const sourceUrl = String(raw.source_url || "");
  return {
    id,
    title: raw.title || "Untitled",
    artist: raw.artist || "Unknown artist",
    source: sourceUrl.includes("spotify.com") ? "spotify" : "youtube",
    sourceUrl,
    duration: Number(raw.duration || 0),
    addedAt: Number(raw.added_ts || 0),
    liked: Boolean(personal.liked),
    playCount: Number(personal.play_count || 0),
    lastPlayed: Number(personal.last_played || 0),
    downloaded: false,
    artworkUrl: raw.artwork_url || artworkUrl(sourceUrl),
    streamUrl: "",
    downloadUrl: "",
    fileExtension: "",
    genre: cleanText(personal.genre || raw.genre, 40) || "Other",
    bitrateKbps: 0,
    onlineOnly: true,
    embedUrl: "",
    fallbackEmbedUrl: "",
  };
}

function emptyListenerData() {
  return {
    tracks: {},
    saved_tracks: {},
    playlists: {},
    recommendations: {
      genrePlays: {},
      artistPlays: {},
      recentSourceUrls: [],
      recentArtists: [],
      recentGenres: [],
    },
  };
}

function freshUserState() {
  return { version: 2, users: {}, sessions: {} };
}

function initialLegacyUserState() {
  return {
    version: 1,
    users: {
      owner: {
        ...emptyListenerData(),
      },
    },
  };
}

function legacyUsername(value, used) {
  let base = String(value || "listener")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 32);
  if (base.length < 3) base = `user-${base || "listener"}`.slice(0, 32);
  let username = base;
  for (let suffix = 2; used.has(username); suffix += 1) {
    username = `${base.slice(0, Math.max(1, 31 - String(suffix).length))}-${suffix}`;
  }
  used.add(username);
  return username;
}

export function migrateUserStateV1(value, accounts, now = Date.now()) {
  if (
    value?.version !== 1 ||
    !value.users ||
    typeof value.users !== "object" ||
    Array.isArray(value.users)
  ) {
    throw new Error("Only version 1 user state can be migrated");
  }
  const configured = new Map(accounts.map((account) => [account.id, account]));
  if (value.users.owner && configured.get("owner")?.token === "change-me") {
    throw new Error(
      "Set a long MUSIC_TOKEN before migrating the legacy owner account",
    );
  }
  const migrated = freshUserState();
  const usedUsernames = new Set();
  for (const [legacyId, raw] of Object.entries(value.users)) {
    const userId = /^[a-z0-9][a-z0-9_-]{0,39}$/.test(legacyId)
      ? legacyId
      : randomUUID();
    const account = configured.get(legacyId);
    const username = legacyUsername(legacyId, usedUsernames);
    migrated.users[userId] = {
      username,
      name: cleanText(account?.name || legacyId, 40) || username,
      passwordHash: null,
      createdAt: now,
      tracks:
        raw?.tracks && typeof raw.tracks === "object" && !Array.isArray(raw.tracks)
          ? raw.tracks
          : {},
      saved_tracks:
        raw?.saved_tracks &&
        typeof raw.saved_tracks === "object" &&
        !Array.isArray(raw.saved_tracks)
          ? raw.saved_tracks
          : {},
      playlists:
        raw?.playlists &&
        typeof raw.playlists === "object" &&
        !Array.isArray(raw.playlists)
          ? raw.playlists
          : {},
      recommendations: normalizeRecommendationProfile(
        raw?.recommendations || {},
      ),
    };
    if (account?.token && account.token !== "change-me") {
      migrated.sessions[sessionTokenHash(account.token)] = {
        userId,
        createdAt: now,
        expiresAt: now + SESSION_TTL_MS,
        legacy: true,
      };
    }
  }
  return migrated;
}

function initialUserState() {
  const legacy = initialLegacyUserState();
  const owner = legacy.users.owner;
  const hasPersonalData =
    Object.values(owner.tracks).some(
      (track) => track.liked || track.play_count || track.last_played,
    ) || Object.keys(owner.playlists).length > 0;
  return hasPersonalData
    ? migrateUserStateV1(legacy, legacyListenerAccounts())
    : freshUserState();
}

function userState() {
  if (!existsSync(USER_STATE_FILE)) {
    const migrated = initialUserState();
    atomicWrite(USER_STATE_FILE, migrated);
    return migrated;
  }
  let value;
  try {
    value = JSON.parse(readFileSync(USER_STATE_FILE, "utf8"));
  } catch {
    throw new Error(`User state is corrupt: ${USER_STATE_FILE}`);
  }
  if (value?.version === 1) {
    const migrated = migrateUserStateV1(value, legacyListenerAccounts());
    atomicWrite(USER_STATE_FILE, migrated);
    return migrated;
  }
  if (
    value?.version !== 2 ||
    !value.users ||
    typeof value.users !== "object" ||
    Array.isArray(value.users) ||
    !value.sessions ||
    typeof value.sessions !== "object" ||
    Array.isArray(value.sessions)
  ) {
    throw new Error(`User state has an unsupported format: ${USER_STATE_FILE}`);
  }
  return value;
}

function listenerData(value, listenerId) {
  if (!value.users[listenerId]) throw new Error("Account data is missing");
  const data = value.users[listenerId];
  data.tracks ||= {};
  data.saved_tracks ||= {};
  data.playlists ||= {};
  data.recommendations = normalizeRecommendationProfile(
    data.recommendations || {},
  );
  return data;
}

// ponytail: synchronous atomic JSON is enough for one private server process;
// move this state to a database before running multiple server replicas.
function updateListenerTrack(listenerId, id, changes) {
  const state = userState();
  const listener = listenerData(state, listenerId);
  const raw = listener.saved_tracks[id];
  if (!raw) return null;
  listener.tracks[id] = {
    ...(listener.tracks[id] || {}),
    ...changes,
  };
  atomicWrite(USER_STATE_FILE, state);
  return mapSavedTrack(raw, id, listener.tracks[id]);
}

function allTracks(query = "", listenerId = "owner") {
  const needle = query.trim().toLocaleLowerCase();
  const state = userState();
  const listener = listenerData(state, listenerId);
  const personal = listener.tracks;
  return Object.entries(listener.saved_tracks)
    .map(([id, track]) =>
      mapSavedTrack(track, id, personal[id]),
    )
    .filter(
      (track) =>
        !needle ||
        `${track.title} ${track.artist}`.toLocaleLowerCase().includes(needle),
    )
    .sort((a, b) => b.addedAt - a.addedAt);
}

function personalTrack(value, listenerId, id) {
  const listener = listenerData(value, listenerId);
  const saved = listener.saved_tracks[id];
  return saved ? mapSavedTrack(saved, id, listener.tracks[id]) : null;
}

function playlistSummary(item, id) {
  const trackIds = Array.isArray(item.track_ids) ? item.track_ids : [];
  return {
    id,
    name: item.name || "Untitled",
    count: trackIds.length,
    trackIds,
  };
}

function hashId(value) {
  return createHash("sha1").update(value.toLocaleLowerCase()).digest("hex").slice(0, 12);
}

export function normalizeRecommendationProfile(raw = {}) {
  const cleanCounts = (value, limit) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, count]) => [
          String(key).replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120),
          Number(count),
        ])
        .filter(
          ([key, count]) =>
            key &&
            Number.isFinite(count) &&
            count > 0,
        )
        .slice(-limit)
        .map(([key, count]) => [key, Math.min(count, 10_000)]),
    );
  };
  const recent = Array.isArray(raw?.recentSourceUrls)
    ? raw.recentSourceUrls
        .filter((value) => typeof value === "string" && /^https?:\/\//.test(value))
        .map((value) => value.slice(0, 500))
    : [];
  const recentLabels = (value, maxLength) =>
    Array.isArray(value)
      ? [
          ...new Set(
            value
              .filter((item) => typeof item === "string")
              .map((item) => cleanText(item, maxLength))
              .filter(Boolean),
          ),
        ].slice(0, 40)
      : [];
  return {
    genrePlays: cleanCounts(raw?.genrePlays, 30),
    artistPlays: cleanCounts(raw?.artistPlays, 100),
    recentSourceUrls: [...new Set(recent)].slice(0, 40),
    recentArtists: recentLabels(raw?.recentArtists, 120),
    recentGenres: recentLabels(raw?.recentGenres, 40),
  };
}

function mergeRecommendationProfiles(current, incoming) {
  const left = normalizeRecommendationProfile(current);
  const right = normalizeRecommendationProfile(incoming);
  const mergeCounts = (a, b, limit) => {
    const merged = { ...a };
    for (const [key, count] of Object.entries(b)) {
      merged[key] = Math.max(Number(merged[key] || 0), Number(count));
    }
    return Object.fromEntries(Object.entries(merged).slice(-limit));
  };
  return {
    genrePlays: mergeCounts(left.genrePlays, right.genrePlays, 30),
    artistPlays: mergeCounts(left.artistPlays, right.artistPlays, 100),
    recentSourceUrls: [
      ...new Set([...right.recentSourceUrls, ...left.recentSourceUrls]),
    ].slice(0, 40),
    recentArtists: [
      ...new Set([...right.recentArtists, ...left.recentArtists]),
    ].slice(0, 40),
    recentGenres: [
      ...new Set([...right.recentGenres, ...left.recentGenres]),
    ].slice(0, 40),
  };
}

export function nextRecommendationProfile(current, raw) {
  const profile = normalizeRecommendationProfile(current);
  const genre =
    String(raw?.genre || "Other")
      .replace(/[\u0000-\u001f]/g, "")
      .trim()
      .slice(0, 40) || "Other";
  const artist =
    String(raw?.artist || "Unknown artist")
      .replace(/[\u0000-\u001f]/g, "")
      .trim()
      .slice(0, 120) ||
    "Unknown artist";
  const sourceUrl = String(raw?.sourceUrl || "").trim().slice(0, 500);
  const artistPlays = { ...profile.artistPlays };
  const artistCount = Math.min(Number(artistPlays[artist] || 0) + 1, 10_000);
  delete artistPlays[artist];
  artistPlays[artist] = artistCount;
  for (const stale of Object.keys(artistPlays).slice(0, -100)) {
    delete artistPlays[stale];
  }
  return normalizeRecommendationProfile({
    genrePlays: {
      ...profile.genrePlays,
      [genre]: Math.min(
        Number(profile.genrePlays[genre] || 0) + 1,
        10_000,
      ),
    },
    artistPlays,
    recentSourceUrls: sourceUrl
      ? [
          sourceUrl,
          ...profile.recentSourceUrls.filter((value) => value !== sourceUrl),
        ].slice(0, 40)
      : profile.recentSourceUrls,
    recentArtists: [
      artist,
      ...profile.recentArtists.filter((value) => value !== artist),
    ].slice(0, 40),
    recentGenres: [
      genre,
      ...profile.recentGenres.filter((value) => value !== genre),
    ].slice(0, 40),
  });
}

function updateRecommendationProfile(listenerId, update) {
  const state = userState();
  const listener = listenerData(state, listenerId);
  listener.recommendations =
    typeof update === "function"
      ? update(listener.recommendations)
      : mergeRecommendationProfiles(listener.recommendations, update);
  atomicWrite(USER_STATE_FILE, state);
  return listener.recommendations;
}

export function buildRecommendationSeeds(
  tracks = [],
  rawProfile = {},
  nowSeconds = Date.now() / 1000,
) {
  const profile = normalizeRecommendationProfile(rawProfile);
  const genreScores = new Map();
  const artistScores = new Map();
  const addScore = (scores, value, score, ignored = []) => {
    const label = String(value || "").trim();
    const key = label.toLocaleLowerCase();
    if (
      !label ||
      ignored.includes(key) ||
      !Number.isFinite(score) ||
      score <= 0
    ) {
      return;
    }
    const current = scores.get(key);
    scores.set(key, {
      label: current?.label || label,
      score: Number(current?.score || 0) + score,
    });
  };

  for (const [genre, count] of Object.entries(profile.genrePlays)) {
    addScore(genreScores, genre, Math.log2(Number(count) + 1) * 6, ["other"]);
  }
  for (const [artist, count] of Object.entries(profile.artistPlays)) {
    addScore(artistScores, artist, Math.log2(Number(count) + 1) * 6, [
      "unknown artist",
      "youtube",
      "spotify",
    ]);
  }
  profile.recentGenres.forEach((value, index) => {
    addScore(genreScores, value, Math.max(1, 8 - index * 0.25), ["other"]);
  });
  profile.recentArtists.forEach((value, index) => {
    addScore(artistScores, value, Math.max(1, 8 - index * 0.25), [
      "unknown artist",
      "youtube",
      "spotify",
    ]);
  });
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const plays = Math.max(
      0,
      Number(track?.playCount ?? track?.play_count ?? 0),
    );
    const lastPlayed = Number(
      track?.lastPlayed ?? track?.last_played ?? 0,
    );
    const age = lastPlayed ? nowSeconds - lastPlayed : Number.POSITIVE_INFINITY;
    const score =
      (track?.liked || track?.favourite ? 10 : 0) +
      Math.min(Math.log2(plays + 1) * 4, 24) +
      (age <= 7 * 86400 ? 4 : age <= 30 * 86400 ? 2 : 0);
    addScore(
      genreScores,
      track?.genre || guessGenre(track || {}),
      score,
      ["other"],
    );
    addScore(artistScores, track?.artist, score, [
      "unknown artist",
      "youtube",
      "spotify",
    ]);
  }

  const rank = (scores) =>
    [...scores.values()].sort(
      (left, right) =>
        right.score - left.score || left.label.localeCompare(right.label),
    );
  const genres = rank(genreScores);
  const artists = rank(artistScores);
  const genre = genres[0]?.label || "";
  const artist = artists[0]?.label || "";
  const slug = (value) =>
    value
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) ||
    hashId(value);
  const seeds = [];

  if (artist) {
    seeds.push({
      id: `artist-${slug(artist)}`,
      title: `Around ${artist}`,
      subtitle: `Chosen from your ${artist} listening history.`,
      genre: `From ${artist}`,
      fallbackGenre: genre || "Artist match",
      query: `${artist} similar artists official audio`,
      reason: `Because ${artist} is high in your listening history.`,
    });
    if (!genre) {
      seeds.push({
        id: `near-${slug(artist)}`,
        title: `Just outside ${artist}`,
        subtitle: `A live search for neighboring artists and sounds.`,
        genre: `Near ${artist}`,
        query: `music similar to ${artist} official audio`,
        reason: `Close to ${artist}, based on your listening history.`,
      });
    }
  }
  if (genre) {
    seeds.push({
      id: `genre-${slug(genre)}`,
      title: `More ${genre}`,
      subtitle: `Your ${genre} plays keep this sound close.`,
      genre,
      query: `${genre} songs official audio`,
      reason: `Because you listen to ${genre}.`,
    });
    seeds.push({
      id: `near-${slug(genre)}`,
      title: `Just outside ${genre}`,
      subtitle: `A live search for neighboring sounds, not a fixed genre shelf.`,
      genre: `Near ${genre}`,
      query: `music similar to ${genre} official audio`,
      reason: `Close to ${genre}, based on your listening history.`,
    });
  }

  return {
    basedOn: [genre, artist].filter(Boolean),
    profile,
    seeds: seeds.slice(0, 3),
  };
}

export function buildRecommendationFeed(
  tracks = [],
  rawProfile = {},
  nowSeconds = Date.now() / 1000,
) {
  const { basedOn, seeds } = buildRecommendationSeeds(
    tracks,
    rawProfile,
    nowSeconds,
  );

  if (!seeds.length) {
    return {
      generatedAt: Math.round(nowSeconds * 1000),
      basedOn: [],
      sections: [
        {
          id: "history-start",
          title: "Start",
          subtitle: "",
          genre: "Start",
          tracks: [],
        },
      ],
    };
  }

  return {
    generatedAt: Math.round(nowSeconds * 1000),
    basedOn,
    sections: seeds.map((seed) => ({
      id: seed.id,
      title: seed.title,
      subtitle: seed.subtitle,
      genre: seed.genre,
      query: seed.query,
      reason: seed.reason,
      tracks: [],
    })),
  };
}

function json(res, status, body, extraHeaders = {}) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Length": data.length,
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(data);
}

function serverHome(res) {
  const data = Buffer.from(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Nocturne server</title>
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        background: #0a0c11;
        color: #efe7d4;
        font: 16px/1.5 system-ui, sans-serif;
      }
      main { width: min(100%, 420px); border-top: 2px solid #df7f59; padding-top: 24px; }
      small { color: #a3d6c9; letter-spacing: .16em; }
      h1 { margin: 10px 0 8px; font-size: clamp(32px, 8vw, 52px); line-height: 1; }
      p { margin: 0; color: #9ba7ad; }
    </style>
  </head>
  <body>
    <main>
      <small>NOCTURNE</small>
      <h1>Server ready.</h1>
      <p>Return to the Nocturne app to sign in.</p>
    </main>
  </body>
</html>`);
  res.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Length": data.length,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "Content-Type": "text/html; charset=utf-8",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}

async function body(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(400, "Request body is too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
}

function sessionFor(req) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!match) return null;
  const state = userState();
  const sessionHash = sessionTokenHash(match[1]);
  const session = state.sessions[sessionHash];
  const user = session ? state.users[session.userId] : null;
  if (!session || !user) return null;
  if (Number(session.expiresAt || 0) <= Date.now()) {
    delete state.sessions[sessionHash];
    atomicWrite(USER_STATE_FILE, state);
    return null;
  }
  return { sessionHash, session, user, userId: session.userId };
}

function clientIp(req) {
  return req.socket.remoteAddress || "unknown";
}

function guestCount(value, maximum = 10_000) {
  const number = Math.floor(Number(value || 0));
  return Number.isFinite(number) ? Math.max(0, Math.min(maximum, number)) : 0;
}

function guestTimestamp(value, maximum) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Math.max(0, Math.min(maximum, number)) : 0;
}

function importGuestProfile(user, raw, userId, now = Date.now() / 1000) {
  if (raw === undefined) return;
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw.version !== 1 ||
    !Array.isArray(raw.tracks) ||
    !Array.isArray(raw.playlists) ||
    raw.tracks.length > 500 ||
    raw.playlists.length > 100
  ) {
    throw new HttpError(400, "Guest data is invalid");
  }

  const trackIds = new Map();
  for (const item of raw.tracks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new HttpError(400, "Guest track is invalid");
    }
    const localId = String(item.id || "").trim();
    if (!localId || localId.length > 100 || trackIds.has(localId)) {
      throw new HttpError(400, "Guest track identifier is invalid");
    }

    const metadata = savedTrackMetadata(item);
    const id = savedTrackId(metadata.source_url);
    const existing = user.saved_tracks[id];
    user.saved_tracks[id] = {
      ...metadata,
      added_ts: Math.min(
        Number(existing?.added_ts || guestTimestamp(item.addedAt, now) || now),
        now,
      ),
    };
    trackIds.set(localId, id);

    const current = user.tracks[id] || {};
    const lastPlayed = guestTimestamp(item.lastPlayed, now + 5 * 60);
    const genre = cleanText(item.genre, 40);
    user.tracks[id] = {
      ...current,
      liked: Boolean(current.liked || item.liked),
      play_count: Math.max(
        guestCount(current.play_count),
        guestCount(item.playCount),
      ),
      last_played: Math.max(Number(current.last_played || 0), lastPlayed),
      ...(genre ? { genre } : {}),
    };
  }

  const playlistIds = new Set();
  for (const item of raw.playlists) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new HttpError(400, "Guest playlist is invalid");
    }
    const localId = String(item.id || "").trim();
    const name = playlistName(item.name);
    if (
      !localId ||
      localId.length > 100 ||
      playlistIds.has(localId) ||
      !name ||
      !Array.isArray(item.trackIds) ||
      item.trackIds.length > 500
    ) {
      throw new HttpError(400, "Guest playlist is invalid");
    }
    playlistIds.add(localId);
    const mapped = item.trackIds.map((trackId) => trackIds.get(String(trackId)));
    if (mapped.some((trackId) => !trackId)) {
      throw new HttpError(400, "Guest playlist contains an unknown track");
    }
    const id = `pl_${hashId(`${userId}|${localId}`).slice(0, 10)}`;
    user.playlists[id] = {
      id,
      name,
      created_ts: now,
      track_ids: [...new Set(mapped)],
    };
  }
}

function guestTasteTracks(raw) {
  if (!Array.isArray(raw) || raw.length > 500) {
    throw new HttpError(400, "Guest listening history is invalid");
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new HttpError(400, "Guest listening history is invalid");
    }
    return {
      artist: cleanText(item.artist, 120) || "Unknown artist",
      genre: cleanText(item.genre, 40) || "Other",
      liked: Boolean(item.liked),
      playCount: guestCount(item.playCount),
      lastPlayed: guestTimestamp(item.lastPlayed, Date.now() / 1000 + 5 * 60),
      sourceUrl: String(item.sourceUrl || "").trim().slice(0, 500),
    };
  });
}

async function signup(req, res) {
  const ip = clientIp(req);
  const retry = retryAfter(signupAttempts, ip, 5, 60 * 60 * 1000);
  if (retry) {
    rateLimited(res, retry);
    return;
  }
  recordAttempt(signupAttempts, ip, 60 * 60 * 1000);
  const data = await body(req, 1024 * 1024);
  const username = validateUsername(data.username);
  const name = validateDisplayName(data.displayName);
  const password = validatePassword(data.password);
  if (findUserByUsername(userState(), username)) {
    throw new HttpError(409, "Username is already taken");
  }
  const passwordHash = await hashPassword(password);
  const state = userState();
  if (findUserByUsername(state, username)) {
    throw new HttpError(409, "Username is already taken");
  }
  const userId = randomUUID();
  const user = {
    username,
    name,
    passwordHash,
    createdAt: Date.now(),
    ...emptyListenerData(),
  };
  importGuestProfile(user, data.guest, userId);
  state.users[userId] = user;
  const token = issueSession(state, userId);
  atomicWrite(USER_STATE_FILE, state);
  json(res, 201, {
    token,
    listener: listenerView(user, userId),
  });
}

async function login(req, res) {
  const ip = clientIp(req);
  const ipRetry = retryAfter(loginIpAttempts, ip, 50, 15 * 60 * 1000);
  if (ipRetry) {
    rateLimited(res, ipRetry);
    return;
  }
  recordAttempt(loginIpAttempts, ip, 15 * 60 * 1000);
  const data = await body(req);
  const username = validateUsername(data.username);
  if (
    typeof data.password !== "string" ||
    Buffer.byteLength(data.password, "utf8") > 256
  ) {
    throw new HttpError(400, "Password is invalid");
  }
  const failureKey = `${ip}\u0000${username}`;
  const failureRetry = retryAfter(
    loginFailures,
    failureKey,
    10,
    15 * 60 * 1000,
  );
  if (failureRetry) {
    rateLimited(res, failureRetry);
    return;
  }
  const state = userState();
  const found = findUserByUsername(state, username);
  const valid = await verifyPassword(data.password, found?.[1]?.passwordHash);
  if (!found || !valid) {
    recordAttempt(loginFailures, failureKey, 15 * 60 * 1000);
    throw new HttpError(401, "Invalid username or password");
  }
  loginFailures.delete(failureKey);
  const latest = userState();
  const user = latest.users[found[0]];
  if (!user) throw new HttpError(401, "Invalid username or password");
  const token = issueSession(latest, found[0]);
  atomicWrite(USER_STATE_FILE, latest);
  json(res, 200, {
    token,
    listener: listenerView(user, found[0]),
  });
}

async function claimAccount(req, res, auth) {
  if (auth.user.passwordHash || !auth.session.legacy) {
    throw new HttpError(409, "This account has already been claimed");
  }
  const data = await body(req);
  const username = validateUsername(data.username);
  const name =
    data.displayName === undefined
      ? auth.user.name
      : validateDisplayName(data.displayName);
  const password = validatePassword(data.password);
  const existing = findUserByUsername(userState(), username);
  if (existing && existing[0] !== auth.userId) {
    throw new HttpError(409, "Username is already taken");
  }
  const passwordHash = await hashPassword(password);
  const state = userState();
  const session = state.sessions[auth.sessionHash];
  const user = state.users[auth.userId];
  if (!session || !session.legacy || !user || user.passwordHash) {
    throw new HttpError(401, "Legacy session is no longer valid");
  }
  const latestExisting = findUserByUsername(state, username);
  if (latestExisting && latestExisting[0] !== auth.userId) {
    throw new HttpError(409, "Username is already taken");
  }
  user.username = username;
  user.name = name;
  user.passwordHash = passwordHash;
  for (const [digest, candidate] of Object.entries(state.sessions)) {
    if (candidate.userId === auth.userId) delete state.sessions[digest];
  }
  const token = issueSession(state, auth.userId);
  atomicWrite(USER_STATE_FILE, state);
  json(res, 200, {
    token,
    listener: listenerView(user, auth.userId),
  });
}

function playlistName(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 80);
}

function createPlaylist(name, listenerId) {
  const value = userState();
  const listener = listenerData(value, listenerId);
  const id = `pl_${hashId(`${name}|${randomUUID()}`).slice(0, 10)}`;
  listener.playlists[id] = {
    id,
    name,
    created_ts: Date.now() / 1000,
    track_ids: [],
  };
  atomicWrite(USER_STATE_FILE, value);
  return playlistSummary(listener.playlists[id], id);
}

async function recommendGuestMusic(req, res) {
  const data = await body(req, 512 * 1024);
  const tracks = guestTasteTracks(data.tracks);
  const recent = [...tracks]
    .filter((track) => track.lastPlayed > 0)
    .sort((left, right) => right.lastPlayed - left.lastPlayed)
    .slice(0, 40);
  const profile = normalizeRecommendationProfile({
    recentSourceUrls: recent.map((track) => track.sourceUrl).filter(Boolean),
    recentArtists: recent.map((track) => track.artist),
    recentGenres: recent.map((track) => track.genre),
  });
  json(res, 200, buildRecommendationFeed(tracks, profile));
}

async function route(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  const browserOrigin = applyCors(req, res);

  if (req.method === "OPTIONS") {
    if (req.headers.origin && !browserOrigin) {
      res.writeHead(403, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    res.writeHead(204, {
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, HEAD, OPTIONS",
    });
    res.end();
    return;
  }

  if (pathname === "/" && req.method === "GET") {
    serverHome(res);
    return;
  }

  if (pathname === "/health" && req.method === "GET") {
    json(res, 200, {
      ok: true,
      service: "user-data",
    });
    return;
  }

  if (pathname === "/api/auth/signup" && req.method === "POST") {
    await signup(req, res);
    return;
  }

  if (pathname === "/api/auth/login" && req.method === "POST") {
    await login(req, res);
    return;
  }

  if (pathname === "/api/guest/recommendations" && req.method === "POST") {
    await recommendGuestMusic(req, res);
    return;
  }

  const auth = sessionFor(req);
  if (!auth) {
    json(res, 401, { error: "Invalid or expired session" });
    return;
  }
  const listener = { ...auth.user, id: auth.userId };

  if (pathname === "/api/auth/logout" && req.method === "POST") {
    const state = userState();
    delete state.sessions[auth.sessionHash];
    atomicWrite(USER_STATE_FILE, state);
    res.writeHead(204, {
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }

  if (pathname === "/api/auth/claim" && req.method === "POST") {
    await claimAccount(req, res, auth);
    return;
  }

  if (pathname === "/api/me" && req.method === "GET") {
    json(res, 200, {
      listener: listenerView(auth.user, auth.userId),
    });
    return;
  }

  if (auth.session.legacy || !auth.user.passwordHash) {
    json(res, 403, { error: "Claim this legacy account before continuing" });
    return;
  }

  if (pathname === "/api/tracks" && req.method === "GET") {
    json(res, 200, {
      tracks: allTracks(url.searchParams.get("q") || "", listener.id),
    });
    return;
  }

  if (pathname === "/api/library" && req.method === "POST") {
    const metadata = savedTrackMetadata(await body(req));
    const state = userState();
    const personal = listenerData(state, listener.id);
    const id = savedTrackId(metadata.source_url);
    const existing = personal.saved_tracks[id];
    personal.saved_tracks[id] = {
      ...metadata,
      added_ts: Number(existing?.added_ts || Date.now() / 1000),
    };
    atomicWrite(USER_STATE_FILE, state);
    json(res, existing ? 200 : 201, {
      track: mapSavedTrack(
        personal.saved_tracks[id],
        id,
        personal.tracks[id],
      ),
    });
    return;
  }

  const savedLibrary = /^\/api\/library\/(saved_[a-f0-9]{24})$/.exec(pathname);
  if (savedLibrary && req.method === "DELETE") {
    const state = userState();
    const personal = listenerData(state, listener.id);
    if (!personal.saved_tracks[savedLibrary[1]]) {
      json(res, 404, { error: "Saved track not found" });
      return;
    }
    delete personal.saved_tracks[savedLibrary[1]];
    delete personal.tracks[savedLibrary[1]];
    for (const playlist of Object.values(personal.playlists)) {
      playlist.track_ids = (playlist.track_ids || []).filter(
        (id) => id !== savedLibrary[1],
      );
    }
    atomicWrite(USER_STATE_FILE, state);
    json(res, 200, { ok: true });
    return;
  }

  const track = /^\/api\/tracks\/([a-zA-Z0-9_-]+)$/.exec(pathname);
  if (track && req.method === "PATCH") {
    const changes = await body(req);
    const genre =
      typeof changes.genre === "string"
        ? changes.genre.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 40)
        : null;
    const updated = updateListenerTrack(listener.id, track[1], {
      ...(typeof changes.liked === "boolean"
        ? { liked: changes.liked }
        : {}),
      ...(genre ? { genre } : {}),
    });
    json(res, updated ? 200 : 404, updated ? { track: updated } : { error: "Track not found" });
    return;
  }

  const play = /^\/api\/tracks\/([a-zA-Z0-9_-]+)\/play$/.exec(pathname);
  if (play && req.method === "POST") {
    const data = await body(req);
    const state = userState();
    const personal = listenerData(state, listener.id);
    const current = personal.tracks[play[1]] || {};
    const raw = personal.saved_tracks[play[1]];
    let played;
    if (raw) {
      personal.tracks[play[1]] = {
        ...current,
        play_count: Number(current.play_count || 0) + 1,
        last_played: Date.now() / 1000,
      };
      played = mapSavedTrack(raw, play[1], personal.tracks[play[1]]);
    } else {
      const metadata = savedTrackMetadata(data);
      if (savedTrackId(metadata.source_url) !== play[1]) {
        json(res, 404, { error: "Track not found" });
        return;
      }
      personal.saved_tracks[play[1]] = {
        ...metadata,
        added_ts: Date.now() / 1000,
      };
      personal.tracks[play[1]] = {
        ...current,
        play_count: Number(current.play_count || 0) + 1,
        last_played: Date.now() / 1000,
      };
      played = mapSavedTrack(
        personal.saved_tracks[play[1]],
        play[1],
        personal.tracks[play[1]],
      );
    }
    personal.recommendations = nextRecommendationProfile(
      personal.recommendations,
      played,
    );
    atomicWrite(USER_STATE_FILE, state);
    json(res, 200, { ok: true });
    return;
  }

  if (
    pathname === "/api/recommendations" &&
    ["GET", "POST"].includes(req.method)
  ) {
    const data = req.method === "POST" ? await body(req) : {};
    if (data.profile) {
      updateRecommendationProfile(listener.id, data.profile);
    }
    const state = userState();
    const profile = listenerData(state, listener.id).recommendations;
    json(res, 200, buildRecommendationFeed(allTracks("", listener.id), profile));
    return;
  }

  if (pathname === "/api/playlists" && req.method === "GET") {
    const value = userState();
    const personal = listenerData(value, listener.id);
    const list = Object.entries(personal.playlists)
      .map(([id, item]) => playlistSummary(item, id))
      .sort((a, b) => a.name.localeCompare(b.name));
    json(res, 200, { playlists: list });
    return;
  }

  if (pathname === "/api/playlists" && req.method === "POST") {
    const data = await body(req);
    const name = playlistName(data.name);
    if (!name) {
      json(res, 400, { error: "Playlist name is required" });
      return;
    }
    json(res, 201, { playlist: createPlaylist(name, listener.id) });
    return;
  }

  const playlistTracks = /^\/api\/playlists\/(pl_[a-zA-Z0-9_-]+)\/tracks$/.exec(pathname);
  if (playlistTracks && req.method === "GET") {
    const value = userState();
    const personal = listenerData(value, listener.id);
    const item = personal.playlists[playlistTracks[1]];
    if (!item) {
      json(res, 404, { error: "Playlist not found" });
      return;
    }
    const tracks = (item.track_ids || [])
      .map((id) => personalTrack(value, listener.id, id))
      .filter(Boolean);
    json(res, 200, { tracks });
    return;
  }

  if (playlistTracks && req.method === "POST") {
    const data = await body(req);
    const trackId = String(data.trackId || "");
    const value = userState();
    const personal = listenerData(value, listener.id);
    const item = personal.playlists[playlistTracks[1]];
    if (
      !item ||
      !personal.saved_tracks[trackId]
    ) {
      json(res, 404, { error: "Playlist or track not found" });
      return;
    }
    item.track_ids ||= [];
    if (!item.track_ids.includes(trackId)) item.track_ids.push(trackId);
    atomicWrite(USER_STATE_FILE, value);
    json(res, 200, { ok: true });
    return;
  }

  const removeTrack =
    /^\/api\/playlists\/(pl_[a-zA-Z0-9_-]+)\/tracks\/([a-zA-Z0-9_-]+)$/.exec(pathname);
  if (removeTrack && req.method === "DELETE") {
    const value = userState();
    const personal = listenerData(value, listener.id);
    const item = personal.playlists[removeTrack[1]];
    if (!item) {
      json(res, 404, { error: "Playlist not found" });
      return;
    }
    item.track_ids = (item.track_ids || []).filter((id) => id !== removeTrack[2]);
    atomicWrite(USER_STATE_FILE, value);
    json(res, 200, { ok: true });
    return;
  }

  const playlist = /^\/api\/playlists\/(pl_[a-zA-Z0-9_-]+)$/.exec(pathname);
  if (playlist && req.method === "PATCH") {
    const data = await body(req);
    const name = playlistName(data.name);
    if (!name) {
      json(res, 400, { error: "Playlist name is required" });
      return;
    }
    const value = userState();
    const personal = listenerData(value, listener.id);
    const item = personal.playlists[playlist[1]];
    if (!item) {
      json(res, 404, { error: "Playlist not found" });
      return;
    }
    item.name = name;
    atomicWrite(USER_STATE_FILE, value);
    json(res, 200, { playlist: playlistSummary(item, playlist[1]) });
    return;
  }

  if (playlist && req.method === "DELETE") {
    const value = userState();
    const personal = listenerData(value, listener.id);
    if (!personal.playlists[playlist[1]]) {
      json(res, 404, { error: "Playlist not found" });
      return;
    }
    delete personal.playlists[playlist[1]];
    atomicWrite(USER_STATE_FILE, value);
    json(res, 200, { ok: true });
    return;
  }

  json(res, 404, { error: "Not found" });
}

export const server = createServer((req, res) => {
  route(req, res).catch((error) => {
    if (error?.name === "AbortError" && (req.aborted || res.destroyed)) return;
    if (!res.headersSent) {
      if (error instanceof HttpError) {
        json(res, error.status, { error: error.message });
      } else {
        console.error(error);
        json(res, 500, { error: "Unexpected server error" });
      }
    } else {
      console.error(error);
      res.destroy();
    }
  });
});

if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const accountCount = Object.keys(userState().users).length;
  server.listen(PORT, HOST, () => {
    console.log(`Nocturne data server is listening on http://${HOST}:${PORT}`);
    console.log(`Listener state: ${USER_STATE_FILE}`);
    console.log(`Accounts: ${accountCount}`);
  });
}
