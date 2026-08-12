export type Track = {
  id: string;
  title: string;
  artist: string;
  source: "youtube" | "spotify" | "local";
  sourceUrl: string;
  duration: number;
  addedAt: number;
  liked: boolean;
  playCount: number;
  lastPlayed: number;
  downloaded: boolean;
  artworkUrl: string;
  streamUrl: string;
  downloadUrl: string;
  genre: string;
  bitrateKbps: number;
  fileExtension: string;
  onlineOnly: boolean;
  embedUrl: string;
  fallbackEmbedUrl: string;
};

export type SavedTrackInput = Pick<
  Track,
  "title" | "artist" | "sourceUrl" | "duration" | "artworkUrl" | "genre"
>;

export type Playlist = {
  id: string;
  name: string;
  count: number;
  trackIds: string[];
};

export type SearchResult = {
  id: string;
  source: "youtube" | "spotify";
  title: string;
  artist: string;
  duration: number;
  sourceUrl: string;
  artworkUrl: string;
  genre?: string;
};

export type RecommendationResult = SearchResult & {
  reason: string;
};

export type RecommendationProfile = {
  genrePlays: Record<string, number>;
  artistPlays: Record<string, number>;
  recentSourceUrls: string[];
  recentArtists: string[];
  recentGenres: string[];
};

export type RecommendationSection = {
  id: string;
  title: string;
  subtitle: string;
  genre: string;
  query?: string;
  reason?: string;
  tracks: RecommendationResult[];
};

export type RecommendationFeed = {
  generatedAt: number;
  basedOn: string[];
  sections: RecommendationSection[];
};

export type Connection = {
  baseUrl: string;
  token: string;
};

export type ListenerIdentity = {
  id: string;
  name: string;
  username: string;
  needsPassword: boolean;
};

export type AccountCredentials = {
  username: string;
  password: string;
};

export type SignupCredentials = AccountCredentials & {
  displayName: string;
};

export type AuthSession = {
  token: string;
  listener: ListenerIdentity;
};
