import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const origins = new Set(
  String(process.env.NOCTURNE_ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const attempts = new Map();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const clean = (value, max) => String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
const usernameOf = (value) => typeof value === "string" ? value.trim().toLowerCase() : "";
const sessionDigest = (token) => createHash("sha256").update(token).digest("hex");
const trackId = (sourceUrl) => `saved_${createHash("sha256").update(sourceUrl).digest("hex").slice(0, 24)}`;
const now = () => new Date().toISOString();
const unix = (value) => {
  const date = new Date(value || 0).getTime();
  return Number.isFinite(date) ? Math.floor(date / 1000) : 0;
};

function limit(req, key, maximum, windowMs) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
  const name = `${key}\u0000${ip}`;
  const nowMs = Date.now();
  const entries = (attempts.get(name) || []).filter((time) => time > nowMs - windowMs);
  if (entries.length >= maximum) throw new HttpError(429, "Try again later");
  entries.push(nowMs);
  attempts.set(name, entries);
}

function validateUsername(value) {
  const username = usernameOf(value);
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) {
    throw new HttpError(400, "Username must be 3-32 lowercase letters, numbers, dots, dashes, or underscores");
  }
  return username;
}

function validatePassword(value) {
  if (typeof value !== "string" || value.length < 12 || Buffer.byteLength(value, "utf8") > 256) {
    throw new HttpError(400, "Password must be at least 12 characters and at most 256 bytes");
  }
  return value;
}

function sourceUrl(value) {
  if (typeof value !== "string" || value.length > 500) throw new HttpError(400, "A public YouTube or Spotify source URL is required");
  try {
    const url = new URL(value);
    const youtube = url.hostname === "youtu.be"
      ? url.pathname.slice(1)
      : url.hostname.endsWith("youtube.com") ? url.searchParams.get("v") || "" : "";
    const spotify = url.hostname === "open.spotify.com" ? /^\/track\/([A-Za-z0-9]+)\/?$/.exec(url.pathname)?.[1] || "" : "";
    if (url.protocol !== "https:" || url.username || url.password || (!youtube && !spotify)) throw new Error();
    return youtube ? `https://www.youtube.com/watch?v=${encodeURIComponent(youtube)}` : `https://open.spotify.com/track/${encodeURIComponent(spotify)}`;
  } catch {
    throw new HttpError(400, "A public YouTube or Spotify source URL is required");
  }
}

function artwork(value) {
  if (value === undefined || value === "") return "";
  try {
    const url = new URL(String(value));
    const hosts = new Set(["i.ytimg.com", "img.youtube.com", "i.scdn.co", "image-cdn-ak.spotifycdn.com", "mosaic.scdn.co"]);
    if (url.protocol !== "https:" || url.username || url.password || !hosts.has(url.hostname)) throw new Error();
    url.hash = "";
    return url.toString();
  } catch {
    throw new HttpError(400, "Artwork URL must be a public HTTPS URL");
  }
}

function metadata(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "Track metadata is required");
  for (const forbidden of ["streamUrl", "downloadUrl", "embedUrl", "localPath", "audio"]) {
    if (forbidden in raw) throw new HttpError(400, "Audio and stream locations cannot be saved");
  }
  const title = clean(raw.title, 160);
  const artist = clean(raw.artist, 120);
  const duration = Math.floor(Number(raw.duration || 0));
  if (!title || !artist || !Number.isFinite(duration) || duration < 0 || duration > 86400) throw new HttpError(400, "Track metadata is invalid");
  return { title, artist, source_url: sourceUrl(raw.sourceUrl), artwork_url: artwork(raw.artworkUrl), duration_seconds: duration, genre: clean(raw.genre, 40) || "Other" };
}

async function passwordHash(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32, SCRYPT);
  return { algorithm: "scrypt", n: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64url"), hash: Buffer.from(hash).toString("base64url") };
}

async function passwordMatches(password, record) {
  let salt = Buffer.alloc(16);
  let expected = Buffer.alloc(32);
  const valid = record?.algorithm === "scrypt" && record?.n === SCRYPT.N && record?.r === SCRYPT.r && record?.p === SCRYPT.p;
  try { if (valid) { salt = Buffer.from(record.salt, "base64url"); expected = Buffer.from(record.hash, "base64url"); } } catch {}
  const actual = Buffer.from(await scrypt(password, salt, 32, SCRYPT));
  return Boolean(valid && salt.length === 16 && expected.length === actual.length && timingSafeEqual(expected, actual));
}

function profile(raw = {}) {
  const counts = (value, max) => Object.fromEntries(Object.entries(value && typeof value === "object" && !Array.isArray(value) ? value : {})
    .map(([key, count]) => [clean(key, max), Math.min(10_000, Math.floor(Number(count)))])
    .filter(([key, count]) => key && Number.isFinite(count) && count > 0)
    .slice(-max));
  const labels = (value, max, limit) => [...new Set(Array.isArray(value) ? value.map((item) => clean(item, max)).filter(Boolean) : [])].slice(0, limit);
  return {
    genrePlays: counts(raw.genrePlays, 30), artistPlays: counts(raw.artistPlays, 100),
    recentSourceUrls: [...new Set(Array.isArray(raw.recentSourceUrls) ? raw.recentSourceUrls.filter((item) => typeof item === "string" && /^https:\/\//.test(item)).map((item) => item.slice(0, 500)) : [])].slice(0, 40),
    recentArtists: labels(raw.recentArtists, 120, 40), recentGenres: labels(raw.recentGenres, 40, 40),
  };
}

function nextProfile(current, track) {
  const value = profile(current);
  const genre = clean(track.genre, 40) || "Other";
  const artist = clean(track.artist, 120) || "Unknown artist";
  return profile({
    genrePlays: { ...value.genrePlays, [genre]: Number(value.genrePlays[genre] || 0) + 1 },
    artistPlays: { ...value.artistPlays, [artist]: Number(value.artistPlays[artist] || 0) + 1 },
    recentSourceUrls: [track.sourceUrl, ...value.recentSourceUrls.filter((item) => item !== track.sourceUrl)],
    recentArtists: [artist, ...value.recentArtists.filter((item) => item !== artist)],
    recentGenres: [genre, ...value.recentGenres.filter((item) => item !== genre)],
  });
}

function recommendations(tracks, stored) {
  const value = profile(stored);
  const score = (items, label, points) => { if (!label || label.toLowerCase() === "other") return; const key = label.toLowerCase(); const old = items.get(key); items.set(key, { label: old?.label || label, points: (old?.points || 0) + points }); };
  const genres = new Map(); const artists = new Map();
  Object.entries(value.genrePlays).forEach(([label, count]) => score(genres, label, Math.log2(count + 1) * 6));
  Object.entries(value.artistPlays).forEach(([label, count]) => score(artists, label, Math.log2(count + 1) * 6));
  tracks.forEach((track) => { const points = (track.liked ? 10 : 0) + Math.min(Math.log2(track.playCount + 1) * 4, 24); score(genres, track.genre, points); score(artists, track.artist, points); });
  const best = (items) => [...items.values()].sort((a,b) => b.points - a.points)[0]?.label || "";
  const genre = best(genres); const artist = best(artists);
  const sections = [];
  if (artist) sections.push({ id: `artist-${artist.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,40)}`, title: `Around ${artist}`, subtitle: "From your history.", genre: `From ${artist}`, query: `${artist} similar artists official audio`, reason: `Because you listen to ${artist}.`, tracks: [] });
  if (genre) {
    sections.push({ id: `genre-${genre.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,40)}`, title: `More ${genre}`, subtitle: "From your history.", genre, query: `${genre} songs official audio`, reason: `Because you listen to ${genre}.`, tracks: [] });
    sections.push({ id: `near-${genre.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,40)}`, title: `Nearby ${genre}`, subtitle: "A close sound.", genre: `Near ${genre}`, query: `music similar to ${genre} official audio`, reason: `Close to ${genre}.`, tracks: [] });
  }
  return { generatedAt: Date.now(), basedOn: [genre, artist].filter(Boolean), sections: sections.slice(0, 3) };
}

function mapTrack(row) {
  return { id: row.id, title: row.title, artist: row.artist, source: row.source_url.includes("spotify.com") ? "spotify" : "youtube", sourceUrl: row.source_url, duration: Number(row.duration_seconds), addedAt: unix(row.added_at), liked: Boolean(row.liked), playCount: Number(row.play_count), lastPlayed: unix(row.last_played_at), downloaded: false, artworkUrl: row.artwork_url, streamUrl: "", downloadUrl: "", genre: row.genre, bitrateKbps: 0, fileExtension: "", onlineOnly: true, embedUrl: "", fallbackEmbedUrl: "" };
}

function json(res, status, value) {
  res.status(status).setHeader("Cache-Control", "no-store").setHeader("X-Content-Type-Options", "nosniff").json(value);
}

function applyCors(req, res) {
  const origin = String(req.headers.origin || "");
  if (origin && origins.has(origin)) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); return true; }
  return !origin;
}

async function readBody(req) {
  return typeof req.body === "object" && req.body ? req.body : {};
}

async function db(table, method = "GET", query = "", body, extra = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new HttpError(503, "The account data server is not configured");
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${table}${query ? `?${query}` : ""}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation", ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = await response.json().catch(() => []);
  if (!response.ok) throw new HttpError(response.status === 409 ? 409 : 500, "Account data is unavailable");
  return value;
}

async function one(table, query) { return (await db(table, "GET", `${query}&limit=1`))[0] || null; }

async function userFor(req) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization || "")?.[1];
  if (!token) return null;
  const digest = sessionDigest(token);
  const session = await one("nocturne_sessions", `token_digest=eq.${digest}&select=token_digest,user_id,expires_at`);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) { await db("nocturne_sessions", "DELETE", `token_digest=eq.${digest}`); return null; }
  const user = await one("nocturne_users", `id=eq.${session.user_id}&select=id,username,display_name,password_hash`);
  return user ? { user, digest } : null;
}

async function issueSession(userId) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db("nocturne_sessions", "POST", "", { token_digest: sessionDigest(token), user_id: userId, expires_at: expiresAt });
  const sessions = await db("nocturne_sessions", "GET", `user_id=eq.${userId}&select=token_digest&order=created_at.desc`);
  await Promise.all(sessions.slice(10).map((session) => db("nocturne_sessions", "DELETE", `token_digest=eq.${session.token_digest}`)));
  return token;
}

const listener = (user) => ({ id: user.id, username: user.username, name: user.display_name, needsPassword: false });

async function trackRows(userId, query = "") {
  const parts = [`user_id=eq.${userId}`, "select=*", "order=added_at.desc"];
  if (query) parts.push(`or=(title.ilike.*${encodeURIComponent(query)}*,artist.ilike.*${encodeURIComponent(query)}*)`);
  return (await db("nocturne_tracks", "GET", parts.join("&"))).map(mapTrack);
}

async function profileFor(userId) {
  const row = await one("nocturne_recommendation_profiles", `user_id=eq.${userId}&select=*`);
  return profile(row ? { genrePlays: row.genre_plays, artistPlays: row.artist_plays, recentSourceUrls: row.recent_source_urls, recentArtists: row.recent_artists, recentGenres: row.recent_genres } : {});
}

async function saveProfile(userId, value) {
  const item = profile(value);
  await db("nocturne_recommendation_profiles", "POST", "on_conflict=user_id", { user_id: userId, genre_plays: item.genrePlays, artist_plays: item.artistPlays, recent_source_urls: item.recentSourceUrls, recent_artists: item.recentArtists, recent_genres: item.recentGenres, updated_at: now() }, { Prefer: "resolution=merge-duplicates,return=representation" });
}

async function playlistList(userId) {
  const rows = await db("nocturne_playlists", "GET", `user_id=eq.${userId}&select=*&order=name.asc`);
  return Promise.all(rows.map(async (row) => ({ id: row.id, name: row.name, count: (await db("nocturne_playlist_tracks", "GET", `playlist_id=eq.${row.id}&select=track_id`)).length, trackIds: (await db("nocturne_playlist_tracks", "GET", `playlist_id=eq.${row.id}&select=track_id&order=position.asc`)).map((item) => item.track_id) })));
}

async function importGuest(userId, raw) {
  if (raw === undefined) return;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.tracks) || !Array.isArray(raw.playlists) || raw.tracks.length > 500 || raw.playlists.length > 100) throw new HttpError(400, "Guest data is invalid");
  const ids = new Map();
  for (const item of raw.tracks) {
    const localId = clean(item?.id, 100);
    if (!localId || ids.has(localId)) throw new HttpError(400, "Guest track is invalid");
    const value = metadata(item); const id = trackId(value.source_url); ids.set(localId, id);
    await db("nocturne_tracks", "POST", "on_conflict=user_id,id", { user_id: userId, id, ...value, liked: Boolean(item.liked), play_count: Math.min(10_000, Math.max(0, Math.floor(Number(item.playCount || 0)))), last_played_at: Number(item.lastPlayed) > 0 ? new Date(Number(item.lastPlayed) * 1000).toISOString() : null, added_at: Number(item.addedAt) > 0 ? new Date(Number(item.addedAt) * 1000).toISOString() : now() }, { Prefer: "resolution=merge-duplicates,return=representation" });
  }
  for (const item of raw.playlists) {
    const localId = clean(item?.id, 100); const name = clean(item?.name, 80);
    if (!localId || !name || !Array.isArray(item.trackIds) || item.trackIds.length > 500) throw new HttpError(400, "Guest playlist is invalid");
    const id = `pl_${createHash("sha1").update(`${userId}|${localId}`).digest("hex").slice(0, 10)}`;
    await db("nocturne_playlists", "POST", "on_conflict=id", { id, user_id: userId, name }, { Prefer: "resolution=merge-duplicates,return=representation" });
    for (const [position, localTrackId] of [...new Set(item.trackIds.map(String))].entries()) { const idForTrack = ids.get(localTrackId); if (!idForTrack) throw new HttpError(400, "Guest playlist contains an unknown track"); await db("nocturne_playlist_tracks", "POST", "on_conflict=playlist_id,track_id", { playlist_id: id, track_id: idForTrack, position }, { Prefer: "resolution=merge-duplicates,return=representation" }); }
  }
}

export default async function handler(req, res) {
  try {
    const originAllowed = applyCors(req, res);
    if (req.method === "OPTIONS") return originAllowed ? res.status(204).setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type").setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS").end() : res.status(403).end();
    if (req.headers.origin && !originAllowed) throw new HttpError(403, "Origin is not allowed");
    const path = req.url.split("?")[0]; const query = new URL(req.url, "https://nocturne.invalid").searchParams;
    if (path === "/" || path === "/health") return json(res, 200, { ok: true, service: "user-data" });
    const body = await readBody(req);
    if (path === "/api/guest/recommendations" && req.method === "POST") { limit(req, "guest-recommendations", 30, 10 * 60 * 1000); return json(res, 200, recommendations((body.tracks || []).map((track) => ({ ...track, playCount: Number(track.playCount || 0) })), {})); }
    if (path === "/api/auth/signup" && req.method === "POST") {
      limit(req, "signup", 5, 60 * 60 * 1000);
      const username = validateUsername(body.username); const displayName = clean(body.displayName, 40); const password = validatePassword(body.password); if (!displayName) throw new HttpError(400, "Display name is required");
      if (await one("nocturne_users", `username=eq.${username}&select=id`)) throw new HttpError(409, "Username is already taken");
      const row = (await db("nocturne_users", "POST", "", { username, display_name: displayName, password_hash: await passwordHash(password) }))[0];
      try { await importGuest(row.id, body.guest); } catch (error) { await db("nocturne_users", "DELETE", `id=eq.${row.id}`); throw error; }
      const token = await issueSession(row.id); return json(res, 201, { token, listener: listener(row) });
    }
    if (path === "/api/auth/login" && req.method === "POST") {
      limit(req, `login:${usernameOf(body.username)}`, 10, 15 * 60 * 1000);
      const username = validateUsername(body.username); const user = await one("nocturne_users", `username=eq.${username}&select=*`);
      if (!user || !(await passwordMatches(String(body.password || ""), user.password_hash))) throw new HttpError(401, "Invalid username or password");
      return json(res, 200, { token: await issueSession(user.id), listener: listener(user) });
    }
    const auth = await userFor(req); if (!auth) throw new HttpError(401, "Invalid or expired session"); const userId = auth.user.id;
    if (path === "/api/auth/logout" && req.method === "POST") { await db("nocturne_sessions", "DELETE", `token_digest=eq.${auth.digest}`); return res.status(204).end(); }
    if (path === "/api/me" && req.method === "GET") return json(res, 200, { listener: listener(auth.user) });
    if (path === "/api/tracks" && req.method === "GET") return json(res, 200, { tracks: await trackRows(userId, query.get("q") || "") });
    if (path === "/api/library" && req.method === "POST") { const value = metadata(body); const id = trackId(value.source_url); const row = (await db("nocturne_tracks", "POST", "on_conflict=user_id,id", { user_id: userId, id, ...value }, { Prefer: "resolution=merge-duplicates,return=representation" }))[0]; return json(res, 201, { track: mapTrack(row) }); }
    const libraryId = /^\/api\/library\/(saved_[a-f0-9]{24})$/.exec(path);
    if (libraryId && req.method === "DELETE") { await db("nocturne_tracks", "DELETE", `user_id=eq.${userId}&id=eq.${libraryId[1]}`); const lists = await db("nocturne_playlists", "GET", `user_id=eq.${userId}&select=id`); await Promise.all(lists.map((list) => db("nocturne_playlist_tracks", "DELETE", `playlist_id=eq.${list.id}&track_id=eq.${libraryId[1]}`))); return json(res, 200, { ok: true }); }
    const track = /^\/api\/tracks\/(saved_[a-f0-9]{24})$/.exec(path);
    if (track && req.method === "PATCH") { const patch = {}; if (typeof body.liked === "boolean") patch.liked = body.liked; if (body.genre !== undefined) { patch.genre = clean(body.genre, 40); if (!patch.genre) throw new HttpError(400, "Genre is required"); } const row = (await db("nocturne_tracks", "PATCH", `user_id=eq.${userId}&id=eq.${track[1]}`, patch))[0]; if (!row) throw new HttpError(404, "Track not found"); return json(res, 200, { track: mapTrack(row) }); }
    const played = /^\/api\/tracks\/(saved_[a-f0-9]{24})\/play$/.exec(path);
    if (played && req.method === "POST") { let row = await one("nocturne_tracks", `user_id=eq.${userId}&id=eq.${played[1]}&select=*`); if (!row) { const value = metadata(body); if (trackId(value.source_url) !== played[1]) throw new HttpError(404, "Track not found"); row = (await db("nocturne_tracks", "POST", "", { user_id: userId, id: played[1], ...value }))[0]; } row = (await db("nocturne_tracks", "PATCH", `user_id=eq.${userId}&id=eq.${played[1]}`, { play_count: Number(row.play_count || 0) + 1, last_played_at: now() }))[0]; await saveProfile(userId, nextProfile(await profileFor(userId), mapTrack(row))); return json(res, 200, { ok: true }); }
    if (path === "/api/recommendations" && ["GET", "POST"].includes(req.method)) { if (body.profile) await saveProfile(userId, body.profile); return json(res, 200, recommendations(await trackRows(userId), await profileFor(userId))); }
    if (path === "/api/playlists" && req.method === "GET") return json(res, 200, { playlists: await playlistList(userId) });
    if (path === "/api/playlists" && req.method === "POST") { const name = clean(body.name, 80); if (!name) throw new HttpError(400, "Playlist name is required"); const row = (await db("nocturne_playlists", "POST", "", { id: `pl_${randomBytes(8).toString("hex")}`, user_id: userId, name }))[0]; return json(res, 201, { playlist: { id: row.id, name: row.name, count: 0, trackIds: [] } }); }
    const playlistTracks = /^\/api\/playlists\/(pl_[A-Za-z0-9_-]+)\/tracks$/.exec(path);
    const playlist = /^\/api\/playlists\/(pl_[A-Za-z0-9_-]+)$/.exec(path);
    const ownPlaylist = async (id) => { const value = await one("nocturne_playlists", `id=eq.${id}&user_id=eq.${userId}&select=*`); if (!value) throw new HttpError(404, "Playlist not found"); return value; };
    if (playlistTracks && req.method === "GET") { await ownPlaylist(playlistTracks[1]); const entries = await db("nocturne_playlist_tracks", "GET", `playlist_id=eq.${playlistTracks[1]}&select=track_id&order=position.asc`); const all = await trackRows(userId); const map = new Map(all.map((item) => [item.id, item])); return json(res, 200, { tracks: entries.map((entry) => map.get(entry.track_id)).filter(Boolean) }); }
    if (playlistTracks && req.method === "POST") { await ownPlaylist(playlistTracks[1]); const id = clean(body.trackId, 40); if (!await one("nocturne_tracks", `user_id=eq.${userId}&id=eq.${id}&select=id`)) throw new HttpError(404, "Track not found"); const existing = await one("nocturne_playlist_tracks", `playlist_id=eq.${playlistTracks[1]}&track_id=eq.${id}&select=track_id`); if (!existing) { const last = (await db("nocturne_playlist_tracks", "GET", `playlist_id=eq.${playlistTracks[1]}&select=position&order=position.desc&limit=1`))[0]; await db("nocturne_playlist_tracks", "POST", "", { playlist_id: playlistTracks[1], track_id: id, position: Number(last?.position ?? -1) + 1 }); } return json(res, 200, { ok: true }); }
    const removeTrack = /^\/api\/playlists\/(pl_[A-Za-z0-9_-]+)\/tracks\/(saved_[a-f0-9]{24})$/.exec(path);
    if (removeTrack && req.method === "DELETE") { await ownPlaylist(removeTrack[1]); await db("nocturne_playlist_tracks", "DELETE", `playlist_id=eq.${removeTrack[1]}&track_id=eq.${removeTrack[2]}`); return json(res, 200, { ok: true }); }
    if (playlist && req.method === "PATCH") { const name = clean(body.name, 80); if (!name) throw new HttpError(400, "Playlist name is required"); const row = (await db("nocturne_playlists", "PATCH", `id=eq.${playlist[1]}&user_id=eq.${userId}`, { name }))[0]; if (!row) throw new HttpError(404, "Playlist not found"); const entries = await db("nocturne_playlist_tracks", "GET", `playlist_id=eq.${row.id}&select=track_id&order=position.asc`); return json(res, 200, { playlist: { id: row.id, name: row.name, count: entries.length, trackIds: entries.map((item) => item.track_id) } }); }
    if (playlist && req.method === "DELETE") { await ownPlaylist(playlist[1]); await db("nocturne_playlists", "DELETE", `id=eq.${playlist[1]}&user_id=eq.${userId}`); return json(res, 200, { ok: true }); }
    throw new HttpError(404, "Not found");
  } catch (error) { return json(res, error instanceof HttpError ? error.status : 500, { error: error instanceof HttpError ? error.message : "Unexpected server error" }); }
}
