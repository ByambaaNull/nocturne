import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const fixtureDir = mkdtempSync(path.join(tmpdir(), "nocturne-test-"));
const musicDir = path.join(fixtureDir, "music");
const libraryFile = path.join(fixtureDir, "music_library.json");
const playlistsFile = path.join(fixtureDir, "playlists.json");
const userStateFile = path.join(fixtureDir, "user_state.json");
const audioFile = path.join(musicDir, "shared-track.mp3");
const ownerToken = "owner-test-token-0123456789abcdef";
const friendToken = "friend-test-token-0123456789abcdef";
const audioBytes = Buffer.from(
  Array.from({ length: 4096 }, (_, index) => index % 251),
);

mkdirSync(musicDir, { recursive: true });
writeFileSync(audioFile, audioBytes);
writeFileSync(
  libraryFile,
  JSON.stringify(
    {
      tracks: {
        shared_track: {
          id: "shared_track",
          title: "Shared Track",
          artist: "Fixture Artist",
          source: "youtube",
          source_url: "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
          local_path: audioFile,
          duration: 4,
          added_ts: 1_700_000_000,
          liked: true,
          favourite: true,
          play_count: 7,
          last_played: 1_700_000_100,
          bitrate_kbps: 128,
          genre: "Rock",
        },
        second_track: {
          id: "second_track",
          title: "Second Track",
          artist: "Second Artist",
          source: "local",
          source_url: "",
          local_path: "",
          duration: 12,
          added_ts: 1_699_999_000,
          liked: false,
          play_count: 0,
          last_played: 0,
          genre: "Electronic",
        },
      },
    },
    null,
    2,
  ),
);
writeFileSync(
  playlistsFile,
  JSON.stringify(
    {
      playlists: {
        pl_legacy: {
          id: "pl_legacy",
          name: "Legacy owner set",
          created_ts: 1_700_000_200,
          track_ids: ["shared_track"],
        },
      },
    },
    null,
    2,
  ),
);
writeFileSync(
  userStateFile,
  JSON.stringify(
    {
      version: 1,
      users: {
        owner: {
          tracks: {
            shared_track: {
              liked: true,
              play_count: 7,
              last_played: 1_700_000_100,
              genre: "Rock",
            },
          },
          playlists: {
            pl_legacy: {
              id: "pl_legacy",
              name: "Legacy owner set",
              created_ts: 1_700_000_200,
              track_ids: ["shared_track"],
            },
          },
          recommendations: {
            genrePlays: {},
            artistPlays: {},
            recentSourceUrls: [],
          },
        },
        friend: {
          tracks: {},
          playlists: {},
          recommendations: {
            genrePlays: {},
            artistPlays: {},
            recentSourceUrls: [],
          },
        },
      },
    },
    null,
    2,
  ),
);

process.env.MUSIC_LIBRARY_FILE = libraryFile;
process.env.MUSIC_PLAYLISTS_FILE = playlistsFile;
process.env.MUSIC_USER_STATE_FILE = userStateFile;
process.env.MUSIC_DIR = musicDir;
process.env.MUSIC_TOKEN = ownerToken;
process.env.MUSIC_OWNER_NAME = "Aka";
process.env.MUSIC_USERS_JSON = JSON.stringify({
  friend: { name: "Mira", token: friendToken },
});
process.env.YTDLP_PYTHON = process.execPath;
process.env.MUSIC_STREAM_IDLE_TIMEOUT_MS = "1000";

const serverModule = await import("./server.mjs");
const {
  artworkUrl,
  buildRecommendationFeed,
  buildRecommendationSeeds,
  guessGenre,
  isLikelyMusicResult,
  isMusicSearchEntry,
  normalizeRecommendationProfile,
  hashPassword,
  migrateUserStateV1,
  normalizeUsername,
  parseListenerAccounts,
  parseRange,
  registerOnlineStream,
  run,
  selectOnlineFormat,
  verifyPassword,
  writeRotatingBackup,
} = serverModule;
let activeServer = serverModule.server;

const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
};

const close = (server) =>
  new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((error) => (error ? reject(error) : resolve()));
  });

const api = async (base, token, pathname, init = {}) => {
  const response = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const value = await response.json().catch(() => ({}));
  return { response, value };
};

test.after(async () => {
  await close(activeServer);
  rmSync(fixtureDir, { force: true, recursive: true });
});

test("parseRange supports seek and suffix requests", () => {
  assert.deepEqual(parseRange("bytes=100-199", 1000), { start: 100, end: 199 });
  assert.deepEqual(parseRange("bytes=900-", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=-100", 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange("bytes=1000-", 1000), { invalid: true });
});

test("music source processes time out and honor cancellation", async () => {
  const hangs = ["-e", "setInterval(() => {}, 1000)"];
  await assert.rejects(
    run(process.execPath, hangs, { timeoutMs: 100 }),
    { message: "Music source timed out; try again", status: 504 },
  );

  const controller = new AbortController();
  const pending = run(process.execPath, hangs, {
    signal: controller.signal,
    timeoutMs: 10_000,
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("listener state backups rotate to the configured retention", () => {
  const backupDir = path.join(fixtureDir, "rotation-test");
  writeRotatingBackup(backupDir, '{"revision":1}', 1000, 2);
  writeRotatingBackup(backupDir, '{"revision":2}', 2000, 2);
  writeRotatingBackup(backupDir, '{"revision":3}', 3000, 2);
  writeRotatingBackup(backupDir, '{"revision":4}', 3000, 2);
  assert.deepEqual(readdirSync(backupDir).sort(), [
    "user-state-2000.json",
    "user-state-3000.json",
  ]);
  assert.equal(
    readFileSync(path.join(backupDir, "user-state-3000.json"), "utf8"),
    '{"revision":4}',
  );
});

test("music discovery rejects trailers and other non-music videos", () => {
  for (const title of [
    "Massive Attack - Teardrop (Official Video)",
    "Kungs vs Cookin' on 3 Burners - This Girl",
    "GTA VI Theme Song (Official Audio)",
    "Grand Theft Auto V Soundtrack - Welcome to Los Santos",
  ]) {
    assert.equal(isLikelyMusicResult({ title }), true, title);
  }
  for (const title of [
    "Grand Theft Auto VI Trailer 2",
    "GTA VI Gameplay Walkthrough",
    "Reacting to the GTA VI Trailer",
    "GTA 6 Review",
    "Rockstar Games News",
  ]) {
    assert.equal(isLikelyMusicResult({ title }), false, title);
  }
  assert.equal(isMusicSearchEntry({ categories: [" Music "] }), true);
  for (const categories of [
    ["Gaming"],
    ["News & Politics"],
    ["Film & Animation"],
    ["People & Blogs"],
    [],
  ]) {
    assert.equal(isMusicSearchEntry({ categories }), false);
  }
  assert.equal(isMusicSearchEntry({}), false);
});

test("listener parser rejects duplicate secrets and malformed identities", () => {
  assert.throws(
    () => parseListenerAccounts("same-secret", '{"friend":"same-secret"}'),
    /unique token/,
  );
  assert.throws(
    () => parseListenerAccounts(ownerToken, '{"../friend":"other-secret"}'),
    /Invalid listener id/,
  );
  assert.deepEqual(
    parseListenerAccounts(
      ownerToken,
      '{"friend":{"name":"Mira","token":"other-secret"}}',
      "Aka",
    ).map(({ id, name }) => ({ id, name })),
    [
      { id: "owner", name: "Aka" },
      { id: "friend", name: "Mira" },
    ],
  );
});

test("password hashing is salted, slow-path verified, and usernames normalize", async () => {
  const first = await hashPassword("a-correct-horse-battery-staple");
  const second = await hashPassword("a-correct-horse-battery-staple");
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
  assert.equal(
    await verifyPassword("a-correct-horse-battery-staple", first),
    true,
  );
  assert.equal(await verifyPassword("wrong-password", first), false);
  assert.equal(await verifyPassword("wrong-password", { nope: true }), false);
  assert.equal(normalizeUsername("  MiRa  "), "mira");
});

test("version 1 migration preserves users and fails closed on the default key", () => {
  const legacy = {
    version: 1,
    users: {
      owner: {
        tracks: { song: { liked: true } },
        playlists: {},
        recommendations: {},
      },
    },
  };
  assert.throws(
    () =>
      migrateUserStateV1(
        legacy,
        [{ id: "owner", name: "Owner", token: "change-me" }],
        1000,
      ),
    /long MUSIC_TOKEN/,
  );
  const migrated = migrateUserStateV1(
    legacy,
    [{ id: "owner", name: "Aka", token: ownerToken }],
    1000,
  );
  assert.equal(migrated.version, 2);
  assert.equal(migrated.users.owner.tracks.song.liked, true);
  assert.equal(migrated.users.owner.passwordHash, null);
  assert.equal(Object.values(migrated.sessions)[0].legacy, true);
  assert.equal(JSON.stringify(migrated).includes(ownerToken), false);
});

test("artworkUrl derives YouTube artwork without exposing local paths", () => {
  assert.equal(
    artworkUrl("https://www.youtube.com/watch?v=abc123"),
    "https://i.ytimg.com/vi/abc123/hqdefault.jpg",
  );
  assert.equal(artworkUrl("https://open.spotify.com/track/example"), "");
});

test("guessGenre preserves stored metadata and classifies common legacy tracks", () => {
  assert.equal(guessGenre({ genre: "Afrobeat", title: "Anything" }), "Afrobeat");
  assert.equal(guessGenre({ title: "Japanese Lofi HipHop Mix" }), "Lo-fi");
  assert.equal(guessGenre({ artist: "Black Sabbath" }), "Metal");
  assert.equal(guessGenre({ title: "Unclassified recording" }), "Other");
});

test("selectOnlineFormat prefers the resolved audio request", () => {
  const selected = selectOnlineFormat({
    entries: [
      {
        title: "Test track",
        url: "https://fallback.example/audio",
        requested_downloads: [
          {
            url: "https://media.example/audio.m4a",
            ext: "m4a",
            acodec: "mp4a.40.2",
            http_headers: { Referer: "https://example.com/" },
          },
        ],
      },
    ],
  });
  assert.equal(selected.info.title, "Test track");
  assert.equal(selected.mediaUrl, "https://media.example/audio.m4a");
  assert.equal(selected.headers.Referer, "https://example.com/");
  assert.equal(selected.fileExtension, "m4a");
  assert.equal(selected.contentType, "audio/mp4");
  assert.throws(
    () => selectOnlineFormat({ url: "file:///private/audio" }),
    /No playable online audio/,
  );
  assert.throws(
    () =>
      selectOnlineFormat({
        url: "https://media.example/audio.webm",
        ext: "webm",
        acodec: "opus",
      }),
    /No playable online audio/,
  );
});

test("online capabilities stream and download M4A without server persistence", async () => {
  const onlineBytes = Buffer.from(
    Array.from({ length: 3072 }, (_, index) => (index * 7) % 251),
  );
  const upstream = createHttpServer((req, res) => {
    if (req.url === "/stall.m4a") {
      res.writeHead(200, { "Content-Type": "audio/mp4" });
      res.flushHeaders();
      return;
    }
    const range = parseRange(req.headers.range, onlineBytes.length);
    if (range?.invalid) {
      res.writeHead(416, { "Content-Range": `bytes */${onlineBytes.length}` });
      res.end();
      return;
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? onlineBytes.length - 1;
    const headers = {
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Content-Type": "audio/mp4; codecs=mp4a.40.2",
    };
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${onlineBytes.length}`;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(onlineBytes.subarray(start, end + 1));
  });
  const upstreamBase = await listen(upstream);
  const catalogueBefore = readFileSync(libraryFile, "utf8");
  const stateBefore = readFileSync(userStateFile, "utf8");
  const audioBefore = Object.fromEntries(
    readdirSync(musicDir)
      .sort()
      .map((name) => [name, readFileSync(path.join(musicDir, name)).toString("hex")]),
  );
  const descriptor = {
    mediaUrl: `${upstreamBase}/fixture.m4a`,
    headers: { Referer: "https://www.youtube.com/" },
    fileExtension: "m4a",
    contentType: "audio/mp4",
    title: "Transient Fixture",
    artist: "Fixture Artist",
    source: "youtube",
    sourceUrl: "https://youtu.be/abc123xyz89?t=5",
    duration: 180,
    genre: "Electronic",
  };
  const first = registerOnlineStream(descriptor);
  const second = registerOnlineStream(descriptor);
  assert.equal(first.id, second.id);
  assert.match(first.id, /^saved_[a-f0-9]{24}$/);
  assert.notEqual(first.streamUrl, second.streamUrl);
  assert.notEqual(first.downloadUrl, second.downloadUrl);
  assert.equal(first.fileExtension, "m4a");
  assert.equal(first.sourceUrl, "https://www.youtube.com/watch?v=abc123xyz89");

  const base = await listen(activeServer);
  try {
    const streamed = await fetch(`${base}${first.streamUrl}`, {
      headers: { Range: "bytes=128-511" },
    });
    assert.equal(streamed.status, 206);
    assert.equal(streamed.headers.get("accept-ranges"), "bytes");
    assert.equal(
      streamed.headers.get("content-range"),
      `bytes 128-511/${onlineBytes.length}`,
    );
    assert.equal(
      streamed.headers.get("content-type"),
      "audio/mp4; codecs=mp4a.40.2",
    );
    assert.equal(streamed.headers.get("cache-control"), "private, no-store");
    assert.equal(streamed.headers.get("x-content-type-options"), "nosniff");
    assert.equal(streamed.headers.get("content-disposition"), null);
    assert.deepEqual(
      Buffer.from(await streamed.arrayBuffer()),
      onlineBytes.subarray(128, 512),
    );

    const downloaded = await fetch(`${base}${first.downloadUrl}`);
    assert.equal(downloaded.status, 200);
    assert.match(
      downloaded.headers.get("content-disposition") || "",
      /^attachment; .*\.m4a/,
    );
    assert.equal(downloaded.headers.get("content-type"), "audio/mp4; codecs=mp4a.40.2");
    assert.deepEqual(
      Buffer.from(await downloaded.arrayBuffer()),
      onlineBytes,
    );

    const stalled = registerOnlineStream({
      ...descriptor,
      mediaUrl: `${upstreamBase}/stall.m4a`,
    });
    const stalledAt = Date.now();
    await assert.rejects(async () => {
      const response = await fetch(`${base}${stalled.streamUrl}`);
      await response.arrayBuffer();
    });
    assert(Date.now() - stalledAt < 3000);

    assert.equal(readFileSync(libraryFile, "utf8"), catalogueBefore);
    assert.equal(readFileSync(userStateFile, "utf8"), stateBefore);
    assert.deepEqual(
      Object.fromEntries(
        readdirSync(musicDir)
          .sort()
          .map((name) => [
            name,
            readFileSync(path.join(musicDir, name)).toString("hex"),
          ]),
      ),
      audioBefore,
    );
  } finally {
    await close(activeServer);
    await close(upstream);
  }
});

test("recommendations follow listening history and search beyond fixed genres", async () => {
  const now = 1_800_000_000;
  const recentlyPlayed = "https://www.youtube.com/watch?v=recent00001";
  const queries = [];
  const search = async (query) => {
    const index = queries.push(query);
    return [
      {
        id: "recent00001",
        title: "Already heard",
        artist: "Slowdive",
        duration: 200,
        sourceUrl: recentlyPlayed,
        artworkUrl: "",
        genre: "Shoegaze",
      },
      {
        id: `trailer000${index}`,
        title: "Shoegaze documentary trailer",
        artist: "Video channel",
        duration: 90,
        sourceUrl: `https://www.youtube.com/watch?v=trailer000${index}`,
        artworkUrl: "",
        genre: "Shoegaze",
      },
      {
        id: `newtrack00${index}`,
        title: `Live discovery ${index}`,
        artist: `Neighbor ${index}`,
        duration: 210,
        sourceUrl: `https://www.youtube.com/watch?v=newtrack00${index}`,
        artworkUrl: "",
        genre: index === 3 ? "Dream Pop" : "Shoegaze",
      },
    ];
  };
  const tracks = [
    {
      artist: "Slowdive",
      genre: "Shoegaze",
      liked: true,
      playCount: 24,
      lastPlayed: now - 86400,
    },
  ];
  const profile = {
    genrePlays: { Shoegaze: 20, Jazz: 1 },
    artistPlays: { Slowdive: 5 },
    recentSourceUrls: [recentlyPlayed],
  };
  const seeds = buildRecommendationSeeds(tracks, profile, now);
  const feed = await buildRecommendationFeed(
    tracks,
    profile,
    search,
    now,
  );

  assert.deepEqual(seeds.basedOn, ["Shoegaze", "Slowdive"]);
  assert.deepEqual(
    seeds.seeds.map((seed) => seed.genre),
    ["From Slowdive", "Shoegaze", "Near Shoegaze"],
  );
  assert.equal(queries.length, 3);
  assert.match(queries[1], /Shoegaze songs official audio/i);
  assert.doesNotMatch(queries[1], /recommendations/i);
  assert.match(queries[2], /similar to Shoegaze/i);
  assert.deepEqual(feed.basedOn, ["Shoegaze", "Slowdive"]);
  assert.deepEqual(
    feed.sections.map((section) => section.genre),
    ["From Slowdive", "Shoegaze", "Near Shoegaze"],
  );
  assert.equal(
    feed.sections.some((section) =>
      ["Rock", "Hip-hop", "Pop", "Electronic", "Metal", "R&B"].includes(
        section.genre,
      ),
    ),
    false,
  );
  assert.equal(
    feed.sections.some((section) =>
      section.tracks.some((track) => track.sourceUrl === recentlyPlayed),
    ),
    false,
  );
  assert.equal(
    feed.sections.some((section) =>
      section.tracks.some((track) => /trailer/i.test(track.title)),
    ),
    false,
  );
  assert.match(feed.sections[2].tracks[0].reason, /Close to Shoegaze/);

  const artistOnly = buildRecommendationSeeds([], {
    artistPlays: { "Unknown Scene Artist": 3 },
  });
  assert.deepEqual(
    artistOnly.seeds.map((seed) => seed.genre),
    ["From Unknown Scene Artist", "Near Unknown Scene Artist"],
  );
  const latestWins = buildRecommendationSeeds([], {
    genrePlays: { "French House": 1, Electronic: 1 },
    artistPlays: { "Daft Punk": 1, "Massive Attack": 1 },
    recentGenres: ["Electronic", "French House"],
    recentArtists: ["Massive Attack", "Daft Punk"],
  });
  assert.deepEqual(latestWins.basedOn, ["Electronic", "Massive Attack"]);
});

test("a new listener gets guidance instead of fake personalization", async () => {
  const feed = await buildRecommendationFeed(
    [],
    {},
    async () => {
      throw new Error("search should not run without history");
    },
    1_800_000_000,
  );

  assert.deepEqual(feed.basedOn, []);
  assert.equal(feed.sections.length, 1);
  assert.equal(feed.sections[0].id, "history-start");
  assert.deepEqual(feed.sections[0].tracks, []);
});

test("recommendation profiles are capped and reject malformed values", () => {
  const profile = normalizeRecommendationProfile({
    genrePlays: { Rock: 4, Noise: -1 },
    artistPlays: { Queen: "3", Empty: 0 },
    recentSourceUrls: [
      "not a URL",
      "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
      "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
    ],
    recentArtists: [" Queen ", "", 12],
    recentGenres: ["Art Rock", "Art Rock"],
  });
  assert.deepEqual(profile.genrePlays, { Rock: 4 });
  assert.deepEqual(profile.artistPlays, { Queen: 3 });
  assert.deepEqual(profile.recentSourceUrls, [
    "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
  ]);
  assert.deepEqual(profile.recentArtists, ["Queen"]);
  assert.deepEqual(profile.recentGenres, ["Art Rock"]);
});

test("accounts isolate taste and saved metadata while sharing catalogue audio", async () => {
  const catalogueBefore = readFileSync(libraryFile, "utf8");
  const ownerPassword = "owner-correct-horse-battery";
  const friendPassword = "friend-correct-horse-battery";
  let base = await listen(activeServer);

  const home = await fetch(base);
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type") || "", /^text\/html/);
  assert.match(await home.text(), /Server ready\./);
  const localWeb = await fetch(`${base}/health`, {
    headers: { Origin: "http://localhost:8081" },
  });
  assert.equal(localWeb.headers.get("access-control-allow-origin"), "http://localhost:8081");
  const unknownWeb = await fetch(`${base}/health`, {
    headers: { Origin: "https://example.invalid" },
  });
  assert.equal(unknownWeb.headers.get("access-control-allow-origin"), null);
  assert.equal((await api(base, "", "/api/search")).response.status, 400);
  assert.equal(
    (
      await api(base, "", "/api/online", {
        method: "POST",
        body: JSON.stringify({}),
      })
    ).response.status,
    400,
  );
  const guestStateBefore = readFileSync(userStateFile, "utf8");
  const guestRecommendations = await api(
    base,
    "",
    "/api/guest/recommendations",
    { method: "POST", body: JSON.stringify({ tracks: [] }) },
  );
  assert.equal(guestRecommendations.response.status, 200);
  assert.equal(readFileSync(userStateFile, "utf8"), guestStateBefore);
  for (let attempt = 0; attempt < 27; attempt += 1) {
    assert.equal((await api(base, "", "/api/search")).response.status, 400);
  }
  assert.equal((await api(base, "", "/api/search")).response.status, 429);
  assert.equal((await api(base, "", "/api/tracks")).response.status, 401);
  assert.equal((await api(base, "wrong-token", "/api/me")).response.status, 401);
  const legacyOwner = await api(base, ownerToken, "/api/me");
  const legacyFriend = await api(base, friendToken, "/api/me");
  assert.deepEqual(legacyOwner.value.listener, {
    id: "owner",
    username: "owner",
    name: "Aka",
    needsPassword: true,
  });
  assert.deepEqual(legacyFriend.value.listener, {
    id: "friend",
    username: "friend",
    name: "Mira",
    needsPassword: true,
  });
  assert.equal(
    (await api(base, ownerToken, "/api/tracks")).response.status,
    403,
  );

  const ownerClaim = await api(base, ownerToken, "/api/auth/claim", {
    method: "POST",
    body: JSON.stringify({
      username: "aka",
      displayName: "Aka",
      password: ownerPassword,
    }),
  });
  const friendClaim = await api(base, friendToken, "/api/auth/claim", {
    method: "POST",
    body: JSON.stringify({
      username: "mira",
      displayName: "Mira",
      password: friendPassword,
    }),
  });
  assert.equal(ownerClaim.response.status, 200);
  assert.equal(friendClaim.response.status, 200);
  const ownerSession = ownerClaim.value.token;
  const friendSession = friendClaim.value.token;
  assert.match(ownerSession, /^[A-Za-z0-9_-]{43}$/);
  assert.match(friendSession, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await api(base, ownerToken, "/api/me")).response.status, 401);
  assert.equal((await api(base, friendToken, "/api/me")).response.status, 401);

  const guestSourceUrl = "https://www.youtube.com/watch?v=guest000001";
  const guestSavedId = `saved_${createHash("sha256")
    .update(guestSourceUrl)
    .digest("hex")
    .slice(0, 24)}`;
  const signup = await api(base, "", "/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      username: "naraa",
      displayName: "Naraa",
      password: "naraa-correct-horse-battery",
      guest: {
        version: 1,
        tracks: [
          {
            id: "guest-local-track",
            title: "Guest Signal",
            artist: "Local Listener",
            sourceUrl: guestSourceUrl,
            duration: 204,
            artworkUrl: "https://i.ytimg.com/vi/guest000001/hqdefault.jpg",
            genre: "Dream pop",
            liked: true,
            playCount: 3,
            lastPlayed: 1_700_000_300,
          },
        ],
        playlists: [
          {
            id: "pl_guest_night",
            name: "Guest night",
            trackIds: ["guest-local-track", "guest-local-track"],
          },
        ],
      },
    }),
  });
  assert.equal(signup.response.status, 201);
  assert.equal(signup.value.listener.username, "naraa");
  assert.equal(signup.value.listener.needsPassword, false);
  const importedTracks = (await api(base, signup.value.token, "/api/tracks"))
    .value.tracks;
  const importedTrack = importedTracks.find((track) => track.id === guestSavedId);
  assert.equal(importedTrack.liked, true);
  assert.equal(importedTrack.playCount, 3);
  assert.equal(importedTrack.genre, "Dream pop");
  const importedPlaylists = (
    await api(base, signup.value.token, "/api/playlists")
  ).value.playlists;
  assert.equal(importedPlaylists.length, 1);
  assert.equal(importedPlaylists[0].name, "Guest night");
  assert.deepEqual(importedPlaylists[0].trackIds, [guestSavedId]);

  const rejectedGuest = await api(base, "", "/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      username: "badguest",
      displayName: "Bad Guest",
      password: "badguest-correct-horse-battery",
      guest: {
        version: 1,
        tracks: [
          {
            id: "bad-track",
            title: "Bad",
            artist: "Bad",
            sourceUrl: "https://www.youtube.com/watch?v=guest000002",
            streamUrl: "file:///private/song.mp3",
          },
        ],
        playlists: [],
      },
    }),
  });
  assert.equal(rejectedGuest.response.status, 400);
  assert.equal(
    (
      await api(base, "", "/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          username: "NARAA",
          displayName: "Another Naraa",
          password: "another-correct-horse-battery",
        }),
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(base, "", "/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          username: "x",
          displayName: "X",
          password: "another-correct-horse-battery",
        }),
      })
    ).response.status,
    400,
  );

  const stateWithoutSecrets = readFileSync(userStateFile, "utf8");
  for (const secret of [
    ownerToken,
    friendToken,
    ownerSession,
    friendSession,
    ownerPassword,
    friendPassword,
    signup.value.token,
  ]) {
    assert.equal(stateWithoutSecrets.includes(secret), false);
  }

  let ownerTracks = (await api(base, ownerSession, "/api/tracks")).value.tracks;
  let friendTracks = (await api(base, friendSession, "/api/tracks")).value.tracks;
  const ownerInitial = ownerTracks.find((track) => track.id === "shared_track");
  const friendInitial = friendTracks.find((track) => track.id === "shared_track");
  assert.equal(ownerInitial.liked, true);
  assert.equal(ownerInitial.playCount, 7);
  assert.equal(ownerInitial.fileExtension, "mp3");
  assert.equal(friendInitial.liked, false);
  assert.equal(friendInitial.playCount, 0);

  const transientMetadata = {
    title: "Weightless Bloom",
    artist: "Fixture Gaze",
    sourceUrl: "https://www.youtube.com/watch?v=taste000001",
    artworkUrl: "https://i.ytimg.com/vi/taste000001/hqdefault.jpg",
    duration: 231,
    genre: "Shoegaze",
  };
  const profileBeforeResolve = JSON.parse(
    readFileSync(userStateFile, "utf8"),
  ).users.friend.recommendations;
  const transientResolve = await api(base, friendSession, "/api/online", {
    method: "POST",
    body: JSON.stringify({
      query: transientMetadata.sourceUrl,
      ...transientMetadata,
    }),
  });
  assert.equal(transientResolve.response.status, 201);
  assert.deepEqual(
    JSON.parse(readFileSync(userStateFile, "utf8")).users.friend.recommendations,
    profileBeforeResolve,
  );
  const transientTrack = transientResolve.value.track;
  assert.equal(
    (
      await api(
        base,
        friendSession,
        `/api/tracks/${transientTrack.id}/play`,
        {
          method: "POST",
          body: JSON.stringify(transientMetadata),
        },
      )
    ).response.status,
    200,
  );
  const profileAfterPlay = JSON.parse(
    readFileSync(userStateFile, "utf8"),
  ).users.friend.recommendations;
  assert.equal(profileAfterPlay.genrePlays.Shoegaze, 1);
  assert.equal(profileAfterPlay.artistPlays["Fixture Gaze"], 1);
  assert.equal(profileAfterPlay.recentSourceUrls[0], transientMetadata.sourceUrl);
  const historyReference = (
    await api(base, friendSession, "/api/tracks")
  ).value.tracks.find((track) => track.id === transientTrack.id);
  assert.equal(historyReference.sourceUrl, transientMetadata.sourceUrl);
  assert.equal(historyReference.playCount, 1);
  assert.equal(
    (
      await api(base, friendSession, "/api/tracks/saved_000000000000000000000000/play", {
        method: "POST",
        body: JSON.stringify(transientMetadata),
      })
    ).response.status,
    404,
  );

  assert.equal(
    (
      await api(base, friendSession, "/api/tracks/shared_track", {
        method: "PATCH",
        body: JSON.stringify({ genre: "Hip-hop", liked: true }),
      })
    ).response.status,
    200,
  );
  for (let count = 0; count < 2; count += 1) {
    assert.equal(
      (
        await api(base, friendSession, "/api/tracks/shared_track/play", {
          method: "POST",
        })
      ).response.status,
      200,
    );
  }

  const savedMetadata = {
    title: "Dreams",
    artist: "Fixture Dreamer",
    sourceUrl: "https://www.youtube.com/watch?v=abc123xyz89",
    artworkUrl: "https://i.ytimg.com/vi/abc123xyz89/hqdefault.jpg",
    duration: 245,
    genre: "Electronic",
  };
  const saved = await api(base, friendSession, "/api/library", {
    method: "POST",
    body: JSON.stringify(savedMetadata),
  });
  assert.equal(saved.response.status, 201);
  const savedId = saved.value.track.id;
  assert.match(savedId, /^saved_[a-f0-9]{24}$/);
  assert.equal(saved.value.track.onlineOnly, true);
  assert.equal(saved.value.track.streamUrl, "");
  assert.equal(saved.value.track.downloadUrl, "");
  assert.equal(saved.value.track.fileExtension, "");
  assert.equal(
    (
      await api(base, friendSession, "/api/library", {
        method: "POST",
        body: JSON.stringify({
          ...savedMetadata,
          streamUrl: "https://media.example/audio.m4a",
        }),
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(base, friendSession, `/api/tracks/${savedId}`, {
        method: "PATCH",
        body: JSON.stringify({ liked: true, genre: "Lo-fi" }),
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(base, friendSession, `/api/tracks/${savedId}/play`, {
        method: "POST",
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(base, ownerSession, `/api/tracks/${savedId}`, {
        method: "PATCH",
        body: JSON.stringify({ liked: true }),
      })
    ).response.status,
    404,
  );

  ownerTracks = (await api(base, ownerSession, "/api/tracks")).value.tracks;
  friendTracks = (await api(base, friendSession, "/api/tracks")).value.tracks;
  const ownerAfter = ownerTracks.find((track) => track.id === "shared_track");
  const friendAfter = friendTracks.find((track) => track.id === "shared_track");
  const friendSaved = friendTracks.find((track) => track.id === savedId);
  assert.equal(ownerAfter.genre, "Rock");
  assert.equal(ownerAfter.playCount, 7);
  assert.equal(friendAfter.genre, "Hip-hop");
  assert.equal(friendAfter.playCount, 2);
  assert.equal(ownerTracks.some((track) => track.id === savedId), false);
  assert.equal(friendSaved.genre, "Lo-fi");
  assert.equal(friendSaved.liked, true);
  assert.equal(friendSaved.playCount, 1);

  const ownerPlaylists = await api(base, ownerSession, "/api/playlists");
  assert.deepEqual(
    ownerPlaylists.value.playlists.map((playlist) => playlist.id),
    ["pl_legacy"],
  );
  const created = await api(base, friendSession, "/api/playlists", {
    method: "POST",
    body: JSON.stringify({ name: "Mira's set" }),
  });
  const friendPlaylistId = created.value.playlist.id;
  const renamed = await api(
    base,
    friendSession,
    `/api/playlists/${friendPlaylistId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name: "  Night\u0000 Drive  " }),
    },
  );
  assert.equal(renamed.response.status, 200);
  assert.equal(renamed.value.playlist.name, "Night Drive");
  assert.equal(
    (
      await api(base, ownerSession, `/api/playlists/${friendPlaylistId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "Mine" }),
      })
    ).response.status,
    404,
  );
  assert.equal(
    (
      await api(base, friendSession, `/api/playlists/${friendPlaylistId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: " \u0000 " }),
      })
    ).response.status,
    400,
  );
  for (const trackId of ["shared_track", savedId]) {
    assert.equal(
      (
        await api(
          base,
          friendSession,
          `/api/playlists/${friendPlaylistId}/tracks`,
          { method: "POST", body: JSON.stringify({ trackId }) },
        )
      ).response.status,
      200,
    );
  }
  const friendPlaylistTracks = await api(
    base,
    friendSession,
    `/api/playlists/${friendPlaylistId}/tracks`,
  );
  assert.deepEqual(
    new Set(friendPlaylistTracks.value.tracks.map((track) => track.id)),
    new Set(["shared_track", savedId]),
  );
  assert.equal(
    (
      await api(
        base,
        ownerSession,
        `/api/playlists/${friendPlaylistId}/tracks`,
      )
    ).response.status,
    404,
  );

  const ownerFeed = await api(base, ownerSession, "/api/recommendations", {
    method: "POST",
    body: JSON.stringify({
      profile: {
        genrePlays: { Rock: 64 },
        artistPlays: { Queen: 8 },
        recentSourceUrls: [],
      },
    }),
  });
  const friendFeed = await api(base, friendSession, "/api/recommendations", {
    method: "POST",
    body: JSON.stringify({
      profile: {
        genrePlays: { "Hip-hop": 64 },
        artistPlays: { Eminem: 8 },
        recentSourceUrls: [],
      },
    }),
  });
  assert.equal(ownerFeed.value.basedOn[0], "Rock");
  assert.equal(friendFeed.value.basedOn[0], "Hip-hop");

  const disabledImportCatalogue = readFileSync(libraryFile, "utf8");
  const disabledImportState = readFileSync(userStateFile, "utf8");
  const disabledImportAudio = Object.fromEntries(
    readdirSync(musicDir)
      .sort()
      .map((name) => [name, readFileSync(path.join(musicDir, name)).toString("hex")]),
  );
  const disabledImport = await api(base, friendSession, "/api/downloads", {
    method: "POST",
    body: JSON.stringify({
      query: "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
      quality: 320,
    }),
  });
  assert.equal(disabledImport.response.status, 404);
  assert.equal(
    (await api(base, ownerSession, "/api/jobs/removed-job")).response.status,
    404,
  );
  assert.equal(readFileSync(libraryFile, "utf8"), disabledImportCatalogue);
  assert.equal(readFileSync(userStateFile, "utf8"), disabledImportState);
  assert.deepEqual(
    Object.fromEntries(
      readdirSync(musicDir)
        .sort()
        .map((name) => [name, readFileSync(path.join(musicDir, name)).toString("hex")]),
    ),
    disabledImportAudio,
  );

  const ownerRange = await fetch(`${base}/media/shared_track`, {
    headers: {
      Authorization: `Bearer ${ownerSession}`,
      Range: "bytes=0-1023",
    },
  });
  assert.equal(ownerRange.status, 206);
  assert.deepEqual(
    Buffer.from(await ownerRange.arrayBuffer()),
    audioBytes.subarray(0, 1024),
  );
  const ticket = await api(
    base,
    friendSession,
    "/api/tracks/shared_track/ticket",
    { method: "POST" },
  );
  const ticketRange = await fetch(`${base}${ticket.value.url}`, {
    headers: { Range: "bytes=1024-1535" },
  });
  assert.equal(ticketRange.status, 206);
  assert.deepEqual(
    Buffer.from(await ticketRange.arrayBuffer()),
    audioBytes.subarray(1024, 1536),
  );
  assert.equal(readFileSync(libraryFile, "utf8"), catalogueBefore);

  await close(activeServer);
  const restartedModule = await import(`./server.mjs?restart=${Date.now()}`);
  activeServer = restartedModule.server;
  base = await listen(activeServer);

  ownerTracks = (await api(base, ownerSession, "/api/tracks")).value.tracks;
  friendTracks = (await api(base, friendSession, "/api/tracks")).value.tracks;
  assert.equal(
    ownerTracks.find((track) => track.id === "shared_track").playCount,
    7,
  );
  assert.equal(
    friendTracks.find((track) => track.id === "shared_track").playCount,
    2,
  );
  assert.equal(friendTracks.find((track) => track.id === savedId).liked, true);

  const loggedIn = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "AKA", password: ownerPassword }),
  });
  assert.equal(loggedIn.response.status, 200);
  assert.notEqual(loggedIn.value.token, ownerSession);
  assert.equal(
    (
      await api(base, loggedIn.value.token, "/api/auth/logout", {
        method: "POST",
      })
    ).response.status,
    204,
  );
  assert.equal(
    (await api(base, loggedIn.value.token, "/api/me")).response.status,
    401,
  );
  assert.equal((await api(base, ownerSession, "/api/me")).response.status, 200);

  const wrongPassword = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "aka", password: "wrong" }),
  });
  const unknownUser = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "nobody", password: "wrong" }),
  });
  assert.equal(wrongPassword.response.status, 401);
  assert.equal(unknownUser.response.status, 401);
  assert.deepEqual(wrongPassword.value, unknownUser.value);
  for (let attempt = 0; attempt < 9; attempt += 1) {
    await api(base, "", "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "aka", password: "wrong" }),
    });
  }
  const throttled = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "aka", password: "wrong" }),
  });
  assert.equal(throttled.response.status, 429);
  assert(Number(throttled.response.headers.get("retry-after")) > 0);

  const invalidJson = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: "{",
  });
  const oversizedJson = await api(base, "", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ password: "x".repeat(70_000) }),
  });
  assert.equal(invalidJson.response.status, 400);
  assert.equal(oversizedJson.response.status, 400);

  let state = JSON.parse(readFileSync(userStateFile, "utf8"));
  const expiredToken = "expired-session-token";
  const expiredDigest = createHash("sha256")
    .update(expiredToken)
    .digest("hex");
  state.sessions[expiredDigest] = {
    userId: "owner",
    createdAt: 1,
    expiresAt: 2,
    legacy: false,
  };
  writeFileSync(userStateFile, JSON.stringify(state, null, 2));
  assert.equal((await api(base, expiredToken, "/api/me")).response.status, 401);
  state = JSON.parse(readFileSync(userStateFile, "utf8"));
  assert.equal(expiredDigest in state.sessions, false);

  assert.equal(
    (
      await api(base, ownerSession, `/api/library/${savedId}`, {
        method: "DELETE",
      })
    ).response.status,
    404,
  );
  assert.equal(
    (
      await api(base, friendSession, `/api/library/${savedId}`, {
        method: "DELETE",
      })
    ).response.status,
    200,
  );
  friendTracks = (await api(base, friendSession, "/api/tracks")).value.tracks;
  assert.equal(friendTracks.some((track) => track.id === savedId), false);
  const playlistAfterDelete = await api(
    base,
    friendSession,
    `/api/playlists/${friendPlaylistId}/tracks`,
  );
  assert.deepEqual(
    playlistAfterDelete.value.tracks.map((track) => track.id),
    ["shared_track"],
  );

  state = JSON.parse(readFileSync(userStateFile, "utf8"));
  assert.equal(state.version, 2);
  assert.equal(state.users.owner.tracks.shared_track.play_count, 7);
  assert.equal(state.users.friend.tracks.shared_track.play_count, 2);
  assert.equal(state.users.friend.saved_tracks[savedId], undefined);
  assert.equal(state.users.friend.tracks[savedId], undefined);
  assert.equal(state.users.owner.recommendations.genrePlays.Rock, 64);
  assert.equal(state.users.friend.recommendations.genrePlays["Hip-hop"], 64);
  assert.equal(readFileSync(libraryFile, "utf8"), catalogueBefore);
  const healthyState = readFileSync(userStateFile, "utf8");
  const automaticBackups = readdirSync(path.join(fixtureDir, "backups"));
  assert.equal(automaticBackups.length, 1);
  assert.equal(
    readFileSync(path.join(fixtureDir, "backups", automaticBackups[0]), "utf8"),
    healthyState,
  );

  writeFileSync(userStateFile, "{");
  const originalConsoleError = console.error;
  console.error = () => undefined;
  const genericFailure = await api(base, ownerSession, "/api/me").finally(
    () => {
      console.error = originalConsoleError;
    },
  );
  assert.equal(genericFailure.response.status, 500);
  assert.deepEqual(genericFailure.value, { error: "Unexpected server error" });
  writeFileSync(userStateFile, healthyState);
});
