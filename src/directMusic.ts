import { Platform } from "react-native";
import type { SearchResult, Track } from "./types";

const YOUTUBE_API_KEY =
  Platform.select({
    android: process.env.EXPO_PUBLIC_YOUTUBE_ANDROID_API_KEY,
    ios: process.env.EXPO_PUBLIC_YOUTUBE_IOS_API_KEY,
    web: process.env.EXPO_PUBLIC_YOUTUBE_WEB_API_KEY,
  }) || "";
const NON_MUSIC_TITLE =
  /\b(?:trailer|teaser|gameplay|walkthrough|playthrough|reaction|review|news|podcast|interview|documentary|cutscene|tv spot|behind the scenes|making of|explained|full movie|game movie|all missions)\b/i;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const youtubeId = (value: string) => {
  try {
    const url = new URL(value);
    if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return "";
    return url.hostname === "youtu.be"
      ? url.pathname.split("/").filter(Boolean)[0] || ""
      : url.searchParams.get("v") || "";
  } catch {
    return "";
  }
};

const spotifyTrackId = (value: string) => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "open.spotify.com") return "";
    const [, kind, id] = url.pathname.split("/");
    return kind === "track" && /^[A-Za-z0-9]{12,}$/.test(id || "") ? id : "";
  } catch {
    return "";
  }
};

const youtubeUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const youtubeArtwork = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

const fromYoutubeUrl = (value: string): SearchResult | null => {
  const id = youtubeId(value);
  return id
    ? {
        id: `yt_${id}`,
        source: "youtube",
        title: "YouTube track",
        artist: "YouTube",
        duration: 0,
        sourceUrl: youtubeUrl(id),
        artworkUrl: youtubeArtwork(id),
      }
    : null;
};

const fromSpotifyUrl = (value: string): SearchResult | null => {
  const id = spotifyTrackId(value);
  return id
    ? {
        id: `sp_${id}`,
        source: "spotify",
        title: "Spotify track",
        artist: "Spotify",
        duration: 0,
        sourceUrl: `https://open.spotify.com/track/${id}`,
        artworkUrl: "",
      }
    : null;
};

const directLinkResult = (query: string) => fromYoutubeUrl(query) || fromSpotifyUrl(query);

export async function searchDeviceMusic(query: string): Promise<SearchResult[]> {
  const direct = directLinkResult(query.trim());
  if (direct) return [direct];
  if (!YOUTUBE_API_KEY) {
    throw new Error("Add EXPO_PUBLIC_YOUTUBE_API_KEY to search YouTube on this device.");
  }
  const url = new URL("https://www.googleapis.com/youtube/v3/search");
  url.search = new URLSearchParams({
    key: YOUTUBE_API_KEY,
    part: "snippet",
    type: "video",
    videoCategoryId: "10",
    maxResults: "15",
    q: query.trim(),
  }).toString();
  const response = await fetch(url);
  if (!response.ok) throw new Error("YouTube search is unavailable right now.");
  const body = (await response.json()) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        title?: string;
        channelTitle?: string;
        thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
      };
    }>;
  };
  return (body.items || [])
    .map((item): SearchResult | null => {
      const id = item.id?.videoId || "";
      if (!id) return null;
      const title = item.snippet?.title || "YouTube track";
      if (NON_MUSIC_TITLE.test(title)) return null;
      return {
        id: `yt_${id}`,
        source: "youtube" as const,
        title,
        artist: item.snippet?.channelTitle || "YouTube",
        duration: 0,
        sourceUrl: youtubeUrl(id),
        artworkUrl:
          item.snippet?.thumbnails?.high?.url ||
          item.snippet?.thumbnails?.medium?.url ||
          youtubeArtwork(id),
      };
    })
    .filter((result): result is SearchResult => result !== null);
}

type DirectTrackInput = Pick<
  SearchResult,
  "id" | "title" | "artist" | "duration" | "sourceUrl" | "artworkUrl" | "genre"
>;

export function directTrack(result: DirectTrackInput): Track {
  const youtube = youtubeId(result.sourceUrl);
  const spotify = spotifyTrackId(result.sourceUrl);
  if (!youtube && !spotify) throw new Error("This source cannot be played directly.");
  return {
    id: result.id,
    source: youtube ? "youtube" : "spotify",
    title: result.title,
    artist: result.artist,
    duration: result.duration,
    sourceUrl: youtube ? youtubeUrl(youtube) : `https://open.spotify.com/track/${spotify}`,
    artworkUrl: result.artworkUrl || (youtube ? youtubeArtwork(youtube) : ""),
    genre: result.genre || "Other",
    addedAt: Date.now() / 1000,
    liked: false,
    playCount: 0,
    lastPlayed: 0,
    downloaded: false,
    streamUrl: "",
    downloadUrl: "",
    bitrateKbps: 0,
    fileExtension: "",
    onlineOnly: true,
    embedUrl: youtube
      ? `https://www.youtube.com/embed/${youtube}?autoplay=1&playsinline=1`
      : "https://open.spotify.com/embed/track/" + spotify,
    fallbackEmbedUrl: "",
  };
}

export function directTrackFromSaved(track: Track): Track {
  if (!track.onlineOnly || track.embedUrl) return track;
  return directTrack(track);
}
