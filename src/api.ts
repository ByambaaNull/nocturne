import type {
  AccountCredentials,
  AuthSession,
  Connection,
  ListenerIdentity,
  Playlist,
  RecommendationFeed,
  RecommendationProfile,
  SavedTrackInput,
  SearchResult,
  SignupCredentials,
  Track,
} from "./types";

type UnauthorizedHandler = (connection: Connection) => void;
let unauthorizedHandler: UnauthorizedHandler | undefined;

export const setUnauthorizedHandler = (handler?: UnauthorizedHandler) => {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = undefined;
  };
};

const cleanBase = (value: string) => value.trim().replace(/\/+$/, "");

const guestSignupSnapshot = (guest: {
  tracks: Track[];
  playlists: Playlist[];
}) => {
  const tracksById = new Map(guest.tracks.map((track) => [track.id, track]));
  const playlists = guest.playlists.slice(0, 100);
  const selectedIds: string[] = [];
  const selected = new Set<string>();
  const include = (id: string) => {
    if (selected.size >= 500 || selected.has(id) || !tracksById.has(id)) return;
    selected.add(id);
    selectedIds.push(id);
  };

  playlists.forEach((playlist) => playlist.trackIds.forEach(include));
  for (let index = guest.tracks.length - 1; index >= 0; index -= 1) {
    const track = guest.tracks[index];
    if (track) include(track.id);
  }

  return {
    version: 1,
    tracks: selectedIds.map((id) => {
      const track = tracksById.get(id)!;
      return {
        id: track.id,
        title: track.title,
        artist: track.artist,
        sourceUrl: track.sourceUrl,
        duration: track.duration,
        addedAt: track.addedAt,
        artworkUrl: track.artworkUrl,
        genre: track.genre,
        liked: track.liked,
        playCount: track.playCount,
        lastPlayed: track.lastPlayed,
      };
    }),
    playlists: playlists.map((playlist) => ({
      id: playlist.id,
      name: playlist.name,
      trackIds: playlist.trackIds.filter((id) => selected.has(id)).slice(0, 500),
    })),
  };
};

export const authHeaders = (connection: Connection) => ({
  Authorization: `Bearer ${connection.token}`,
});

export const absoluteUrl = (connection: Connection, path: string) =>
  path.startsWith("http") ? path : `${cleanBase(connection.baseUrl)}${path}`;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  connection: Connection,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(absoluteUrl(connection, path), {
    ...init,
    headers: {
      ...(connection.token ? authHeaders(connection) : {}),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
  };
  if (!response.ok) {
    const expiredSession = response.status === 401 && Boolean(connection.token);
    const message = expiredSession
      ? "Your session ended. Sign in again."
      : typeof body.error === "string"
        ? body.error
        : `Server returned ${response.status}`;
    if (expiredSession) unauthorizedHandler?.(connection);
    throw new ApiError(message, response.status);
  }
  return body as T;
}

export const musicApi = {
  signup: (
    baseUrl: string,
    credentials: SignupCredentials,
    guest?: { tracks: Track[]; playlists: Playlist[] },
  ) =>
    request<AuthSession>({ baseUrl, token: "" }, "/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        ...credentials,
        ...(guest ? { guest: guestSignupSnapshot(guest) } : {}),
      }),
    }),

  login: (baseUrl: string, credentials: AccountCredentials) =>
    request<AuthSession>({ baseUrl, token: "" }, "/api/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    }),

  claim: (connection: Connection, credentials: SignupCredentials) =>
    request<AuthSession>(connection, "/api/auth/claim", {
      method: "POST",
      body: JSON.stringify(credentials),
    }),

  logout: (connection: Connection) =>
    request<void>(connection, "/api/auth/logout", { method: "POST" }),

  health: (connection: Connection) =>
    request<{ ok: true; tracks: number; library: string }>(connection, "/health"),

  me: (connection: Connection) =>
    request<{ listener: ListenerIdentity }>(connection, "/api/me"),

  tracks: (connection: Connection, query = "") =>
    request<{ tracks: Track[] }>(
      connection,
      `/api/tracks${query ? `?q=${encodeURIComponent(query)}` : ""}`,
    ),

  setLiked: (connection: Connection, id: string, liked: boolean) =>
    request<{ track: Track }>(connection, `/api/tracks/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ liked }),
    }),

  setGenre: (connection: Connection, id: string, genre: string) =>
    request<{ track: Track }>(connection, `/api/tracks/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ genre }),
    }),

  recordPlay: (connection: Connection, track: Track) =>
    request<{ ok: true }>(connection, `/api/tracks/${track.id}/play`, {
      method: "POST",
      body: JSON.stringify({
        title: track.title,
        artist: track.artist,
        sourceUrl: track.sourceUrl,
        duration: track.duration,
        artworkUrl: track.artworkUrl,
        genre: track.genre,
      }),
    }),

  streamTicket: (connection: Connection, id: string) =>
    request<{ url: string }>(connection, `/api/tracks/${id}/ticket`, {
      method: "POST",
    }),

  search: (connection: Connection, query: string) =>
    request<{ results: SearchResult[] }>(
      connection,
      `/api/search?q=${encodeURIComponent(query)}`,
    ),

  recommendations: (connection: Connection) =>
    request<RecommendationFeed>(connection, "/api/recommendations"),

  guestRecommendations: (connection: Connection, tracks: Track[]) =>
    request<RecommendationFeed>(connection, "/api/guest/recommendations", {
      method: "POST",
      body: JSON.stringify({
        tracks: tracks.slice(-500).map((track) => ({
          artist: track.artist,
          genre: track.genre,
          liked: track.liked,
          playCount: track.playCount,
          lastPlayed: track.lastPlayed,
          sourceUrl: track.sourceUrl,
        })),
      }),
    }),

  importRecommendations: (
    connection: Connection,
    profile: RecommendationProfile,
  ) =>
    request<RecommendationFeed>(connection, "/api/recommendations", {
      method: "POST",
      body: JSON.stringify({ profile }),
    }),

  playOnline: (connection: Connection, result: SearchResult) =>
    request<{ track: Track }>(connection, "/api/online", {
      method: "POST",
      body: JSON.stringify({
        query: result.sourceUrl,
        title: result.title,
        artist: result.artist,
        artworkUrl: result.artworkUrl,
        duration: result.duration,
        genre: result.genre || "",
      }),
    }),

  saveTrack: (connection: Connection, track: SavedTrackInput) =>
    request<{ track: Track }>(connection, "/api/library", {
      method: "POST",
      body: JSON.stringify({
        title: track.title,
        artist: track.artist,
        sourceUrl: track.sourceUrl,
        duration: track.duration,
        artworkUrl: track.artworkUrl,
        genre: track.genre,
      }),
    }),

  deleteSavedTrack: (connection: Connection, id: string) =>
    request<{ ok: true }>(
      connection,
      `/api/library/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),

  playlists: (connection: Connection) =>
    request<{ playlists: Playlist[] }>(connection, "/api/playlists"),

  playlistTracks: (connection: Connection, id: string) =>
    request<{ tracks: Track[] }>(connection, `/api/playlists/${id}/tracks`),

  createPlaylist: (connection: Connection, name: string) =>
    request<{ playlist: Playlist }>(connection, "/api/playlists", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  renamePlaylist: (connection: Connection, id: string, name: string) =>
    request<{ playlist: Playlist }>(
      connection,
      `/api/playlists/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name }),
      },
    ),

  deletePlaylist: (connection: Connection, id: string) =>
    request<{ ok: true }>(connection, `/api/playlists/${id}`, {
      method: "DELETE",
    }),

  addToPlaylist: (connection: Connection, playlistId: string, trackId: string) =>
    request<{ ok: true }>(connection, `/api/playlists/${playlistId}/tracks`, {
      method: "POST",
      body: JSON.stringify({ trackId }),
    }),

  removeFromPlaylist: (
    connection: Connection,
    playlistId: string,
    trackId: string,
  ) =>
    request<{ ok: true }>(
      connection,
      `/api/playlists/${playlistId}/tracks/${trackId}`,
      { method: "DELETE" },
    ),
};
