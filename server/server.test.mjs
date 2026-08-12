import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const fixtureDir = mkdtempSync(path.join(tmpdir(), "nocturne-data-test-"));
const userStateFile = path.join(fixtureDir, "user_state.json");
process.env.MUSIC_USER_STATE_FILE = userStateFile;
process.env.MUSIC_TOKEN = "change-me";

const { buildRecommendationFeed, server } = await import("./server.mjs");

const listen = async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
};

const close = () =>
  new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

const api = async (base, token, pathname, init = {}) => {
  const response = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  return { response, value: await response.json().catch(() => ({})) };
};

test.after(async () => {
  await close();
  rmSync(fixtureDir, { force: true, recursive: true });
});

test("recommendations only produce device-side discovery queries", () => {
  const feed = buildRecommendationFeed(
    [{ artist: "Slowdive", genre: "Shoegaze", liked: true, playCount: 5 }],
    { artistPlays: { Slowdive: 5 }, genrePlays: { Shoegaze: 5 } },
    1_800_000_000,
  );
  assert.deepEqual(feed.basedOn, ["Shoegaze", "Slowdive"]);
  assert(feed.sections.every((section) => section.query && !section.tracks.length));
});

test("the server stores only account and music-reference data", async () => {
  const base = await listen();
  assert.equal((await api(base, "", "/health")).value.service, "user-data");
  assert.equal((await api(base, "", "/api/search")).response.status, 401);
  assert.equal((await api(base, "", "/media/anything")).response.status, 401);
  assert.equal((await api(base, "", "/online/anything")).response.status, 401);

  const sourceUrl = "https://www.youtube.com/watch?v=guest000001";
  const signup = await api(base, "", "/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({
      username: "naraa",
      displayName: "Naraa",
      password: "naraa-correct-horse-battery",
      guest: {
        version: 1,
        tracks: [{
          id: "guest-song",
          title: "Guest Signal",
          artist: "Listener",
          sourceUrl,
          duration: 204,
          artworkUrl: "https://i.ytimg.com/vi/guest000001/hqdefault.jpg",
          genre: "Dream pop",
          liked: true,
          playCount: 3,
          lastPlayed: 1_700_000_300,
        }],
        playlists: [{ id: "night", name: "Night", trackIds: ["guest-song"] }],
      },
    }),
  });
  assert.equal(signup.response.status, 201);
  const token = signup.value.token;
  const tracks = await api(base, token, "/api/tracks");
  assert.equal(tracks.response.status, 200);
  assert.equal(tracks.value.tracks.length, 1);
  assert.equal(tracks.value.tracks[0].sourceUrl, sourceUrl);
  assert.equal(tracks.value.tracks[0].streamUrl, "");
  assert.equal(tracks.value.tracks[0].downloadUrl, "");

  const playlists = await api(base, token, "/api/playlists");
  assert.deepEqual(playlists.value.playlists[0].trackIds, [tracks.value.tracks[0].id]);

  const rejected = await api(base, token, "/api/library", {
    method: "POST",
    body: JSON.stringify({
      title: "Nope",
      artist: "Nope",
      sourceUrl,
      streamUrl: "file:///private/audio.mp3",
    }),
  });
  assert.equal(rejected.response.status, 400);
  const stored = readFileSync(userStateFile, "utf8");
  assert.equal(stored.includes("file:///private/audio.mp3"), false);
});
