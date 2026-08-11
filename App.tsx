import AsyncStorage from "@react-native-async-storage/async-storage";
import Slider from "@react-native-community/slider";
import { Ionicons } from "@expo/vector-icons";
import { Directory, File, Paths } from "expo-file-system";
import {
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
} from "expo-audio";
import { StatusBar } from "expo-status-bar";
import * as SecureStore from "expo-secure-store";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  ReactNode,
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { WebView } from "react-native-webview";

import {
  ApiError,
  absoluteUrl,
  authHeaders,
  musicApi,
  setUnauthorizedHandler,
} from "./src/api";
import {
  Connection,
  ListenerIdentity,
  Playlist,
  RecommendationFeed,
  RecommendationProfile,
  RecommendationResult,
  SearchResult,
  Track,
} from "./src/types";

const C = {
  ink: "#0A0C11",
  inkSoft: "#0F141A",
  panel: "#161D23",
  panelHigh: "#1C252C",
  line: "#34414A",
  text: "#EFE7D4",
  muted: "#9BA7AD",
  faint: "#63727A",
  signal: "#A3D6C9",
  signalDark: "#294842",
  ember: "#DF7F59",
  danger: "#F07167",
};
const DISPLAY = Platform.select({
  android: "sans-serif-condensed",
  ios: "Avenir Next Condensed",
  default: "Arial Narrow",
});
const BODY = Platform.select({
  android: "sans-serif",
  ios: "Avenir Next",
  default: "system-ui",
});
const UTILITY = Platform.select({
  android: "monospace",
  ios: "Menlo",
  default: "ui-monospace",
});
const LEGACY_SETTINGS_KEY = "@nocturne/connection";
const LEGACY_DOWNLOADS_KEY = "@nocturne/downloads";
const LEGACY_RECOMMENDATIONS_KEY = "@nocturne/recommendations";
const SERVER_KEY = "@nocturne/server-v2";
const PRIVATE_TOKEN_KEY = "nocturne.listener-token";
const LISTENER_DATA_PREFIX = "@nocturne/listener-v2";
const LISTENER_MODE_KEY = "@nocturne/listener-mode-v1";
const GUEST_PROFILE_KEY = "@nocturne/guest-profile-v1";
const GUEST_DOWNLOADS_KEY = "@nocturne/guest-downloads-v1";
const DEFAULT_CONNECTION: Connection = {
  baseUrl:
    Platform.OS === "android"
      ? "http://10.0.2.2:8787"
      : "http://localhost:8787",
  token: "",
};
type AccountMode = "login" | "signup" | "claim";
type Tab = "home" | "search" | "library";
type LibraryFilter = "all" | "liked" | "offline";
type LibrarySort = "recent" | "title" | "artist" | "genre";
type RepeatMode = "off" | "one" | "all";
type DownloadDetail = {
  bitrateKbps: number;
  quality: string;
  size: number;
};
type DeviceProfile = {
  tracks: Track[];
  playlists: Playlist[];
  recommendations: RecommendationFeed | null;
};
const GENRES = [
  "Rock",
  "Metal",
  "Pop",
  "Hip-hop",
  "R&B",
  "Electronic",
  "Soundtrack",
  "Lo-fi",
  "Classical",
  "Jazz",
  "Country",
  "Folk",
  "Other",
];
const SORT_LABELS: Record<LibrarySort, string> = {
  recent: "Recent",
  title: "Title",
  artist: "Artist",
  genre: "Genre",
};
const listenerStorageKey = (
  connection: Connection,
  listenerId: string,
  kind:
    | "downloads"
    | "library-cache"
    | "profile-cache"
    | "recommendations-migrated",
) =>
  `${LISTENER_DATA_PREFIX}/${encodeURIComponent(
    connection.baseUrl.trim().replace(/\/+$/, "").toLocaleLowerCase(),
  )}/${listenerId}/${kind}`;
const readPrivateToken = async () => {
  if (Platform.OS !== "web") {
    return SecureStore.getItemAsync(PRIVATE_TOKEN_KEY);
  }
  const temporary =
    typeof sessionStorage === "undefined"
      ? null
      : sessionStorage.getItem(PRIVATE_TOKEN_KEY);
  if (temporary) return temporary;
  const legacy = await AsyncStorage.getItem(PRIVATE_TOKEN_KEY);
  if (legacy && typeof sessionStorage !== "undefined") {
    sessionStorage.setItem(PRIVATE_TOKEN_KEY, legacy);
    await AsyncStorage.removeItem(PRIVATE_TOKEN_KEY);
  }
  return legacy;
};
const writePrivateToken = async (token: string) => {
  if (Platform.OS === "web") {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(PRIVATE_TOKEN_KEY, token);
    }
    await AsyncStorage.removeItem(PRIVATE_TOKEN_KEY);
    return;
  }
  await SecureStore.setItemAsync(PRIVATE_TOKEN_KEY, token);
};
const deletePrivateToken = async () => {
  if (Platform.OS === "web") {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(PRIVATE_TOKEN_KEY);
    }
    await AsyncStorage.removeItem(PRIVATE_TOKEN_KEY);
    return;
  }
  await SecureStore.deleteItemAsync(PRIVATE_TOKEN_KEY);
};
const parseStoredJson = <T,>(value: string | null, fallback: T): T => {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};
const parseDeviceProfile = (
  value: string | null,
  fallbackTracks: Track[] = [],
): DeviceProfile => {
  const profile = parseStoredJson<Partial<DeviceProfile>>(value, {});
  return {
    tracks: Array.isArray(profile.tracks) ? profile.tracks : fallbackTracks,
    playlists: Array.isArray(profile.playlists) ? profile.playlists : [],
    recommendations:
      profile.recommendations &&
      Array.isArray(profile.recommendations.sections)
        ? profile.recommendations
        : null,
  };
};
const availableDownloads = (value: string | null) => {
  const downloads = parseStoredJson<Record<string, string>>(value, {});
  if (Platform.OS === "web") return {};
  return Object.fromEntries(
    Object.entries(downloads).filter(([, uri]) => {
      try {
        return new File(uri).exists;
      } catch {
        return false;
      }
    }),
  );
};
const cacheableTrack = (track: Track): Track => ({
  ...track,
  streamUrl: "",
  downloadUrl: "",
  embedUrl: "",
  fallbackEmbedUrl: "",
});
const localPlaylist = (name: string): Playlist => ({
  id: `pl_guest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  name,
  count: 0,
  trackIds: [],
});
const serverHost = (baseUrl: string) => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
};
const TRUSTED_MUSIC_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "open.spotify.com",
]);
const trustedMusicUrl = (value?: string) => {
  try {
    const url = new URL(value || "");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !TRUSTED_MUSIC_HOSTS.has(url.hostname.toLocaleLowerCase())
    ) {
      return "";
    }
    return url.toString();
  } catch {
    return "";
  }
};
const safeFilePart = (value: string, fallback: string) =>
  value.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || fallback;
const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};
const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
};
const qualityLabel = (bitrateKbps: number) =>
  bitrateKbps >= 192
    ? "High"
    : bitrateKbps >= 128
      ? "Standard"
      : bitrateKbps > 0
        ? "Compact"
        : "Source";
const spotifyEmbedHtml = (sourceUrl: string) => `<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body,#player{margin:0;background:#000;width:100%;height:100%;overflow:hidden}</style>
</head><body><div id="player"></div>
<script src="https://open.spotify.com/embed/iframe-api/v1" async></script>
<script>
window.onSpotifyIframeApiReady=function(api){
  api.createController(document.getElementById("player"),{
    url:${JSON.stringify(trustedMusicUrl(sourceUrl))},width:"100%",height:352
  },function(player){
    player.addListener("ready",function(){player.play()});
  });
};
</script></body></html>`;

function Artwork({
  track,
  size,
  radius = 8,
}: {
  track?: Track | SearchResult | null;
  size: number;
  radius?: number;
}) {
  const initials = (track?.title || "N")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toLocaleUpperCase();
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.artwork,
        { width: size, height: size, borderRadius: radius },
      ]}
    >
      {track?.artworkUrl ? (
        <Image
          accessible={false}
          source={{ uri: track.artworkUrl }}
          style={styles.artworkImage}
          resizeMode="cover"
        />
      ) : (
        <>
          <View style={styles.artworkRing} />
          <Text style={[styles.artworkInitials, { fontSize: size * 0.23 }]}>
            {initials}
          </Text>
        </>
      )}
    </View>
  );
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReduced(value);
    });
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduced,
    );
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return reduced;
}

function SpinningArtwork({
  track,
  size,
  playing,
}: {
  track?: Track | null;
  size: number;
  playing: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const rotation = useRef(new Animated.Value(0)).current;
  const platter = useRef(new Animated.Value(1)).current;
  const tonearm = useRef(new Animated.Value(0)).current;
  const rotationProgress = useRef(0);

  useEffect(() => {
    const listener = rotation.addListener(({ value }) => {
      rotationProgress.current = value;
    });
    return () => rotation.removeListener(listener);
  }, [rotation]);

  useEffect(() => {
    rotation.stopAnimation();
    rotation.setValue(0);
    rotationProgress.current = 0;
    platter.setValue(reducedMotion ? 1 : 0.94);
    if (!reducedMotion) {
      Animated.spring(platter, {
        damping: 24,
        mass: 0.8,
        stiffness: 280,
        toValue: 1,
        useNativeDriver: Platform.OS !== "web",
      }).start();
    }
  }, [platter, reducedMotion, rotation, track?.id]);

  useEffect(() => {
    if (reducedMotion) {
      tonearm.setValue(0);
      return;
    }
    Animated.spring(tonearm, {
      damping: 22,
      mass: 0.8,
      stiffness: 240,
      toValue: playing ? 1 : 0,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [playing, reducedMotion, tonearm]);

  useEffect(() => {
    if (!playing || reducedMotion) return;
    let active = true;
    let animation: Animated.CompositeAnimation | null = null;
    const spin = () => {
      const remaining = Math.max(0.02, 1 - rotationProgress.current);
      animation = Animated.timing(rotation, {
        duration: Math.max(240, remaining * 12000),
        easing: Easing.linear,
        toValue: 1,
        useNativeDriver: Platform.OS !== "web",
      });
      animation.start(({ finished }) => {
        if (!finished || !active) return;
        rotation.setValue(0);
        rotationProgress.current = 0;
        spin();
      });
    };
    spin();
    return () => {
      active = false;
      animation?.stop();
    };
  }, [playing, reducedMotion, rotation]);

  return (
    <View style={{ height: size, width: size }}>
      <Animated.View
        style={{
          transform: [
            { scale: platter },
            {
              rotate: rotation.interpolate({
                inputRange: [0, 1],
                outputRange: ["0deg", "360deg"],
              }),
            },
          ],
        }}
      >
        <Artwork track={track} size={size} radius={size / 2} />
        <View
          style={[
            styles.vinylRing,
            { borderRadius: size / 2, pointerEvents: "none" },
          ]}
        />
        {[0.07, 0.16].map((inset) => (
          <View
            key={inset}
            style={[
              styles.vinylGroove,
              {
                borderRadius: size / 2,
                bottom: size * inset,
                left: size * inset,
                pointerEvents: "none",
                right: size * inset,
                top: size * inset,
              },
            ]}
          />
        ))}
        <View
          style={[
            styles.vinylLabel,
            {
              borderRadius: size * 0.105,
              height: size * 0.21,
              left: size * 0.395,
              pointerEvents: "none",
              top: size * 0.395,
              width: size * 0.21,
            },
          ]}
        />
        <View
          style={[
            styles.vinylSpindle,
            {
              borderRadius: size * 0.024,
              height: size * 0.048,
              left: size * 0.476,
              pointerEvents: "none",
              top: size * 0.476,
              width: size * 0.048,
            },
          ]}
        />
      </Animated.View>
      <Animated.View
        style={[
          styles.tonearm,
          {
            height: Math.max(4, size * 0.016),
            pointerEvents: "none",
            right: size * 0.015,
            top: size * 0.13,
            transform: [
              {
                rotate: tonearm.interpolate({
                  inputRange: [0, 1],
                  outputRange: ["-30deg", "-10deg"],
                }),
              },
            ],
            transformOrigin: "100% 50%",
            width: size * 0.39,
          },
        ]}
      >
        <View style={styles.tonearmHead} />
      </Animated.View>
      <View
        style={[
          styles.tonearmPivot,
          {
            borderRadius: size * 0.035,
            height: size * 0.07,
            pointerEvents: "none",
            right: -size * 0.01,
            top: size * 0.105,
            width: size * 0.07,
          },
        ]}
      />
    </View>
  );
}

function SpringButton({
  accessibilityLabel,
  busy = false,
  children,
  contentStyle,
  disabled = false,
  onPress,
  style,
}: {
  accessibilityLabel: string;
  busy?: boolean;
  children: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  disabled?: boolean;
  onPress: () => void;
  style: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const settle = (toValue: number) => {
    if (reducedMotion) return;
    Animated.spring(scale, {
      damping: 28,
      mass: 0.55,
      stiffness: 420,
      toValue,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  };

  return (
    <Animated.View style={[style, { transform: [{ scale }] }]}>
      <Pressable
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ busy, disabled }}
        disabled={disabled}
        onPress={onPress}
        onPressIn={() => settle(0.92)}
        onPressOut={() => settle(1)}
        style={[styles.motionButtonFill, contentStyle]}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

function KineticChip({
  accessibilityLabel,
  active,
  children,
  onPress,
  style,
}: {
  accessibilityLabel?: string;
  active: boolean;
  children: ReactNode;
  onPress: () => void;
  style: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const previousActive = useRef(active);

  const settle = (toValue: number) => {
    scale.stopAnimation();
    if (reducedMotion) {
      scale.setValue(1);
      return;
    }
    Animated.spring(scale, {
      damping: 18,
      mass: 0.45,
      stiffness: 440,
      toValue,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  };

  useEffect(() => {
    if (reducedMotion) {
      scale.stopAnimation();
      scale.setValue(1);
      previousActive.current = active;
      return;
    }
    if (previousActive.current === active) return;
    previousActive.current = active;
    if (active) {
      scale.setValue(0.96);
      settle(1);
    }
  }, [active, reducedMotion, scale]);

  return (
    <Animated.View style={[style, { transform: [{ scale }] }]}>
      <Pressable
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onPress}
        onPressIn={() => settle(0.96)}
        onPressOut={() => settle(1)}
        style={styles.kineticChipFill}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

function PlaybackIndicator({
  active,
  muted = false,
}: {
  active: boolean;
  muted?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const phase = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!active || reducedMotion) {
      Animated.timing(phase, {
        duration: 180,
        toValue: 0,
        useNativeDriver: Platform.OS !== "web",
      }).start();
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(phase, {
          duration: 360,
          easing: Easing.inOut(Easing.quad),
          toValue: 1,
          useNativeDriver: Platform.OS !== "web",
        }),
        Animated.timing(phase, {
          duration: 360,
          easing: Easing.inOut(Easing.quad),
          toValue: 0,
          useNativeDriver: Platform.OS !== "web",
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [active, phase, reducedMotion]);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.playbackIndicator}
    >
      {[0, 1, 2, 3].map((index) => (
        <Animated.View
          key={index}
          style={[
            styles.playbackIndicatorBar,
            muted && styles.playbackIndicatorBarMuted,
            {
              transform: [
                {
                  scaleY: phase.interpolate({
                    inputRange: [0, 0.5, 1],
                    outputRange:
                      index % 2 === 0
                        ? [0.35, 1, 0.58]
                        : [0.65, 0.42, 1],
                  }),
                },
              ],
            },
          ]}
        />
      ))}
    </View>
  );
}

function IconButton({
  icon,
  onPress,
  active = false,
  size = 21,
  label,
  disabled = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  active?: boolean;
  size?: number;
  label: string;
  disabled?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const settle = (toValue: number) => {
    scale.stopAnimation();
    if (reducedMotion) {
      scale.setValue(1);
      return;
    }
    Animated.spring(scale, {
      damping: 20,
      mass: 0.42,
      stiffness: 460,
      toValue,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  };

  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Pressable
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        onPressIn={() => settle(0.92)}
        onPressOut={() => settle(1)}
        style={[styles.iconButton, disabled && styles.disabled]}
      >
        <Ionicons
          name={icon}
          size={size}
          color={active ? C.signal : C.text}
        />
      </Pressable>
    </Animated.View>
  );
}

function SectionTitle({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <View style={styles.sectionTitleRow}>
      <View style={styles.sectionTitleCopy}>
        <View style={styles.sectionTitleMark} />
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={styles.sectionTitle}
        >
          {children}
        </Text>
      </View>
      {action ? <View style={styles.sectionTitleAction}>{action}</View> : null}
    </View>
  );
}

function Empty({
  icon,
  title,
  detail,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  detail?: string;
}) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={30} color={C.faint} />
      <Text style={styles.emptyTitle}>{title}</Text>
      {detail ? <Text style={styles.emptyDetail}>{detail}</Text> : null}
    </View>
  );
}

function TrackRow({
  track,
  active,
  playing,
  offline,
  offlineDetail,
  downloadProgress,
  onPress,
  onLike,
  onMore,
}: {
  track: Track;
  active: boolean;
  playing: boolean;
  offline: boolean;
  offlineDetail?: DownloadDetail;
  downloadProgress?: number;
  onPress: () => void;
  onLike: () => void;
  onMore: () => void;
}) {
  return (
    <View style={[styles.trackRow, active && styles.trackRowActive]}>
      <Pressable
        accessibilityLabel={`Play ${track.title} by ${track.artist}`}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={({ pressed }) => [styles.trackMain, pressed && styles.pressed]}
      >
        <Artwork track={track} size={52} radius={7} />
        <View style={styles.trackCopy}>
          <View style={styles.trackTitleRow}>
            {active ? <PlaybackIndicator active={playing} /> : null}
            <Text
              numberOfLines={1}
              style={[styles.trackTitle, active && { color: C.signal }]}
            >
              {track.title}
            </Text>
          </View>
          <View style={styles.trackMetaRow}>
            <Ionicons
              name={
                offline
                  ? "arrow-down-circle"
                  : track.onlineOnly
                    ? "radio-outline"
                    : "albums-outline"
              }
              size={13}
              color={offline ? C.signal : C.faint}
            />
            {downloadProgress !== undefined && (
              <Text style={styles.downloadingText}>
                {Math.round(downloadProgress * 100)}%
              </Text>
            )}
            <Text numberOfLines={1} style={styles.trackMeta}>
              {track.artist} · {formatTime(track.duration)}
            </Text>
          </View>
          {offlineDetail ? (
            <Text numberOfLines={1} style={styles.offlineDetail}>
              {offlineDetail.quality}
              {offlineDetail.bitrateKbps
                ? ` · ${offlineDetail.bitrateKbps} kbps`
                : ""}
              {` · ${formatBytes(offlineDetail.size)}`}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <IconButton
        icon={track.liked ? "heart" : "heart-outline"}
        active={track.liked}
        label={track.liked ? "Unlike track" : "Like track"}
        onPress={onLike}
        size={19}
      />
      <IconButton
        icon="ellipsis-horizontal"
        label="More track actions"
        onPress={onMore}
        size={20}
      />
    </View>
  );
}

function RecommendationRow({
  result,
  rank,
  loading,
  disabled,
  onPress,
}: {
  result: RecommendationResult;
  rank: number;
  loading: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityHint={result.reason}
      accessibilityLabel={`Play ${result.title} by ${result.artist} online`}
      accessibilityRole="button"
      accessibilityState={{ busy: loading, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.frequencyRow,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text style={styles.frequencyRank}>
        {String(rank).padStart(2, "0")}
      </Text>
      <Artwork track={result} size={50} radius={4} />
      <View style={styles.frequencyTrackCopy}>
        <Text numberOfLines={1} style={styles.frequencyTrackTitle}>
          {result.title}
        </Text>
        <Text numberOfLines={1} style={styles.frequencyTrackMeta}>
          {result.artist} · {result.genre || "Music"}
        </Text>
      </View>
      <View style={styles.frequencyPlay}>
        {loading ? (
          <ActivityIndicator color={C.signal} size="small" />
        ) : (
          <Ionicons name="play" size={17} color={C.signal} />
        )}
      </View>
    </Pressable>
  );
}

function SignalRail({
  progress = 0.38,
  compact = false,
}: {
  progress?: number;
  compact?: boolean;
}) {
  const bars = [7, 16, 11, 23, 14, 31, 18, 25, 12, 34, 21, 16, 29, 10, 20, 14, 26, 8];
  return (
    <View style={[styles.signalRail, compact && styles.signalRailCompact]}>
      {bars.map((height, index) => {
        const filled = index / bars.length <= progress;
        return (
          <View
            key={`${height}-${index}`}
            style={[
              styles.signalBar,
              { height, backgroundColor: filled ? C.ember : C.signalDark },
            ]}
          />
        );
      })}
    </View>
  );
}

function MusicApp() {
  const insets = useSafeAreaInsets();
  const { height: screenHeight, width: screenWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const player = useAudioPlayer(null, {
    updateInterval: 500,
    keepAudioSessionActive: true,
    preferredForwardBufferDuration: 15,
  });
  const status = useAudioPlayerStatus(player);
  const [hydrated, setHydrated] = useState(false);
  const [connection, setConnection] =
    useState<Connection>(DEFAULT_CONNECTION);
  const [guestMode, setGuestMode] = useState(false);
  const [listener, setListener] = useState<ListenerIdentity | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [onlineTracks, setOnlineTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [offline, setOffline] = useState<Record<string, string>>({});
  const [downloadProgress, setDownloadProgress] = useState<
    Record<string, number>
  >({});
  const [tab, setTab] = useState<Tab>("home");
  const [libraryFilter, setLibraryFilter] =
    useState<LibraryFilter>("all");
  const [genreFilter, setGenreFilter] = useState("All");
  const [librarySort, setLibrarySort] = useState<LibrarySort>("recent");
  const [selectedPlaylist, setSelectedPlaylist] = useState("");
  const [query, setQuery] = useState("");
  const [remoteResults, setRemoteResults] = useState<SearchResult[]>([]);
  const [recommendations, setRecommendations] =
    useState<RecommendationFeed | null>(null);
  const [selectedRecommendation, setSelectedRecommendation] =
    useState("");
  const [recommendationError, setRecommendationError] = useState("");
  const [recommendationsLoading, setRecommendationsLoading] =
    useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [onlineLoading, setOnlineLoading] = useState("");
  const [onlineDownloadLoading, setOnlineDownloadLoading] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [passportError, setPassportError] = useState("");
  const [current, setCurrent] = useState<Track | null>(null);
  const [queue, setQueue] = useState<string[]>([]);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [onlinePlayerOpen, setOnlinePlayerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftConnection, setDraftConnection] =
    useState<Connection>(DEFAULT_CONNECTION);
  const [accountMode, setAccountMode] = useState<AccountMode>("login");
  const [accountName, setAccountName] = useState("");
  const [accountUsername, setAccountUsername] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [trackMenu, setTrackMenu] = useState<Track | null>(null);
  const [playlistPicker, setPlaylistPicker] = useState<Track | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [editingPlaylist, setEditingPlaylist] = useState<Playlist | null>(null);
  const [genreEditor, setGenreEditor] = useState<Track | null>(null);
  const [sleepUntil, setSleepUntil] = useState(0);
  const [bottomChromeHeight, setBottomChromeHeight] = useState(88);
  const finishHandled = useRef(false);
  const notificationPermissionRequested = useRef(false);
  const nowPlayingScroll = useRef<ScrollView>(null);
  const playRequest = useRef(0);
  const refreshRequest = useRef(0);
  const recommendationRequest = useRef(0);
  const searchRequest = useRef(0);
  const listenerSession = useRef(0);
  const authRequest = useRef(0);
  const activeConnection = useRef(connection);
  const activeTracks = useRef(tracks);
  const expiredSession = useRef("");
  const streamRecovery = useRef(false);
  const offlineStorageKey = useRef("");
  const profileStorageKey = useRef("");
  const legacyDownloads = useRef<Record<string, string> | null>(null);
  const legacyRecommendations = useRef<RecommendationProfile | null>(null);
  const navMotion = useRef(new Animated.Value(0)).current;
  const screenMotion = useRef(new Animated.Value(1)).current;
  const libraryFilterMotion = useRef(new Animated.Value(0)).current;
  const searchFocusMotion = useRef(new Animated.Value(0)).current;
  const clearSearchMotion = useRef(new Animated.Value(0)).current;
  const searchResultsMotion = useRef(new Animated.Value(0)).current;
  const searchSweepMotion = useRef(new Animated.Value(0)).current;
  const hasSearchQuery = Boolean(query);
  const deviceListenerId = guestMode ? "guest" : listener?.id || "";
  activeConnection.current = connection;
  activeTracks.current = tracks;

  const commitConnection = (next: Connection) => {
    activeConnection.current = next;
    setConnection(next);
  };

  useEffect(() => {
    const index = tab === "home" ? 0 : tab === "search" ? 1 : 2;
    if (reducedMotion) {
      navMotion.setValue(index);
      screenMotion.setValue(1);
      return;
    }
    Animated.spring(navMotion, {
      damping: 30,
      mass: 0.85,
      stiffness: 300,
      toValue: index,
      useNativeDriver: Platform.OS !== "web",
    }).start();
    screenMotion.setValue(0);
    Animated.timing(screenMotion, {
      duration: 170,
      easing: Easing.out(Easing.cubic),
      toValue: 1,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [navMotion, reducedMotion, screenMotion, tab]);

  useEffect(() => {
    const index =
      libraryFilter === "all" ? 0 : libraryFilter === "liked" ? 1 : 2;
    libraryFilterMotion.stopAnimation();
    if (reducedMotion) {
      libraryFilterMotion.setValue(index);
      return;
    }
    Animated.spring(libraryFilterMotion, {
      damping: 28,
      mass: 0.75,
      stiffness: 300,
      toValue: index,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [libraryFilter, libraryFilterMotion, reducedMotion]);

  useEffect(() => {
    searchFocusMotion.stopAnimation();
    if (reducedMotion) {
      searchFocusMotion.setValue(searchFocused ? 1 : 0);
      return;
    }
    Animated.spring(searchFocusMotion, {
      damping: 24,
      mass: 0.65,
      stiffness: 300,
      toValue: searchFocused ? 1 : 0,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [reducedMotion, searchFocusMotion, searchFocused]);

  useEffect(() => {
    clearSearchMotion.stopAnimation();
    if (!hasSearchQuery) {
      clearSearchMotion.setValue(0);
      return;
    }
    if (reducedMotion) {
      clearSearchMotion.setValue(1);
      return;
    }
    clearSearchMotion.setValue(0.7);
    Animated.spring(clearSearchMotion, {
      damping: 17,
      mass: 0.45,
      stiffness: 440,
      toValue: 1,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [clearSearchMotion, hasSearchQuery, reducedMotion]);

  useEffect(() => {
    searchResultsMotion.stopAnimation();
    if (!remoteResults.length) {
      searchResultsMotion.setValue(0);
      return;
    }
    if (reducedMotion) {
      searchResultsMotion.setValue(1);
      return;
    }
    searchResultsMotion.setValue(0);
    Animated.timing(searchResultsMotion, {
      duration: 210,
      easing: Easing.out(Easing.cubic),
      toValue: 1,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [reducedMotion, remoteResults.length, searchResultsMotion]);

  useEffect(() => {
    searchSweepMotion.stopAnimation();
    if (!searching) {
      searchSweepMotion.setValue(0);
      return;
    }
    if (reducedMotion) {
      searchSweepMotion.setValue(0.5);
      return;
    }
    searchSweepMotion.setValue(0);
    const sweep = Animated.loop(
      Animated.timing(searchSweepMotion, {
        duration: 1100,
        easing: Easing.linear,
        toValue: 1,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    sweep.start();
    return () => sweep.stop();
  }, [reducedMotion, searchSweepMotion, searching]);

  useEffect(() => {
    setAudioModeAsync({
      interruptionMode: "doNotMix",
      playsInSilentMode: true,
      shouldPlayInBackground: true,
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [
          savedServer,
          legacyConnection,
          privateToken,
          savedDownloads,
          savedRecommendations,
          savedMode,
          guestProfile,
          guestDownloads,
        ] = await Promise.all([
          AsyncStorage.getItem(SERVER_KEY),
          AsyncStorage.getItem(LEGACY_SETTINGS_KEY),
          readPrivateToken(),
          AsyncStorage.getItem(LEGACY_DOWNLOADS_KEY),
          AsyncStorage.getItem(LEGACY_RECOMMENDATIONS_KEY),
          AsyncStorage.getItem(LISTENER_MODE_KEY),
          AsyncStorage.getItem(GUEST_PROFILE_KEY),
          AsyncStorage.getItem(GUEST_DOWNLOADS_KEY),
        ]);
        const server = parseStoredJson<{
          baseUrl?: string;
          listener?: ListenerIdentity;
        }>(savedServer, {});
        const legacy = parseStoredJson<Partial<Connection>>(
          legacyConnection,
          {},
        );
        const next = {
          baseUrl:
            String(server.baseUrl || legacy.baseUrl || DEFAULT_CONNECTION.baseUrl)
              .trim()
              .replace(/\/+$/, ""),
          token: String(
            privateToken || legacy.token || "",
          ),
        };
        legacyDownloads.current = parseStoredJson<Record<string, string> | null>(
          savedDownloads,
          null,
        );
        legacyRecommendations.current =
          parseStoredJson<RecommendationProfile | null>(
            savedRecommendations,
            null,
          );
        if (legacyConnection) {
          await Promise.all([
            AsyncStorage.setItem(
              SERVER_KEY,
              JSON.stringify({ baseUrl: next.baseUrl }),
            ),
            writePrivateToken(next.token),
          ]);
          await AsyncStorage.removeItem(LEGACY_SETTINGS_KEY);
        }
        if (next.token && server.listener) {
          const downloadsKey = listenerStorageKey(
            next,
            server.listener.id,
            "downloads",
          );
          const libraryKey = listenerStorageKey(
            next,
            server.listener.id,
            "library-cache",
          );
          const profileKey = listenerStorageKey(
            next,
            server.listener.id,
            "profile-cache",
          );
          const [listenerDownloads, listenerLibrary, listenerProfile] = await Promise.all([
            AsyncStorage.getItem(downloadsKey),
            AsyncStorage.getItem(libraryKey),
            AsyncStorage.getItem(profileKey),
          ]);
          const cached = parseDeviceProfile(
            listenerProfile,
            parseStoredJson<Track[]>(listenerLibrary, []),
          );
          if (mounted) {
            offlineStorageKey.current = downloadsKey;
            profileStorageKey.current = profileKey;
            setOffline(availableDownloads(listenerDownloads));
            setTracks(cached.tracks);
            setPlaylists(cached.playlists);
            setRecommendations(cached.recommendations);
          }
        } else if (!next.token && savedMode === "guest") {
          const cached = parseDeviceProfile(guestProfile);
          if (mounted) {
            offlineStorageKey.current = GUEST_DOWNLOADS_KEY;
            profileStorageKey.current = GUEST_PROFILE_KEY;
            setGuestMode(true);
            setOffline(availableDownloads(guestDownloads));
            setTracks(cached.tracks);
            setPlaylists(cached.playlists);
            setRecommendations(cached.recommendations);
          }
        }
        if (mounted) {
          commitConnection(next);
          setDraftConnection(next);
          if (next.token && server.listener) setListener(server.listener);
        }
      } catch {
        // Keep the development defaults when local credential migration fails.
      } finally {
        if (mounted) setHydrated(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const storageKey = profileStorageKey.current;
    if (!hydrated || !storageKey) return;
    AsyncStorage.setItem(
      storageKey,
      JSON.stringify({ tracks, playlists, recommendations }),
    ).catch(() => undefined);
  }, [hydrated, playlists, recommendations, tracks]);

  const loadRecommendations = useCallback(
    async (nextConnection: Connection, showLoading = true) => {
      const request = ++recommendationRequest.current;
      if (showLoading) setRecommendationsLoading(true);
      try {
        const feed = nextConnection.token
          ? await musicApi.recommendations(nextConnection)
          : await musicApi.guestRecommendations(
              nextConnection,
              activeTracks.current,
            );
        if (request !== recommendationRequest.current) return;
        setRecommendations(feed);
        setRecommendationError("");
      } catch {
        if (request !== recommendationRequest.current) return;
        setRecommendationError("Recommendations unavailable.");
      } finally {
        if (showLoading && request === recommendationRequest.current) {
          setRecommendationsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const sections = recommendations?.sections || [];
    const first = sections[0];
    if (
      first &&
      !sections.some((section) => section.id === selectedRecommendation)
    ) {
      setSelectedRecommendation(first.id);
    }
  }, [recommendations, selectedRecommendation]);

  const refresh = useCallback(
    async (nextConnection = connection, quiet = false) => {
      const request = ++refreshRequest.current;
      if (!quiet) setRefreshing(true);
      if (!quiet) setRecommendationsLoading(true);
      try {
        const { listener: nextListener } = await musicApi.me(nextConnection);
        if (request !== refreshRequest.current) return;
        setListener(nextListener);
        setConnected(true);
        setError("");
        AsyncStorage.setItem(
          SERVER_KEY,
          JSON.stringify({
            baseUrl: nextConnection.baseUrl,
            listener: nextListener,
          }),
        ).catch(() => undefined);
        if (nextListener.needsPassword) {
          setAccountMode("claim");
          setAccountName(nextListener.name);
          setAccountUsername(nextListener.username || "");
          setSettingsOpen(true);
          return;
        }

        const downloadsKey = listenerStorageKey(
          nextConnection,
          nextListener.id,
          "downloads",
        );
        const profileKey = listenerStorageKey(
          nextConnection,
          nextListener.id,
          "profile-cache",
        );
        const migrationKey = listenerStorageKey(
          nextConnection,
          nextListener.id,
          "recommendations-migrated",
        );
        let savedDownloads = await AsyncStorage.getItem(downloadsKey);
        if (
          !savedDownloads &&
          legacyDownloads.current &&
          nextListener.id === "owner"
        ) {
          savedDownloads = JSON.stringify(legacyDownloads.current);
          await AsyncStorage.setItem(downloadsKey, savedDownloads);
          legacyDownloads.current = null;
          await AsyncStorage.removeItem(LEGACY_DOWNLOADS_KEY);
        }
        const existingDownloads = availableDownloads(savedDownloads);
        offlineStorageKey.current = downloadsKey;
        profileStorageKey.current = profileKey;

        const migrationDone = await AsyncStorage.getItem(migrationKey);
        if (
          !migrationDone &&
          legacyRecommendations.current &&
          nextListener.id === "owner"
        ) {
          try {
            await musicApi.importRecommendations(
              nextConnection,
              legacyRecommendations.current,
            );
            await AsyncStorage.setItem(migrationKey, "1");
            legacyRecommendations.current = null;
            await AsyncStorage.removeItem(LEGACY_RECOMMENDATIONS_KEY);
          } catch {
            // Keep the legacy profile so a temporary outage can retry later.
          }
        }

        const [libraryResult, feedResult] = await Promise.allSettled([
          Promise.all([
            musicApi.tracks(nextConnection),
            musicApi.playlists(nextConnection),
          ]),
          musicApi.recommendations(nextConnection),
        ]);
        if (request !== refreshRequest.current) return;
        setOffline(existingDownloads);
        if (libraryResult.status === "fulfilled") {
          const [trackData, playlistData] = libraryResult.value;
          setTracks(trackData.tracks);
          setPlaylists(playlistData.playlists);
        } else {
          throw libraryResult.reason;
        }
        if (feedResult.status === "fulfilled") {
          setRecommendations(feedResult.value);
          setRecommendationError("");
        } else {
          setRecommendationError(
            "Recommendations unavailable.",
          );
        }
      } catch (reason) {
        if (request !== refreshRequest.current) return;
        if (reason instanceof ApiError && reason.status === 401) {
          await deletePrivateToken().catch(() => undefined);
          resetListenerSession();
          const signedOut = { baseUrl: nextConnection.baseUrl, token: "" };
          commitConnection(signedOut);
          setDraftConnection(signedOut);
          setAccountMode("login");
          setPassportError("Your session ended. Sign in to tune back in.");
          setSettingsOpen(true);
        } else {
          setConnected(false);
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not reach your music server",
          );
        }
      } finally {
        if (request === refreshRequest.current) {
          setRefreshing(false);
          setRecommendationsLoading(false);
        }
      }
    },
    [connection],
  );

  useEffect(() => {
    if (!hydrated) return;
    if (connection.token) refresh(connection);
    else if (guestMode) {
      setSettingsOpen(false);
      musicApi
        .health(connection)
        .then(() => setConnected(true))
        .catch(() => setConnected(false));
    } else {
      setConnected(false);
      setAccountMode("login");
      setSettingsOpen(true);
    }
  }, [connection, guestMode, hydrated, refresh]);

  useEffect(() => {
    if (!hydrated || !guestMode) return;
    const timer = setTimeout(
      () => loadRecommendations(connection, false),
      250,
    );
    return () => clearTimeout(timer);
  }, [connection.baseUrl, guestMode, hydrated, loadRecommendations, tracks]);

  useEffect(() => {
    if (!sleepUntil) return;
    const remaining = sleepUntil - Date.now();
    if (remaining <= 0) {
      player.pause();
      setSleepUntil(0);
      return;
    }
    const timer = setTimeout(() => {
      player.pause();
      setSleepUntil(0);
    }, remaining);
    return () => clearTimeout(timer);
  }, [player, sleepUntil]);

  useEffect(() => {
    if (!nowPlayingOpen) return;
    const frame = requestAnimationFrame(() => {
      nowPlayingScroll.current?.scrollTo({ animated: false, y: 0 });
    });
    return () => cancelAnimationFrame(frame);
  }, [nowPlayingOpen]);

  const trackById = useMemo(
    () =>
      new Map(
        [...tracks, ...onlineTracks].map((track) => [track.id, track]),
      ),
    [onlineTracks, tracks],
  );
  const downloadDetails = useMemo(() => {
    const details: Record<string, DownloadDetail> = {};
    if (Platform.OS === "web") return details;
    for (const [id, uri] of Object.entries(offline)) {
      try {
        const file = new File(uri);
        const size = file.exists ? Number(file.size || 0) : 0;
        const track = trackById.get(id);
        const bitrateKbps =
          size > 0 && track?.duration
            ? Math.round((size * 8) / track.duration / 1000)
            : Number(track?.bitrateKbps || 0);
        details[id] = {
          bitrateKbps,
          quality: qualityLabel(bitrateKbps),
          size,
        };
      } catch {
        details[id] = { bitrateKbps: 0, quality: "Source", size: 0 };
      }
    }
    return details;
  }, [offline, trackById]);
  const downloadedBytes = useMemo(
    () =>
      Object.values(downloadDetails).reduce(
        (total, detail) => total + detail.size,
        0,
      ),
    [downloadDetails],
  );
  const availableStorage =
    Platform.OS === "web" ? 0 : Number(Paths.availableDiskSpace || 0);

  const audioSource = useCallback(
    async (track: Track) => {
      if (offline[track.id]) {
        return { uri: offline[track.id], name: track.title };
      }
      if (track.onlineOnly) {
        if (!track.streamUrl) {
          throw new Error("This live source needs to be tuned again.");
        }
        return {
          uri: absoluteUrl(connection, track.streamUrl),
          name: track.title,
        };
      }
      if (Platform.OS === "web") {
        const ticket = await musicApi.streamTicket(connection, track.id);
        return { uri: absoluteUrl(connection, ticket.url), name: track.title };
      }
      return {
        uri: absoluteUrl(connection, track.streamUrl),
        headers: authHeaders(connection),
        name: track.title,
      };
    },
    [connection, offline],
  );

  const rememberOnlineTrack = useCallback(
    async (track: Track) => {
      if (!track.onlineOnly) return track;
      const session = listenerSession.current;
      const existing = activeTracks.current.find((item) => item.id === track.id);
      const saved = connection.token
        ? (await musicApi.saveTrack(connection, track)).track
        : {
            ...cacheableTrack(track),
            liked: existing?.liked ?? track.liked,
            playCount: existing?.playCount ?? track.playCount,
            lastPlayed: existing?.lastPlayed ?? track.lastPlayed,
            genre: existing?.genre || track.genre,
          };
      if (session !== listenerSession.current) return track;
      const playable = {
        ...saved,
        streamUrl: track.streamUrl,
        downloadUrl: track.downloadUrl,
        embedUrl: track.embedUrl,
        fallbackEmbedUrl: track.fallbackEmbedUrl,
        fileExtension: track.fileExtension || saved.fileExtension,
        bitrateKbps: track.bitrateKbps || saved.bitrateKbps,
      };
      setTracks((items) => {
        return [
          ...items.filter((item) => item.id !== saved.id),
          saved,
        ];
      });
      setOnlineTracks((items) => [
        ...items.filter(
          (item) => item.id !== track.id && item.id !== playable.id,
        ),
        playable,
      ]);
      if (track.id !== playable.id) {
        setQueue((items) =>
          items.map((id) => (id === track.id ? playable.id : id)),
        );
      }
      setCurrent((item) =>
        item && (item.id === track.id || item.id === playable.id)
          ? playable
          : item,
      );
      return playable;
    },
    [connection],
  );

  const recordLocalPlay = useCallback(
    (playable: Track) => {
      const playedAt = Date.now() / 1000;
      setTracks((items) => {
        const existing = items.find((item) => item.id === playable.id);
        const updated = guestMode || !existing
          ? {
              ...cacheableTrack(playable),
              liked: existing?.liked ?? playable.liked,
              genre: existing?.genre || playable.genre,
              playCount: Number(existing?.playCount || 0) + 1,
              lastPlayed: playedAt,
            }
          : {
              ...existing!,
              playCount: existing!.playCount + 1,
              lastPlayed: playedAt,
            };
        return [
          ...items.filter((item) => item.id !== playable.id),
          updated,
        ];
      });
      setCurrent((item) =>
        item?.id === playable.id
          ? {
              ...item,
              playCount: item.playCount + 1,
              lastPlayed: playedAt,
            }
          : item,
      );
    },
    [guestMode],
  );

  const playTrack = useCallback(
    async (track: Track, context?: Track[], recordHistory = true) => {
      const session = listenerSession.current;
      if (
        Platform.OS === "android" &&
        !notificationPermissionRequested.current
      ) {
        notificationPermissionRequested.current = true;
        requestNotificationPermissionsAsync().catch(() => undefined);
      }
      if (context) setQueue(context.map((item) => item.id));
      else setQueue((items) => (items.includes(track.id) ? items : [...items, track.id]));
      const request = ++playRequest.current;
      try {
        let playable = track;
        if (
          track.onlineOnly &&
          !offline[track.id] &&
          !track.streamUrl &&
          !track.embedUrl
        ) {
          const resolved = await musicApi.playOnline(connection, track);
          playable = resolved.track;
          setOnlineTracks((items) => [
            ...items.filter((item) => item.id !== playable.id),
            playable,
          ]);
        }
        if (
          request !== playRequest.current ||
          session !== listenerSession.current
        ) {
          return;
        }
        if (playable.embedUrl) {
          player.pause();
          setCurrent(playable);
          setQueue([playable.id]);
          setOnlinePlayerOpen(true);
          if (recordHistory) {
            recordLocalPlay(playable);
            if (connection.token) {
              musicApi
                .recordPlay(connection, playable)
                .then(() => loadRecommendations(connection, false))
                .catch(() => undefined);
            }
          }
          return;
        }
        const source = await audioSource(playable);
        if (
          request !== playRequest.current ||
          session !== listenerSession.current
        ) {
          return;
        }
        setCurrent(playable);
        player.replace(source);
        player.setActiveForLockScreen(true, {
          title: playable.title,
          artist: playable.artist,
          albumTitle: playable.onlineOnly
            ? "Nocturne · Online"
            : "Nocturne · Library",
          artworkUrl: playable.artworkUrl || undefined,
        }, {
          showSeekBackward: true,
          showSeekForward: true,
        });
        player.play();
        if (recordHistory) {
          recordLocalPlay(playable);
          if (connection.token) {
            musicApi
              .recordPlay(connection, playable)
              .then(() => loadRecommendations(connection, false))
              .catch(() => undefined);
          }
        }
      } catch (reason) {
        if (session !== listenerSession.current) return;
        setError(reason instanceof Error ? reason.message : "Track could not be played");
      }
    },
    [
      audioSource,
      connection,
      loadRecommendations,
      offline,
      player,
      recordLocalPlay,
    ],
  );

  const goNext = useCallback(
    (forceRepeat = false) => {
      if (!current || !queue.length) return;
      if (repeat === "one" && !forceRepeat) {
        player.seekTo(0);
        player.play();
        return;
      }
      const index = queue.indexOf(current.id);
      const nextIndex = shuffle
        ? Math.floor(Math.random() * queue.length)
        : index + 1;
      const wrapped = nextIndex >= queue.length;
      if (wrapped && repeat !== "all") {
        player.pause();
        return;
      }
      const id = queue[wrapped ? 0 : nextIndex];
      const next = id ? trackById.get(id) : undefined;
      if (next) playTrack(next);
    },
    [current, playTrack, player, queue, repeat, shuffle, trackById],
  );

  const goPrevious = useCallback(() => {
    if (!current || !queue.length) return;
    if (status.currentTime > 4) {
      player.seekTo(0);
      return;
    }
    const index = queue.indexOf(current.id);
    const id = queue[(index - 1 + queue.length) % queue.length];
    const previous = id ? trackById.get(id) : undefined;
    if (previous) playTrack(previous);
  }, [current, playTrack, player, queue, status.currentTime, trackById]);

  useEffect(() => {
    if (status.didJustFinish && !finishHandled.current) {
      finishHandled.current = true;
      goNext();
    } else if (!status.didJustFinish) {
      finishHandled.current = false;
    }
  }, [goNext, status.didJustFinish]);

  useEffect(() => {
    if (!status.error) {
      streamRecovery.current = false;
      return;
    }
    if (
      !current?.onlineOnly ||
      current.embedUrl ||
      offline[current.id] ||
      streamRecovery.current
    ) {
      return;
    }
    streamRecovery.current = true;
    const session = listenerSession.current;
    let cancelled = false;
    (async () => {
      try {
        const { track } = await musicApi.playOnline(connection, current);
        if (cancelled || session !== listenerSession.current) return;
        setOnlineTracks((items) => [
          ...items.filter((item) => item.id !== track.id),
          track,
        ]);
        await playTrack(track, undefined, false);
      } catch {
        if (cancelled || session !== listenerSession.current) return;
        if (current.fallbackEmbedUrl) {
          const fallback = {
            ...current,
            embedUrl: current.fallbackEmbedUrl,
            streamUrl: "",
            downloadUrl: "",
          };
          setCurrent(fallback);
          setOnlineTracks((items) =>
            items.map((item) => (item.id === fallback.id ? fallback : item)),
          );
          setOnlinePlayerOpen(true);
        } else {
          setError("The live source expired and could not be tuned again.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connection, current, offline, playTrack, status.error]);

  const togglePlayback = () => {
    if (!current) {
      if (tracks[0]) playTrack(tracks[0], tracks);
      return;
    }
    if (current.embedUrl) {
      setOnlinePlayerOpen(true);
      return;
    }
    if (status.playing) player.pause();
    else player.play();
  };

  const toggleLiked = async (track: Track) => {
    const session = listenerSession.current;
    try {
      const target = track.onlineOnly
        ? await rememberOnlineTrack(track)
        : track;
      if (session !== listenerSession.current) return;
      const liked = !target.liked;
      setTracks((items) =>
        items.map((item) =>
          item.id === target.id ? { ...item, liked } : item,
        ),
      );
      setCurrent((item) =>
        item?.id === target.id ? { ...item, liked } : item,
      );
      if (connection.token) {
        await musicApi.setLiked(connection, target.id, liked);
      }
    } catch (reason) {
      if (session !== listenerSession.current) return;
      setError(reason instanceof Error ? reason.message : "Like was not saved");
      if (connection.token) refresh(connection, true);
    }
  };

  const setTrackGenre = async (track: Track, genre: string) => {
    const session = listenerSession.current;
    setGenreEditor(null);
    try {
      const target = track.onlineOnly
        ? await rememberOnlineTrack(track)
        : track;
      if (session !== listenerSession.current) return;
      setTracks((items) =>
        items.map((item) =>
          item.id === target.id ? { ...item, genre } : item,
        ),
      );
      setCurrent((item) =>
        item?.id === target.id ? { ...item, genre } : item,
      );
      if (connection.token) {
        await musicApi.setGenre(connection, target.id, genre);
      }
    } catch (reason) {
      if (session !== listenerSession.current) return;
      setError(reason instanceof Error ? reason.message : "Genre was not saved");
      if (connection.token) refresh(connection, true);
    }
  };

  const saveOffline = async (track: Track) => {
    if (Platform.OS === "web") {
      Alert.alert(
        "Native app feature",
        "Offline downloads are available in the Android and iOS builds.",
      );
      return;
    }
    if (!deviceListenerId) return;
    if (!track.downloadUrl) {
      Alert.alert(
        "Download unavailable",
        "This source can be played live, but it does not offer a downloadable audio file.",
      );
      return;
    }
    const session = listenerSession.current;
    const storageKey = offlineStorageKey.current;
    const existingOffline = offline;
    try {
      const directory = new Directory(
        Paths.document,
        "nocturne-downloads",
        safeFilePart(serverHost(connection.baseUrl), "server"),
        safeFilePart(deviceListenerId, "listener"),
      );
      directory.create({ idempotent: true, intermediates: true });
      const extension = safeFilePart(track.fileExtension || "m4a", "m4a");
      const destination = new File(
        directory,
        `${safeFilePart(track.id, "track")}.${extension}`,
      );
      setDownloadProgress((items) => ({ ...items, [track.id]: 0 }));
      const downloaded = await File.downloadFileAsync(
        absoluteUrl(connection, track.downloadUrl),
        destination,
        {
          headers: connection.token ? authHeaders(connection) : {},
          idempotent: true,
          onProgress: ({ bytesWritten, totalBytes }) => {
            if (
              totalBytes > 0 &&
              session === listenerSession.current
            ) {
              setDownloadProgress((items) => ({
                ...items,
                [track.id]: bytesWritten / totalBytes,
              }));
            }
          },
        },
      );
      const next = { ...existingOffline, [track.id]: downloaded.uri };
      if (storageKey) {
        await AsyncStorage.setItem(
          storageKey,
          JSON.stringify(next),
        );
      }
      if (session === listenerSession.current) setOffline(next);
    } catch (reason) {
      if (session !== listenerSession.current) return;
      Alert.alert(
        "Download failed",
        reason instanceof Error ? reason.message : "The track could not be saved",
      );
    } finally {
      if (session !== listenerSession.current) return;
      setDownloadProgress((items) => {
        const next = { ...items };
        delete next[track.id];
        return next;
      });
    }
  };

  const removeOffline = async (track: Track) => {
    const storageKey = offlineStorageKey.current;
    const uri = offline[track.id];
    if (uri && Platform.OS !== "web") {
      const file = new File(uri);
      if (file.exists) file.delete();
    }
    const next = { ...offline };
    delete next[track.id];
    setOffline(next);
    if (storageKey) {
      await AsyncStorage.setItem(
        storageKey,
        JSON.stringify(next),
      );
    }
  };

  const clearOffline = () => {
    const entries = Object.entries(offline);
    if (!entries.length) return;
    Alert.alert(
      "Clear downloads?",
      `${entries.length} ${entries.length === 1 ? "song" : "songs"} · ${formatBytes(downloadedBytes)}`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            const session = listenerSession.current;
            const storageKey = offlineStorageKey.current;
            if (Platform.OS !== "web") {
              for (const [, uri] of entries) {
                try {
                  const file = new File(uri);
                  if (file.exists) file.delete();
                } catch {
                  // Continue clearing the remaining app-private copies.
                }
              }
            }
            if (storageKey) await AsyncStorage.setItem(storageKey, "{}");
            if (session === listenerSession.current) setOffline({});
          },
        },
      ],
    );
  };

  const removeSavedTrack = async (track: Track) => {
    const session = listenerSession.current;
    setTrackMenu(null);
    try {
      if (connection.token) {
        await musicApi.deleteSavedTrack(connection, track.id);
      }
      if (session !== listenerSession.current) return;
      setTracks((items) => {
        return items.filter((item) => item.id !== track.id);
      });
      setPlaylists((items) =>
        items.map((playlist) => {
          if (!playlist.trackIds.includes(track.id)) return playlist;
          const trackIds = playlist.trackIds.filter((id) => id !== track.id);
          return { ...playlist, count: trackIds.length, trackIds };
        }),
      );
      setQueue((items) => items.filter((id) => id !== track.id));
    } catch (reason) {
      if (session !== listenerSession.current) return;
      setError(
        reason instanceof Error ? reason.message : "Track was not removed",
      );
    }
  };

  const downloadToPhone = async (item: Track | SearchResult) => {
    if (Platform.OS === "web") {
      Alert.alert(
        "Made for the phone app",
        "Downloads are available in the Android and iOS app.",
      );
      return;
    }
    if (onlineDownloadLoading) return;
    const session = listenerSession.current;
    setOnlineDownloadLoading(item.id);
    setError("");
    try {
      let track: Track;
      if (!("onlineOnly" in item) || item.onlineOnly) {
        const resolved = await musicApi.playOnline(connection, item);
        if (session !== listenerSession.current) return;
        track = await rememberOnlineTrack(resolved.track);
      } else {
        track = item;
      }
      if (session !== listenerSession.current) return;
      await saveOffline(track);
    } catch (reason) {
      if (session !== listenerSession.current) return;
      Alert.alert(
        "Download failed",
        reason instanceof Error
          ? reason.message
          : "This source could not be downloaded.",
      );
    } finally {
      if (session === listenerSession.current) setOnlineDownloadLoading("");
    }
  };

  const runRemoteSearch = async () => {
    const session = listenerSession.current;
    const trimmed = query.trim();
    if (!trimmed) return;
    const request = ++searchRequest.current;
    Keyboard.dismiss();
    setSearching(true);
    setSearchError("");
    setSearchedQuery(trimmed);
    try {
      const data = await musicApi.search(connection, trimmed);
      if (
        session !== listenerSession.current ||
        request !== searchRequest.current
      ) {
        return;
      }
      setRemoteResults(data.results);
    } catch (reason) {
      if (
        session !== listenerSession.current ||
        request !== searchRequest.current
      ) {
        return;
      }
      setRemoteResults([]);
      setSearchError(
        reason instanceof Error ? reason.message : "Online search failed",
      );
    } finally {
      if (
        session === listenerSession.current &&
        request === searchRequest.current
      ) {
        setSearching(false);
      }
    }
  };

  const playOnline = async (result: SearchResult) => {
    if (onlineLoading) return;
    const session = listenerSession.current;
    setOnlineLoading(result.id);
    setError("");
    try {
      const { track } = await musicApi.playOnline(connection, result);
      if (session !== listenerSession.current) return;
      setOnlineTracks((items) => [
        ...items.filter((item) => item.id !== track.id),
        track,
      ]);
      await playTrack(track, [track]);
    } catch (reason) {
      if (session !== listenerSession.current) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Online track could not be played",
      );
    } finally {
      if (session === listenerSession.current) setOnlineLoading("");
    }
  };

  const createNewPlaylist = async () => {
    const session = listenerSession.current;
    const name = newPlaylistName.trim();
    if (!name) return;
    try {
      if (editingPlaylist) {
        const playlist = connection.token
          ? (
              await musicApi.renamePlaylist(
                connection,
                editingPlaylist.id,
                name,
              )
            ).playlist
          : { ...editingPlaylist, name };
        if (session !== listenerSession.current) return;
        setPlaylists((items) =>
          items.map((item) => (item.id === playlist.id ? playlist : item)),
        );
        setEditingPlaylist(null);
        setNewPlaylistName("");
        setCreatingPlaylist(false);
        return;
      }
      const playlist = connection.token
        ? (await musicApi.createPlaylist(connection, name)).playlist
        : localPlaylist(name);
      if (session !== listenerSession.current) return;
      setPlaylists((items) => [...items, playlist]);
      setNewPlaylistName("");
      setCreatingPlaylist(false);
    } catch (reason) {
      if (session !== listenerSession.current) return;
      setError(
        reason instanceof Error
          ? reason.message
          : editingPlaylist
            ? "Playlist was not renamed"
            : "Playlist was not created",
      );
    }
  };

  const editPlaylist = (playlist: Playlist) => {
    setEditingPlaylist(playlist);
    setNewPlaylistName(playlist.name);
    setCreatingPlaylist(true);
  };

  const deletePlaylist = (playlist: Playlist) => {
    Alert.alert("Delete playlist?", playlist.name, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const session = listenerSession.current;
          try {
            if (connection.token) {
              await musicApi.deletePlaylist(connection, playlist.id);
            }
            if (session !== listenerSession.current) return;
            setPlaylists((items) =>
              items.filter((item) => item.id !== playlist.id),
            );
            if (selectedPlaylist === playlist.id) setSelectedPlaylist("");
            if (editingPlaylist?.id === playlist.id) {
              setEditingPlaylist(null);
              setNewPlaylistName("");
              setCreatingPlaylist(false);
            }
          } catch (reason) {
            if (session !== listenerSession.current) return;
            setError(
              reason instanceof Error
                ? reason.message
                : "Playlist was not deleted",
            );
          }
        },
      },
    ]);
  };

  const addTrackToPlaylist = async (playlist: Playlist, track: Track) => {
    const session = listenerSession.current;
    const target = track.onlineOnly
      ? await rememberOnlineTrack(track)
      : track;
    if (session !== listenerSession.current) return;
    if (connection.token) {
      await musicApi.addToPlaylist(connection, playlist.id, target.id);
    }
    if (session !== listenerSession.current) return;
    setPlaylists((items) =>
      items.map((item) =>
        item.id === playlist.id && !item.trackIds.includes(target.id)
          ? {
              ...item,
              count: item.count + 1,
              trackIds: [...item.trackIds, target.id],
            }
          : item,
      ),
    );
    setPlaylistPicker(null);
  };

  const removeFromSelectedPlaylist = async (track: Track) => {
    if (!selectedPlaylist) return;
    const session = listenerSession.current;
    if (connection.token) {
      await musicApi.removeFromPlaylist(
        connection,
        selectedPlaylist,
        track.id,
      );
    }
    if (session !== listenerSession.current) return;
    setPlaylists((items) =>
      items.map((item) =>
        item.id === selectedPlaylist
          ? {
              ...item,
              count: Math.max(0, item.count - 1),
              trackIds: item.trackIds.filter((id) => id !== track.id),
            }
          : item,
      ),
    );
    setTrackMenu(null);
  };

  const resetListenerSession = () => {
    listenerSession.current += 1;
    player.pause();
    player.replace(null);
    playRequest.current += 1;
    refreshRequest.current += 1;
    recommendationRequest.current += 1;
    offlineStorageKey.current = "";
    profileStorageKey.current = "";
    setGuestMode(false);
    setListener(null);
    setConnected(false);
    setTracks([]);
    setOnlineTracks([]);
    setPlaylists([]);
    setOffline({});
    setDownloadProgress({});
    setRemoteResults([]);
    setQuery("");
    setSearchError("");
    setSearchedQuery("");
    searchRequest.current += 1;
    setSearching(false);
    setOnlineLoading("");
    setOnlineDownloadLoading("");
    setRefreshing(false);
    setRecommendationsLoading(false);
    setRecommendations(null);
    setCurrent(null);
    setQueue([]);
    setSelectedPlaylist("");
    setLibraryFilter("all");
    setGenreFilter("All");
    setSelectedRecommendation("");
    setTrackMenu(null);
    setPlaylistPicker(null);
    setGenreEditor(null);
    setNewPlaylistName("");
    setCreatingPlaylist(false);
    setEditingPlaylist(null);
    setNowPlayingOpen(false);
    setOnlinePlayerOpen(false);
    setSleepUntil(0);
    setConnecting(false);
    setError("");
    setPassportError("");
    setRecommendationError("");
  };

  const continueAsGuest = async () => {
    const baseUrl = (
      draftConnection.baseUrl ||
      connection.baseUrl ||
      DEFAULT_CONNECTION.baseUrl
    )
      .trim()
      .replace(/\/+$/, "");
    try {
      const parsed = new URL(baseUrl);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error();
    } catch {
      setPassportError("Enter a complete HTTP or HTTPS server address.");
      return;
    }

    resetListenerSession();
    const session = listenerSession.current;
    const [storedProfile, storedDownloads] = await Promise.all([
      AsyncStorage.getItem(GUEST_PROFILE_KEY),
      AsyncStorage.getItem(GUEST_DOWNLOADS_KEY),
    ]).catch(() => [null, null] as const);
    if (session !== listenerSession.current) return;
    const cached = parseDeviceProfile(storedProfile);
    const guestConnection = { baseUrl, token: "" };
    offlineStorageKey.current = GUEST_DOWNLOADS_KEY;
    profileStorageKey.current = GUEST_PROFILE_KEY;
    commitConnection(guestConnection);
    setDraftConnection(guestConnection);
    setGuestMode(true);
    setTracks(cached.tracks);
    setPlaylists(cached.playlists);
    setRecommendations(cached.recommendations);
    setOffline(availableDownloads(storedDownloads));
    setSettingsOpen(false);
    setError("");
    setPassportError("");
    void Promise.all([
      deletePrivateToken(),
      AsyncStorage.setItem(LISTENER_MODE_KEY, "guest"),
      AsyncStorage.setItem(SERVER_KEY, JSON.stringify({ baseUrl })),
    ]).catch(() => undefined);
    AccessibilityInfo.announceForAccessibility(
      "Guest mode. Your listening data stays on this device.",
    );
  };

  useEffect(() => {
    return setUnauthorizedHandler((failedConnection) => {
      const active = activeConnection.current;
      const sessionKey = `${failedConnection.baseUrl}\u0000${failedConnection.token}`;
      if (
        !failedConnection.token ||
        failedConnection.baseUrl !== active.baseUrl ||
        failedConnection.token !== active.token ||
        expiredSession.current === sessionKey
      ) {
        return;
      }

      expiredSession.current = sessionKey;
      const signedOut = { baseUrl: active.baseUrl, token: "" };
      resetListenerSession();
      commitConnection(signedOut);
      setDraftConnection(signedOut);
      setAccountMode("login");
      setAccountPassword("");
      setPasswordVisible(false);
      setPassportError("Your session ended. Sign in to tune back in.");
      setSettingsOpen(true);
      void Promise.all([
        deletePrivateToken(),
        AsyncStorage.setItem(
          SERVER_KEY,
          JSON.stringify({ baseUrl: active.baseUrl }),
        ),
        AsyncStorage.removeItem(LEGACY_SETTINGS_KEY),
        AsyncStorage.removeItem(LISTENER_MODE_KEY),
      ]).catch(() => undefined);
      AccessibilityInfo.announceForAccessibility(
        "Your session ended. Sign in again.",
      );
    });
  }, [connection.baseUrl, connection.token]);

  const authenticate = async () => {
    if (connecting) return;
    const baseUrl = draftConnection.baseUrl.trim().replace(/\/+$/, "");
    const username = accountUsername.trim().toLocaleLowerCase();
    const displayName = accountName.trim();
    if (!baseUrl || !username || !accountPassword) {
      setPassportError("Enter the server, username, and password.");
      return;
    }
    if ((accountMode === "signup" || accountMode === "claim") && !displayName) {
      setPassportError("Enter a name.");
      return;
    }
    try {
      const parsed = new URL(baseUrl);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error();
    } catch {
      setPassportError("Enter a complete HTTP or HTTPS server address.");
      return;
    }
    const request = ++authRequest.current;
    const upgradingGuest = guestMode && accountMode === "signup";
    const guestSnapshot = upgradingGuest
      ? { tracks: [...tracks], playlists: [...playlists], recommendations }
      : null;
    const guestDownloads = upgradingGuest ? { ...offline } : null;
    setConnecting(true);
    setPassportError("");
    try {
      const credentials = { username, password: accountPassword };
      const session =
        accountMode === "login"
          ? await musicApi.login(baseUrl, credentials)
          : accountMode === "claim"
            ? await musicApi.claim(
                { baseUrl, token: connection.token },
                { ...credentials, displayName },
              )
            : await musicApi.signup(
                baseUrl,
                { ...credentials, displayName },
                guestSnapshot
                  ? {
                      tracks: guestSnapshot.tracks,
                      playlists: guestSnapshot.playlists,
                    }
                  : undefined,
              );
      if (request !== authRequest.current) return;
      const next = { baseUrl, token: session.token };
      const accountProfileKey = listenerStorageKey(
        next,
        session.listener.id,
        "profile-cache",
      );
      const accountDownloadsKey = listenerStorageKey(
        next,
        session.listener.id,
        "downloads",
      );
      await Promise.all([
        AsyncStorage.setItem(
          SERVER_KEY,
          JSON.stringify({ baseUrl, listener: session.listener }),
        ),
        writePrivateToken(session.token),
        AsyncStorage.setItem(LISTENER_MODE_KEY, "account"),
        ...(guestSnapshot
          ? [
              AsyncStorage.setItem(
                accountProfileKey,
                JSON.stringify(guestSnapshot),
              ),
              AsyncStorage.setItem(
                accountDownloadsKey,
                JSON.stringify(guestDownloads),
              ),
            ]
          : []),
      ]);
      if (request !== authRequest.current) return;
      if (guestSnapshot) {
        await Promise.all([
          AsyncStorage.removeItem(GUEST_PROFILE_KEY),
          AsyncStorage.removeItem(GUEST_DOWNLOADS_KEY),
        ]).catch(() => undefined);
      }
      if (request !== authRequest.current) return;
      resetListenerSession();
      profileStorageKey.current = accountProfileKey;
      offlineStorageKey.current = accountDownloadsKey;
      commitConnection(next);
      setDraftConnection(next);
      setListener(session.listener);
      if (guestSnapshot) {
        setTracks(guestSnapshot.tracks);
        setPlaylists(guestSnapshot.playlists);
        setRecommendations(guestSnapshot.recommendations);
        setOffline(guestDownloads || {});
      }
      setAccountMode("login");
      setAccountName(session.listener.name);
      setAccountUsername(session.listener.username);
      setAccountPassword("");
      setPasswordVisible(false);
      setSettingsOpen(false);
      AccessibilityInfo.announceForAccessibility(
        `${session.listener.name} account ready`,
      );
    } catch (reason) {
      if (request !== authRequest.current) return;
      setPassportError(
        reason instanceof Error
          ? reason.message
          : "The account could not be verified.",
      );
    } finally {
      if (request === authRequest.current) setConnecting(false);
    }
  };

  const signOut = async () => {
    const request = ++authRequest.current;
    const previous = connection;
    expiredSession.current = `${previous.baseUrl}\u0000${previous.token}`;
    setConnecting(true);
    const revoke = musicApi.logout(previous).catch(() => undefined);
    await Promise.all([
      deletePrivateToken(),
      AsyncStorage.setItem(
        SERVER_KEY,
        JSON.stringify({ baseUrl: previous.baseUrl }),
      ),
      AsyncStorage.removeItem(LISTENER_MODE_KEY),
    ]).catch(() => undefined);
    if (request !== authRequest.current) return;
    resetListenerSession();
    const signedOut = { baseUrl: previous.baseUrl, token: "" };
    commitConnection(signedOut);
    setDraftConnection(signedOut);
    setAccountMode("login");
    setAccountName("");
    setAccountUsername("");
    setAccountPassword("");
    setSettingsOpen(true);
    setConnecting(false);
    void revoke;
  };

  const openAccount = () => {
    setDraftConnection(connection);
    setPassportError("");
    setAccountName(listener?.name || "");
    setAccountUsername(listener?.username || "");
    setAccountPassword("");
    setPasswordVisible(false);
    setAccountMode(
      listener?.needsPassword ? "claim" : guestMode ? "signup" : "login",
    );
    setSettingsOpen(true);
  };

  const recent = useMemo(
    () =>
      [...tracks]
        .sort(
          (a, b) =>
            b.lastPlayed - a.lastPlayed ||
            b.playCount - a.playCount ||
            b.addedAt - a.addedAt,
        )
        .slice(0, 8),
    [tracks],
  );
  const liked = useMemo(() => tracks.filter((track) => track.liked), [tracks]);
  const localResults = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return tracks.slice(0, 8);
    return tracks.filter((track) =>
      `${track.title} ${track.artist}`.toLocaleLowerCase().includes(needle),
    );
  }, [query, tracks]);
  const availableGenres = useMemo(
    () => [
      "All",
      ...Array.from(new Set(tracks.map((track) => track.genre))).sort((a, b) =>
        a.localeCompare(b),
      ),
    ],
    [tracks],
  );
  const libraryTracks = useMemo(() => {
    const playlist = playlists.find((item) => item.id === selectedPlaylist);
    let result = playlist
      ? playlist.trackIds
          .map((id) => trackById.get(id))
          .filter((item): item is Track => Boolean(item))
      : tracks;
    if (libraryFilter === "liked") result = result.filter((track) => track.liked);
    if (libraryFilter === "offline") result = result.filter((track) => offline[track.id]);
    if (genreFilter !== "All") {
      result = result.filter((track) => track.genre === genreFilter);
    }
    return [...result].sort((a, b) => {
      if (librarySort === "title") return a.title.localeCompare(b.title);
      if (librarySort === "artist") return a.artist.localeCompare(b.artist);
      if (librarySort === "genre") {
        return a.genre.localeCompare(b.genre) || a.title.localeCompare(b.title);
      }
      return b.addedAt - a.addedAt;
    });
  }, [
    genreFilter,
    libraryFilter,
    librarySort,
    offline,
    playlists,
    selectedPlaylist,
    trackById,
    tracks,
  ]);
  const selectedPlaylistName = playlists.find(
    (item) => item.id === selectedPlaylist,
  )?.name;
  const upNextQueue = useMemo(() => {
    const currentIndex = current ? queue.indexOf(current.id) : -1;
    return queue
      .slice(Math.max(0, currentIndex + 1))
      .filter((id) => id !== current?.id && trackById.has(id));
  }, [current, queue, trackById]);
  const moveQueued = (id: string, offset: -1 | 1) => {
    const from = queue.indexOf(id);
    const neighbor = upNextQueue[upNextQueue.indexOf(id) + offset];
    const to = neighbor ? queue.indexOf(neighbor) : -1;
    if (from < 0 || to < 0) return;
    if (!reducedMotion) {
      LayoutAnimation.configureNext({
        duration: 260,
        update: {
          springDamping: 0.86,
          type: LayoutAnimation.Types.spring,
        },
      });
    }
    const next = [...queue];
    const moved = next[from]!;
    next[from] = next[to]!;
    next[to] = moved;
    setQueue(next);
  };
  const recommendationTuners =
    recommendations?.sections.map(({ id, genre }) => ({ id, genre })) || [];
  const selectedRecommendationSection =
    recommendations?.sections.find(
      (section) => section.id === selectedRecommendation,
    ) || recommendations?.sections[0];
  const bottomInset = Math.max(insets.bottom, 10);
  const navItemWidth = Math.max(0, Math.min(640, screenWidth * 0.96) / 3);
  const libraryFilterSegmentWidth = Math.max(
    0,
    (Math.min(screenWidth, 760) - 48) / 3,
  );
  const progress =
    status.duration > 0 ? status.currentTime / status.duration : 0;
  const landscape = screenWidth > screenHeight;
  const nowArtworkSize = Math.min(
    330,
    Math.max(
      landscape ? 170 : 210,
      Math.min(screenWidth - 56, screenHeight * (landscape ? 0.55 : 0.42)),
    ),
  );
  const heroArtworkSize = Math.max(74, Math.min(112, screenWidth - 248));
  const recordSpinning =
    Boolean(current) &&
    !status.didJustFinish &&
    status.playing;
  const accountRequired =
    !guestMode && (!listener || Boolean(listener.needsPassword));
  const downloadsBusy =
    Boolean(onlineDownloadLoading) || Boolean(Object.keys(downloadProgress).length);
  const playbackAvailable = Boolean(current || tracks[0]);
  const onlineEmbedHeight =
    current?.source === "spotify"
      ? Math.min(352, Math.max(240, screenHeight - insets.top - 150))
      : Math.min(
          260,
          Math.max(180, ((Math.min(screenWidth, 760) - 36) * 9) / 16),
        );

  const renderRows = (items: Track[], showDownloadDetails = false) =>
    items.map((track) => (
      <TrackRow
        key={track.id}
        track={track}
        active={current?.id === track.id}
        playing={current?.id === track.id && status.playing}
        offline={Boolean(offline[track.id])}
        offlineDetail={
          showDownloadDetails ? downloadDetails[track.id] : undefined
        }
        downloadProgress={downloadProgress[track.id]}
        onPress={() => playTrack(track, items)}
        onLike={() => toggleLiked(track)}
        onMore={() => setTrackMenu(track)}
      />
    ));

  const HomeScreen = (
    <>
      <Text
        style={[
          styles.pageTitle,
          screenWidth < 360 && styles.pageTitleCompact,
        ]}
      >
        Listen.
      </Text>
      <View style={styles.hero}>
        <Pressable
          accessibilityLabel={
            current
              ? `Open now playing, ${current.title} by ${current.artist}`
              : "Nothing playing"
          }
          accessibilityRole="button"
          accessibilityState={{ disabled: !current }}
          disabled={!current}
          onPress={() =>
            current &&
            (current.embedUrl
              ? setOnlinePlayerOpen(true)
              : setNowPlayingOpen(true))
          }
          style={({ pressed }) => [
            styles.heroMain,
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.heroTop}>
            <View
              style={[
                styles.heroCopy,
                screenWidth < 360 && styles.heroCopyCompact,
              ]}
            >
              <View style={styles.heroStatus}>
                <PlaybackIndicator
                  active={recordSpinning}
                  muted={!current}
                />
                <Text style={styles.heroLabel}>
                  {!current
                    ? "READY"
                    : status.isBuffering
                      ? "LOADING"
                      : status.playing
                        ? "PLAYING"
                        : "PAUSED"}
                </Text>
              </View>
              <Text
                numberOfLines={2}
                style={[
                  styles.heroTitle,
                  screenWidth < 360 && styles.heroTitleCompact,
                ]}
              >
                {current?.title || `${tracks.length} songs`}
              </Text>
              <Text numberOfLines={1} style={styles.heroArtist}>
                {current?.artist ||
                  (guestMode ? "On this device" : connected ? "Ready" : "Sign in")}
              </Text>
            </View>
            <Artwork
              track={current || recent[0]}
              size={heroArtworkSize}
              radius={8}
            />
          </View>
          <SignalRail progress={progress} />
        </Pressable>
        <View style={styles.heroFooter}>
          <Text style={styles.heroFooterText}>
            {current
              ? `${formatTime(status.currentTime)} / ${formatTime(status.duration || current.duration)}`
              : `${Object.keys(offline).length} offline`}
          </Text>
          <SpringButton
            accessibilityLabel={
              current?.embedUrl
                ? "Open player"
                : status.playing
                  ? "Pause"
                  : "Play"
            }
            busy={status.isBuffering}
            disabled={!playbackAvailable}
            onPress={togglePlayback}
            style={[
              styles.heroPlay,
              !playbackAvailable && styles.disabled,
            ]}
          >
            {status.isBuffering ? (
              <ActivityIndicator color={C.ink} size="small" />
            ) : (
              <Ionicons
                name={
                  current?.embedUrl
                    ? "open-outline"
                    : status.playing
                      ? "pause"
                      : "play"
                }
                size={24}
                color={C.ink}
              />
            )}
          </SpringButton>
        </View>
      </View>

      <SectionTitle>Your signal</SectionTitle>
      <View style={styles.frequencyPanel}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.frequencyTunerRail}
        >
          {recommendationTuners.map((tuner) => {
            const active = tuner.id === selectedRecommendationSection?.id;
            return (
              <KineticChip
                accessibilityLabel={`Open ${tuner.genre === "For You" ? "your mix" : tuner.genre} recommendations`}
                active={active}
                key={tuner.id}
                onPress={() => setSelectedRecommendation(tuner.id)}
                style={[
                  styles.frequencyTuner,
                  active && styles.frequencyTunerActive,
                ]}
              >
                <Text
                  style={[
                    styles.frequencyTunerText,
                    active && styles.frequencyTunerTextActive,
                  ]}
                >
                  {tuner.genre === "For You" ? "Your mix" : tuner.genre}
                </Text>
              </KineticChip>
            );
          })}
        </ScrollView>

        <View style={styles.frequencyChannelHeader}>
          <View style={styles.frequencyChannelCopy}>
            <Text style={styles.frequencyChannelTitle}>
              {selectedRecommendationSection?.title || "Loading"}
            </Text>
          </View>
          <Text style={styles.frequencyChannelNumber}>
            {selectedRecommendationSection
              ? String(selectedRecommendationSection.tracks.length).padStart(
                  2,
                  "0",
                )
              : "--"}
          </Text>
        </View>

        {recommendationError ? (
          <View style={styles.frequencyWarning}>
            <Text style={styles.frequencyWarningText}>
              {recommendationError}
            </Text>
            <Pressable
              accessibilityLabel="Retry recommendations"
              accessibilityRole="button"
              onPress={() => loadRecommendations(connection, true)}
              style={({ pressed }) => [
                styles.retryButton,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.frequencyRetry}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {selectedRecommendationSection?.tracks.length ? (
          selectedRecommendationSection.tracks.slice(0, 4).map((result, index) => (
            <RecommendationRow
              disabled={Boolean(onlineLoading)}
              key={`${selectedRecommendationSection.id}-${result.id}`}
              loading={onlineLoading === result.id}
              onPress={() => playOnline(result)}
              rank={index + 1}
              result={result}
            />
          ))
        ) : (
          <View style={styles.frequencyLoading}>
            {recommendationsLoading ? (
              <ActivityIndicator color={C.signal} size="small" />
            ) : (
              <Ionicons name="radio-outline" size={20} color={C.faint} />
            )}
            <Text style={styles.frequencyLoadingText}>
              {recommendationsLoading
                ? "Loading…"
                : recommendations?.basedOn.length
                  ? "No music found."
                  : "Play a song to begin."}
            </Text>
          </View>
        )}
      </View>

      <SectionTitle>Library</SectionTitle>
      <View style={styles.quickGrid}>
        <Pressable
          accessibilityLabel={`Liked, ${liked.length} songs`}
          accessibilityRole="button"
          onPress={() => {
            setLibraryFilter("liked");
            setGenreFilter("All");
            setSelectedPlaylist("");
            setTab("library");
          }}
          style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}
        >
          <View style={[styles.quickIcon, { backgroundColor: C.signalDark }]}>
            <Ionicons name="heart" size={25} color={C.signal} />
          </View>
          <View style={styles.quickCopy}>
            <Text style={styles.quickTitle}>Liked</Text>
            <Text style={styles.quickMeta}>{liked.length} songs</Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityLabel={`Offline, ${Object.keys(offline).length} songs`}
          accessibilityRole="button"
          onPress={() => {
            setLibraryFilter("offline");
            setGenreFilter("All");
            setSelectedPlaylist("");
            setTab("library");
          }}
          style={({ pressed }) => [styles.quickCard, pressed && styles.pressed]}
        >
          <View style={[styles.quickIcon, { backgroundColor: "#493A22" }]}>
            <Ionicons name="arrow-down" size={25} color={C.ember} />
          </View>
          <View style={styles.quickCopy}>
            <Text style={styles.quickTitle}>Offline</Text>
            <Text style={styles.quickMeta}>
              {Object.keys(offline).length} songs
            </Text>
          </View>
        </Pressable>
      </View>

      <SectionTitle
        action={
          <Pressable
            accessibilityLabel="View all recent songs"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => setTab("library")}
          >
            <Text style={styles.textAction}>View all</Text>
          </Pressable>
        }
      >
        Recent
      </SectionTitle>
      {recent.length ? (
        renderRows(recent)
      ) : (
        <Empty
          icon="radio-outline"
          title="No plays yet"
          detail="Search for music."
        />
      )}
    </>
  );

  const SearchScreen = (
    <>
      <Text
        style={[
          styles.pageTitle,
          screenWidth < 360 && styles.pageTitleCompact,
        ]}
      >
        Search.
      </Text>
      <Animated.View
        style={[
          styles.searchBox,
          searchFocused && styles.searchBoxFocused,
          {
            transform: [
              {
                scale: searchFocusMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [1, 1.01],
                }),
              },
            ],
          },
        ]}
      >
        <Animated.View
          style={{
            transform: [
              {
                translateX: searchFocusMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 3],
                }),
              },
              {
                scale: searchFocusMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [1, 1.06],
                }),
              },
            ],
          }}
        >
          <Ionicons
            name="search"
            size={21}
            color={searchFocused ? C.ember : C.ink}
          />
        </Animated.View>
        <TextInput
          accessibilityHint="Enter a song or artist, then submit to search online"
          accessibilityLabel="Search songs"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(value) => {
            searchRequest.current += 1;
            setQuery(value);
            setRemoteResults([]);
            setSearchError("");
            setSearchedQuery("");
            setSearching(false);
          }}
          onBlur={() => setSearchFocused(false)}
          onFocus={() => setSearchFocused(true)}
          onSubmitEditing={runRemoteSearch}
          placeholder="Song or artist"
          placeholderTextColor={C.line}
          returnKeyType="search"
          style={styles.searchInput}
          value={query}
        />
        <Animated.View
          accessibilityElementsHidden={!query}
          importantForAccessibility={query ? "auto" : "no-hide-descendants"}
          style={[
            styles.searchClearSlot,
            {
              opacity: clearSearchMotion,
              pointerEvents: query ? "auto" : "none",
              transform: [
                { scale: clearSearchMotion },
                {
                  rotate: clearSearchMotion.interpolate({
                    inputRange: [0, 1],
                    outputRange: ["-12deg", "0deg"],
                  }),
                },
              ],
            },
          ]}
        >
          <Pressable
            accessibilityLabel="Clear search"
            accessibilityRole="button"
            disabled={!query}
            onPress={() => {
              searchRequest.current += 1;
              setQuery("");
              setRemoteResults([]);
              setSearchError("");
              setSearchedQuery("");
              setSearching(false);
            }}
            style={({ pressed }) => [
              styles.searchClearButton,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name="close-circle" size={21} color={C.ink} />
          </Pressable>
        </Animated.View>
        <SpringButton
          accessibilityLabel={
            searching ? "Searching music online" : "Search music online"
          }
          busy={searching}
          disabled={!query.trim() || searching}
          onPress={runRemoteSearch}
          style={[
            styles.webSearchButton,
            (!query.trim() || searching) && styles.disabled,
          ]}
        >
          {searching ? (
            <ActivityIndicator color={C.ink} size="small" />
          ) : (
            <Ionicons name="arrow-forward" size={20} color={C.ink} />
          )}
        </SpringButton>
        <Animated.View
          style={[
            styles.searchFocusRail,
            {
              opacity: searchFocusMotion,
              transform: [{ scaleX: searchFocusMotion }],
            },
          ]}
        />
        <View pointerEvents="none" style={styles.searchSignalTrack}>
          <Animated.View
            style={[
              styles.searchSignalSweep,
              {
                opacity: searching ? 1 : 0,
                transform: [
                  {
                    translateX: searchSweepMotion.interpolate({
                      inputRange: [0, 1],
                      outputRange: [
                        -Math.max(70, screenWidth * 0.24),
                        Math.max(220, screenWidth - 40),
                      ],
                    }),
                  },
                ],
              },
            ]}
          />
        </View>
      </Animated.View>

      {searchError ? (
        <View accessibilityLiveRegion="polite" style={styles.frequencyWarning}>
          <Text style={styles.frequencyWarningText}>{searchError}</Text>
          <Pressable
            accessibilityLabel="Retry online search"
            accessibilityRole="button"
            onPress={runRemoteSearch}
            style={({ pressed }) => [
              styles.retryButton,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.frequencyRetry}>Retry</Text>
          </Pressable>
        </View>
      ) : searchedQuery && !searching && !remoteResults.length ? (
        <View accessibilityLiveRegion="polite" style={styles.searchNotice}>
          <Ionicons name="radio-outline" size={16} color={C.muted} />
          <Text style={styles.searchNoticeText}>
            No music found.
          </Text>
        </View>
      ) : null}

      {remoteResults.length ? (
        <Animated.View
          style={{
            opacity: searchResultsMotion,
            transform: [
              {
                translateY: searchResultsMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [8, 0],
                }),
              },
            ],
          }}
        >
          <SectionTitle>Results</SectionTitle>
          {remoteResults.map((result) => (
            <View key={result.id} style={styles.searchResult}>
              <Pressable
                accessibilityLabel={`Play ${result.title} online`}
                accessibilityRole="button"
                accessibilityState={{
                  busy: onlineLoading === result.id,
                  disabled: Boolean(onlineLoading),
                }}
                disabled={Boolean(onlineLoading)}
                onPress={() => playOnline(result)}
                style={({ pressed }) => [
                  styles.searchResultMain,
                  pressed && styles.pressed,
                  Boolean(onlineLoading) && styles.disabled,
                ]}
              >
                <Artwork track={result} size={58} radius={7} />
                <View style={styles.trackCopy}>
                  <Text numberOfLines={1} style={styles.trackTitle}>
                    {result.title}
                  </Text>
                  <Text numberOfLines={1} style={styles.trackMeta}>
                    {result.artist}
                    {result.duration ? ` · ${formatTime(result.duration)}` : ""}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                accessibilityLabel={`Download ${result.title} to this phone`}
                accessibilityRole="button"
                disabled={Boolean(onlineDownloadLoading)}
                onPress={() => downloadToPhone(result)}
                style={({ pressed }) => [
                  styles.pocketButton,
                  pressed && styles.pressed,
                  onlineDownloadLoading && styles.disabled,
                ]}
              >
                <Ionicons
                  name={
                    onlineDownloadLoading === result.id
                      ? "hourglass-outline"
                      : "arrow-down"
                  }
                  size={18}
                  color={C.ink}
                />
              </Pressable>
            </View>
          ))}
        </Animated.View>
      ) : null}

      <SectionTitle>{query.trim() ? "Saved" : "Recent"}</SectionTitle>
      {localResults.length ? (
        renderRows(localResults)
      ) : (
        <Empty
          icon="search-outline"
          title="No saved songs"
        />
      )}
    </>
  );

  const LibraryScreen = (
    <>
      <View style={styles.libraryHeader}>
        <View>
          <Text
            style={[
              styles.pageTitle,
              screenWidth < 360 && styles.pageTitleCompact,
            ]}
          >
            Library.
          </Text>
        </View>
        <SpringButton
          accessibilityLabel="Create playlist"
          onPress={() => {
            const wasEditing = Boolean(editingPlaylist);
            setEditingPlaylist(null);
            setNewPlaylistName("");
            setCreatingPlaylist((value) => (wasEditing ? true : !value));
          }}
          style={styles.roundAdd}
        >
          <Ionicons name="add" size={26} color={C.ink} />
        </SpringButton>
      </View>

      {creatingPlaylist && (
        <View style={styles.newPlaylist}>
          <TextInput
            accessibilityLabel="Playlist name"
            autoFocus
            onChangeText={setNewPlaylistName}
            onSubmitEditing={createNewPlaylist}
            placeholder="Playlist name"
            placeholderTextColor={C.muted}
            returnKeyType="done"
            style={styles.newPlaylistInput}
            value={newPlaylistName}
          />
          <Pressable
            accessibilityLabel={
              editingPlaylist ? "Save playlist" : "Create playlist"
            }
            accessibilityRole="button"
            disabled={!newPlaylistName.trim()}
            onPress={createNewPlaylist}
            style={[
              styles.smallPrimary,
              !newPlaylistName.trim() && styles.disabled,
            ]}
          >
            <Text style={styles.smallPrimaryText}>
              {editingPlaylist ? "Save" : "Create"}
            </Text>
          </Pressable>
          {editingPlaylist ? (
            <Pressable
              accessibilityLabel={`Delete ${editingPlaylist.name}`}
              accessibilityRole="button"
              onPress={() => deletePlaylist(editingPlaylist)}
              style={styles.smallDanger}
            >
              <Ionicons name="trash-outline" size={19} color={C.danger} />
            </Pressable>
          ) : null}
        </View>
      )}

      <View style={styles.libraryFilterRail}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.libraryFilterSelector,
            {
              transform: [
                {
                  translateX: libraryFilterMotion.interpolate({
                    inputRange: [0, 1, 2],
                    outputRange: [
                      0,
                      libraryFilterSegmentWidth,
                      libraryFilterSegmentWidth * 2,
                    ],
                  }),
                },
              ],
              width: libraryFilterSegmentWidth,
            },
          ]}
        >
          <View style={styles.libraryFilterSelectorMark} />
        </Animated.View>
        {(["all", "liked", "offline"] as LibraryFilter[]).map((filter) => (
          <KineticChip
            accessibilityLabel={`${filter === "all" ? "All" : filter === "liked" ? "Liked" : "Offline"} songs`}
            active={libraryFilter === filter}
            key={filter}
            onPress={() => setLibraryFilter(filter)}
            style={styles.libraryFilterItem}
          >
            <Text
              style={[
                styles.chipText,
                libraryFilter === filter && styles.chipTextActive,
              ]}
            >
              {filter === "all"
                ? "All"
                : filter === "liked"
                  ? "Liked"
                  : "Offline"}
            </Text>
          </KineticChip>
        ))}
      </View>

      {libraryFilter === "offline" ? (
        <View style={styles.downloadManager}>
          <View style={styles.downloadManagerIcon}>
            <Ionicons name="phone-portrait-outline" size={19} color={C.signal} />
          </View>
          <View style={styles.trackCopy}>
            <Text style={styles.downloadManagerTitle}>Downloads</Text>
            <Text numberOfLines={1} style={styles.downloadManagerMeta}>
              {Object.keys(offline).length} songs · {formatBytes(downloadedBytes)}
              {availableStorage ? ` · ${formatBytes(availableStorage)} free` : ""}
            </Text>
          </View>
          {Object.keys(offline).length ? (
            <Pressable
              accessibilityLabel="Clear all downloads"
              accessibilityRole="button"
              accessibilityState={{ disabled: downloadsBusy }}
              disabled={downloadsBusy}
              onPress={clearOffline}
              style={({ pressed }) => [
                styles.downloadClear,
                pressed && styles.pressed,
                downloadsBusy && styles.disabled,
              ]}
            >
              <Text style={styles.downloadClearText}>Clear</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={styles.libraryTools}>
        <Text style={styles.libraryToolsLabel}>Genre</Text>
        <Pressable
          accessibilityHint="Double tap to change the sort order"
          accessibilityLabel={`Sort library by ${SORT_LABELS[librarySort]}`}
          accessibilityRole="button"
          onPress={() =>
            setLibrarySort((value) => {
              const options: LibrarySort[] = [
                "recent",
                "title",
                "artist",
                "genre",
              ];
              return (
                options[(options.indexOf(value) + 1) % options.length] ||
                "recent"
              );
            })
          }
          style={({ pressed }) => [
            styles.sortButton,
            pressed && styles.pressed,
          ]}
        >
          <Ionicons name="swap-vertical" size={14} color={C.signal} />
          <Text style={styles.sortButtonText}>
            {SORT_LABELS[librarySort]}
          </Text>
        </Pressable>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.genreRow}
      >
        {availableGenres.map((genre) => (
          <KineticChip
            active={genreFilter === genre}
            key={genre}
            onPress={() => setGenreFilter(genre)}
            style={[
              styles.genreChip,
              genreFilter === genre && styles.genreChipActive,
            ]}
          >
            <Text
              style={[
                styles.genreChipText,
                genreFilter === genre && styles.genreChipTextActive,
              ]}
            >
              {genre}
            </Text>
          </KineticChip>
        ))}
      </ScrollView>

      <SectionTitle>Playlists</SectionTitle>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.playlistRail}
      >
        <Pressable
          accessibilityLabel={`All songs, ${tracks.length} songs`}
          accessibilityRole="button"
          accessibilityState={{ selected: !selectedPlaylist }}
          onPress={() => setSelectedPlaylist("")}
          style={[
            styles.playlistCard,
            !selectedPlaylist && styles.playlistCardActive,
          ]}
        >
          <View style={styles.playlistGlyph}>
            <SignalRail progress={0.7} />
          </View>
          <Text numberOfLines={1} style={styles.playlistName}>
            All songs
          </Text>
          <Text style={styles.playlistCount}>{tracks.length} songs</Text>
        </Pressable>
        {playlists.map((playlist) => (
          <Pressable
            key={playlist.id}
            accessibilityHint="Long press to edit this playlist"
            accessibilityLabel={`${playlist.name}, ${playlist.count} songs`}
            accessibilityRole="button"
            accessibilityState={{ selected: selectedPlaylist === playlist.id }}
            onLongPress={() => editPlaylist(playlist)}
            onPress={() => setSelectedPlaylist(playlist.id)}
            style={[
              styles.playlistCard,
              selectedPlaylist === playlist.id && styles.playlistCardActive,
            ]}
          >
            <View style={[styles.playlistGlyph, styles.playlistGlyphAlt]}>
              <Text style={styles.playlistLetter}>
                {playlist.name.slice(0, 1).toLocaleUpperCase()}
              </Text>
            </View>
            <Text numberOfLines={1} style={styles.playlistName}>
              {playlist.name}
            </Text>
            <Text style={styles.playlistCount}>{playlist.count} songs</Text>
          </Pressable>
        ))}
      </ScrollView>

      <SectionTitle
        action={
          selectedPlaylist ? (
            <Pressable
              accessibilityLabel={`Edit ${selectedPlaylistName || "playlist"}`}
              accessibilityRole="button"
              onPress={() => {
                const playlist = playlists.find(
                  (item) => item.id === selectedPlaylist,
                );
                if (playlist) editPlaylist(playlist);
              }}
            >
              <Text style={styles.textAction}>Edit</Text>
            </Pressable>
          ) : null
        }
      >
        {selectedPlaylistName ||
          (genreFilter === "All" ? "Songs" : genreFilter)}
      </SectionTitle>
      {libraryTracks.length ? (
        renderRows(libraryTracks, libraryFilter === "offline")
      ) : (
        <Empty
          icon="albums-outline"
          title="No songs"
          detail={
            selectedPlaylist
              ? "Add songs from a track menu."
              : libraryFilter === "offline"
                ? "Download a song first."
                : "Search for music."
          }
        />
      )}
    </>
  );

  const onlineSourceUrl = trustedMusicUrl(current?.sourceUrl);
  const onlineEmbedUrl = trustedMusicUrl(current?.embedUrl);
  const canShowOnlinePlayer = Boolean(
    current?.source === "spotify" ? onlineSourceUrl : onlineEmbedUrl,
  );
  const trackMenuSourceUrl = trustedMusicUrl(trackMenu?.sourceUrl);

  return (
    <View style={styles.app}>
      <StatusBar style="light" />
      <View style={[styles.topBar, { paddingTop: insets.top + 10 }]}>
        <Pressable
          accessibilityLabel="Go to Home"
          accessibilityRole="button"
          onPress={() => setTab("home")}
          style={({ pressed }) => [styles.brand, pressed && styles.pressed]}
        >
          <View style={styles.brandMark}>
            <View style={styles.brandNeedle} />
          </View>
          <Text style={styles.brandText}>NOCTURNE</Text>
        </Pressable>
        <Pressable
          accessibilityLabel={`${guestMode ? "Guest" : listener?.name || "Sign in"}. ${guestMode ? "Saved on this device" : connected ? "Connected" : "Offline"}. Open account settings`}
          accessibilityRole="button"
          onPress={openAccount}
          style={({ pressed }) => [
            styles.connectionPill,
            pressed && styles.pressed,
          ]}
        >
          <View
            style={[
              styles.connectionDot,
              {
                backgroundColor: guestMode
                  ? C.ember
                  : connected
                    ? C.signal
                    : C.danger,
              },
            ]}
          />
          <Text numberOfLines={1} style={styles.connectionText}>
            {guestMode ? "Guest" : listener?.name || "Sign in"}
          </Text>
        </Pressable>
        <View style={styles.topBarRail}>
          <View style={styles.topBarRailSignal} />
        </View>
      </View>

      {error ? (
        <Pressable
          accessibilityLabel={`${error}. Open account settings`}
          accessibilityRole="button"
          onPress={openAccount}
          style={styles.errorBanner}
        >
          <Ionicons name="radio-outline" size={17} color={C.danger} />
          <Text numberOfLines={1} style={styles.errorText}>
            {error}
          </Text>
          <Text style={styles.errorAction}>Account</Text>
        </Pressable>
      ) : null}

      <Animated.View
        style={[
          styles.screenStage,
          {
            opacity: screenMotion,
            transform: [
              {
                translateY: screenMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [7, 0],
                }),
              },
            ],
          },
        ]}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => refresh()}
              tintColor={C.signal}
            />
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: bottomChromeHeight + 16 },
          ]}
        >
          {tab === "home"
            ? HomeScreen
            : tab === "search"
              ? SearchScreen
              : LibraryScreen}
        </ScrollView>
      </Animated.View>

      <View
        onLayout={(event) => {
          const height = Math.ceil(event.nativeEvent.layout.height);
          setBottomChromeHeight((value) => (value === height ? value : height));
        }}
        style={[styles.bottomChrome, { paddingBottom: bottomInset }]}
      >
        {current ? (
          <View style={styles.miniPlayer}>
            <View
              style={[
                styles.miniProgress,
                { width: `${Math.max(0, Math.min(1, progress)) * 100}%` },
              ]}
            />
            <Pressable
              accessibilityLabel={`Open now playing, ${current.title} by ${current.artist}`}
              accessibilityRole="button"
              onPress={() =>
                current.embedUrl
                  ? setOnlinePlayerOpen(true)
                  : setNowPlayingOpen(true)
              }
              style={({ pressed }) => [
                styles.miniPlayerMain,
                pressed && styles.miniPlayerPressed,
              ]}
            >
              <Artwork track={current} size={44} radius={5} />
              <View style={styles.trackCopy}>
                <View style={styles.miniTitleRow}>
                  <PlaybackIndicator
                    active={status.playing || status.isBuffering}
                  />
                  <Text numberOfLines={1} style={styles.miniTitle}>
                    {current.title}
                  </Text>
                </View>
                <Text numberOfLines={1} style={styles.miniArtist}>
                  {status.isBuffering ? "Loading…" : current.artist}
                </Text>
              </View>
            </Pressable>
            <IconButton
              icon={status.playing ? "pause" : "play"}
              label={status.playing ? "Pause" : "Play"}
              onPress={togglePlayback}
              size={24}
            />
            <IconButton
              icon="play-skip-forward"
              label="Next track"
              onPress={() => goNext(true)}
              size={21}
            />
          </View>
        ) : null}
        <View accessibilityRole="tablist" style={styles.nav}>
          <Animated.View
            style={[
              styles.navNeedle,
              {
                transform: [
                  {
                    translateX: navMotion.interpolate({
                      inputRange: [0, 1, 2],
                      outputRange: [0, navItemWidth, navItemWidth * 2],
                    }),
                  },
                ],
                pointerEvents: "none",
                width: navItemWidth,
              },
            ]}
          >
            <View style={styles.navNeedleMark} />
          </Animated.View>
          {(
            [
              ["home", "radio", "radio-outline", "Home"],
              ["search", "search", "search-outline", "Search"],
              ["library", "file-tray-full", "file-tray-full-outline", "Library"],
            ] as const
          ).map(([value, activeIcon, icon, label]) => {
            const active = tab === value;
            return (
              <Pressable
                accessibilityLabel={label}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                key={value}
                onPress={() => setTab(value)}
                style={({ pressed }) => [
                  styles.navItem,
                  active && styles.navItemActive,
                  pressed && styles.navItemPressed,
                ]}
              >
                <Ionicons
                  name={active ? activeIcon : icon}
                  size={22}
                  color={active ? C.text : C.faint}
                />
                <Text style={[styles.navText, active && styles.navTextActive]}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => setOnlinePlayerOpen(false)}
        visible={onlinePlayerOpen && canShowOnlinePlayer}
      >
        <View style={[styles.onlinePlayer, { paddingTop: insets.top + 10 }]}>
          <View style={styles.nowHeader}>
            <IconButton
              icon="chevron-down"
              label="Close online player"
              onPress={() => setOnlinePlayerOpen(false)}
              size={27}
            />
            <View style={styles.nowHeaderCopy}>
              <Text style={styles.nowEyebrow}>ONLINE</Text>
              <Text numberOfLines={1} style={styles.nowContext}>
                {current?.source === "spotify" ? "Spotify" : "YouTube"}
              </Text>
            </View>
            <IconButton
              icon="open-outline"
              label="Open original source"
              disabled={!onlineSourceUrl}
              onPress={() => Linking.openURL(onlineSourceUrl)}
              size={23}
            />
          </View>
          <ScrollView
            contentContainerStyle={styles.onlinePlayerContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.onlineEmbedFrame}>
              {Platform.OS === "web"
                ? createElement("iframe", {
                  allow:
                    "autoplay; encrypted-media; fullscreen; picture-in-picture",
                  allowFullScreen: true,
                  onError: () =>
                    setError("Online player could not be loaded"),
                  ...(current?.source === "spotify"
                    ? { srcDoc: spotifyEmbedHtml(onlineSourceUrl) }
                    : { src: onlineEmbedUrl || "about:blank" }),
                  style: {
                    background: "#000",
                    border: 0,
                    height: onlineEmbedHeight,
                    width: "100%",
                  },
                  title: `${current?.source || "Online"} player`,
                })
              : (
                <WebView
                  allowsFullscreenVideo
                  allowsInlineMediaPlayback
                  javaScriptEnabled
                  mediaPlaybackRequiresUserAction={false}
                  onError={() =>
                    setError("Online player could not be loaded")
                  }
                  setSupportMultipleWindows={false}
                  source={
                    current?.source === "spotify"
                      ? {
                          html: spotifyEmbedHtml(onlineSourceUrl),
                          baseUrl: "https://open.spotify.com",
                        }
                      : { uri: onlineEmbedUrl || "about:blank" }
                  }
                  style={[
                    styles.onlineWebView,
                    { height: onlineEmbedHeight },
                  ]}
                />
                )}
            </View>
            <View style={styles.onlineTrackCopy}>
              <Artwork track={current} size={72} radius={7} />
              <View style={styles.trackCopy}>
                <Text numberOfLines={2} style={styles.onlineTrackTitle}>
                  {current?.title}
                </Text>
                <Text numberOfLines={1} style={styles.nowArtist}>
                  {current?.artist}
                </Text>
              </View>
            </View>
          </ScrollView>
        </View>
      </Modal>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => setNowPlayingOpen(false)}
        visible={nowPlayingOpen}
      >
        <View style={[styles.nowPlaying, { paddingTop: insets.top + 12 }]}>
          <View style={styles.nowHeader}>
            <IconButton
              icon="chevron-down"
              label="Close now playing"
              onPress={() => setNowPlayingOpen(false)}
              size={27}
            />
            <View style={styles.nowHeaderCopy}>
              <Text style={styles.nowEyebrow}>PLAYING</Text>
              <Text numberOfLines={1} style={styles.nowContext}>
                {current?.onlineOnly
                  ? "Online"
                  : selectedPlaylistName || "Library"}
              </Text>
            </View>
            <IconButton
              icon="ellipsis-horizontal"
              label="More actions"
              onPress={() => current && setTrackMenu(current)}
              size={24}
            />
          </View>
          <ScrollView
            ref={nowPlayingScroll}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              styles.nowContent,
              { paddingBottom: bottomInset + 20 },
            ]}
          >
            <View style={styles.nowArtFrame}>
              <View
                style={[
                  styles.nowPlatter,
                  {
                    borderRadius: (nowArtworkSize + 16) / 2,
                    height: nowArtworkSize + 16,
                    width: nowArtworkSize + 16,
                  },
                ]}
              >
                <SpinningArtwork
                  track={current}
                  size={nowArtworkSize}
                  playing={recordSpinning}
                />
              </View>
            </View>
            <View style={styles.nowTitleRow}>
              <View style={styles.flex}>
                <Text
                  numberOfLines={screenWidth > screenHeight ? 2 : 4}
                  style={[
                    styles.nowTitle,
                    screenWidth < 360 && styles.nowTitleCompact,
                  ]}
                >
                  {current?.title || "Nothing playing"}
                </Text>
                <Text numberOfLines={1} style={styles.nowArtist}>
                  {current?.artist || "Choose a song"}
                </Text>
              </View>
              {current ? (
                <IconButton
                  icon={current.liked ? "heart" : "heart-outline"}
                  active={current.liked}
                  label={current.liked ? "Unlike track" : "Like track"}
                  onPress={() => toggleLiked(current)}
                  size={27}
                  disabled={current.onlineOnly}
                />
              ) : null}
            </View>
            <Slider
              accessibilityLabel="Track position"
              maximumTrackTintColor={C.line}
              maximumValue={status.duration || current?.duration || 1}
              minimumTrackTintColor={C.ember}
              minimumValue={0}
              onSlidingComplete={(value) => player.seekTo(value)}
              thumbTintColor={C.text}
              style={styles.slider}
              value={status.currentTime}
            />
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{formatTime(status.currentTime)}</Text>
              <Text style={styles.timeText}>
                -{formatTime(Math.max(0, (status.duration || current?.duration || 0) - status.currentTime))}
              </Text>
            </View>
            <View style={styles.mainControls}>
              <IconButton
                icon="shuffle"
                active={shuffle}
                label={`Shuffle ${shuffle ? "on" : "off"}`}
                onPress={() => setShuffle((value) => !value)}
                size={22}
              />
              <IconButton
                icon="play-skip-back"
                label="Previous track"
                onPress={goPrevious}
                size={31}
              />
              <SpringButton
                accessibilityLabel={status.playing ? "Pause" : "Play"}
                busy={status.isBuffering}
                onPress={togglePlayback}
                style={styles.mainPlay}
              >
                {status.isBuffering ? (
                  <ActivityIndicator color={C.ink} size="small" />
                ) : (
                  <Ionicons
                    name={status.playing ? "pause" : "play"}
                    size={34}
                    color={C.ink}
                  />
                )}
              </SpringButton>
              <IconButton
                icon="play-skip-forward"
                label="Next track"
                onPress={() => goNext(true)}
                size={31}
              />
              <IconButton
                icon={repeat === "one" ? "repeat" : "repeat-outline"}
                active={repeat !== "off"}
                label={`Repeat ${repeat === "off" ? "off" : repeat === "one" ? "one" : "all"}`}
                onPress={() =>
                  setRepeat((value) =>
                    value === "off" ? "all" : value === "all" ? "one" : "off",
                  )
                }
                size={22}
              />
            </View>
            <View style={styles.utilityRow}>
              <Pressable
                accessibilityLabel={
                  current && offline[current.id]
                    ? "Remove offline download"
                    : "Download for offline playback"
                }
                accessibilityRole="button"
                accessibilityState={{ disabled: !current }}
                disabled={!current}
                onPress={() =>
                  current &&
                  (offline[current.id]
                      ? removeOffline(current)
                      : downloadToPhone(current))
                }
                style={({ pressed }) => [
                  styles.utilityButton,
                  pressed && styles.pressed,
                  !current && styles.disabled,
                ]}
              >
                <Ionicons
                  name={
                    current && offline[current.id]
                        ? "checkmark-circle"
                        : "arrow-down-circle-outline"
                  }
                  size={19}
                  color={C.signal}
                />
                <Text style={styles.utilityText}>
                  {current && offline[current.id]
                      ? "Offline"
                      : "Download"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityLabel={
                  sleepUntil ? "Change or turn off sleep timer" : "Set sleep timer"
                }
                accessibilityRole="button"
                onPress={() => {
                  const nextMinutes = !sleepUntil ? 15 : Math.round((sleepUntil - Date.now()) / 60000) === 15 ? 30 : Math.round((sleepUntil - Date.now()) / 60000) === 30 ? 60 : 0;
                  setSleepUntil(nextMinutes ? Date.now() + nextMinutes * 60000 : 0);
                }}
                style={({ pressed }) => [
                  styles.utilityButton,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name="moon-outline" size={18} color={C.ember} />
                <Text style={styles.utilityText}>
                  {sleepUntil
                    ? `Sleep ${Math.max(1, Math.ceil((sleepUntil - Date.now()) / 60000))}m`
                    : "Sleep"}
                </Text>
              </Pressable>
            </View>
            <SectionTitle>Up next</SectionTitle>
            {upNextQueue.length ? (
              upNextQueue.map((id, index) => {
                const track = trackById.get(id);
                if (!track) return null;
                return (
                  <View key={id} style={styles.queueRow}>
                    <Pressable
                      accessibilityLabel={`Play ${track.title}`}
                      accessibilityRole="button"
                      onPress={() => playTrack(track)}
                      style={styles.queueTrack}
                    >
                      <Text style={styles.queueIndex}>
                        {String(index + 1).padStart(2, "0")}
                      </Text>
                      <View style={styles.trackCopy}>
                        <Text numberOfLines={1} style={styles.trackTitle}>
                          {track.title}
                        </Text>
                        <Text numberOfLines={1} style={styles.trackMeta}>
                          {track.artist}
                        </Text>
                      </View>
                    </Pressable>
                    <View style={styles.queueActions}>
                      <IconButton
                        disabled={index === 0}
                        icon="chevron-up"
                        label={`Move ${track.title} up`}
                        onPress={() => moveQueued(id, -1)}
                        size={18}
                      />
                      <IconButton
                        disabled={index === upNextQueue.length - 1}
                        icon="chevron-down"
                        label={`Move ${track.title} down`}
                        onPress={() => moveQueued(id, 1)}
                        size={18}
                      />
                    </View>
                  </View>
                );
              })
            ) : (
              <Text style={styles.queueEmpty}>End of queue</Text>
            )}
          </ScrollView>
        </View>
      </Modal>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => {
          if (!accountRequired) setSettingsOpen(false);
        }}
        transparent
        visible={settingsOpen}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.flex}
        >
          <Pressable
            accessible={false}
            onPress={() => {
              if (!accountRequired) setSettingsOpen(false);
            }}
            style={styles.modalScrim}
          >
            <Pressable
              accessibilityViewIsModal
              accessible={false}
              onPress={() => undefined}
              style={[
                styles.sheet,
                styles.accountSheet,
                accountRequired && styles.accountSheetRequired,
              ]}
            >
              <View style={styles.sheetHandle} />
              <View style={styles.passportHeading}>
                <View style={styles.flex}>
                  <Text
                    accessibilityRole="header"
                    style={[styles.sheetTitle, styles.passportTitle]}
                  >
                    {!guestMode && !listener && accountMode !== "claim"
                      ? "Start listening"
                      : listener && !listener.needsPassword
                      ? "Account"
                      : accountMode === "signup"
                        ? "Create account"
                        : accountMode === "claim"
                          ? "Secure account"
                          : "Sign in"}
                  </Text>
                </View>
                {!accountRequired ? (
                  <IconButton
                    icon="close"
                    label="Close account settings"
                    onPress={() => setSettingsOpen(false)}
                    size={22}
                  />
                ) : null}
              </View>
              <ScrollView
                contentContainerStyle={{
                  paddingBottom: bottomInset + 20,
                }}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <View style={styles.passportCard}>
                  <View style={styles.passportMonogram}>
                    <View style={styles.passportGroove} />
                    <Text style={styles.passportMonogramText}>
                      {(guestMode
                        ? "Guest"
                        : listener?.name || accountName || "N")
                        .slice(0, 1)
                        .toLocaleUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.passportIdentity}>
                    <Text numberOfLines={1} style={styles.passportName}>
                      {guestMode
                        ? "Guest"
                        : listener?.name || accountName || "No account"}
                    </Text>
                    <Text numberOfLines={1} style={styles.passportRoute}>
                      {guestMode
                        ? "On this device"
                        : listener
                        ? `@${listener.username || listener.id} · ${serverHost(connection.baseUrl)}`
                        : accountUsername
                          ? `@${accountUsername} · ${serverHost(draftConnection.baseUrl)}`
                          : "Sign in"}
                    </Text>
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.connectionStatus}
                    >
                      {guestMode
                        ? "LOCAL"
                        : listener
                        ? connected
                          ? "ONLINE"
                          : "OFFLINE"
                        : "SIGNED OUT"}
                    </Text>
                  </View>
                  <View
                    accessible={false}
                    style={[
                      styles.connectionDot,
                      {
                        backgroundColor: guestMode
                          ? C.ember
                          : connected
                            ? C.signal
                            : C.danger,
                      },
                    ]}
                  />
                </View>
                {passportError || (!connected && error) ? (
                  <View
                    accessibilityLiveRegion="polite"
                    style={styles.passportError}
                  >
                    <Ionicons
                      name="alert-circle-outline"
                      size={16}
                      color={C.danger}
                    />
                    <Text style={styles.passportErrorText}>
                      {passportError || error}
                    </Text>
                  </View>
                ) : null}

                {!guestMode && !listener && accountMode !== "claim" ? (
                  <>
                    <Pressable
                      accessibilityLabel="Continue as guest. Listening data stays on this device."
                      accessibilityRole="button"
                      onPress={continueAsGuest}
                      style={({ pressed }) => [
                        styles.primaryButton,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.primaryButtonText}>Continue as guest</Text>
                      <Ionicons name="arrow-forward" size={20} color={C.ink} />
                    </Pressable>
                    <Text style={styles.passportIntro}>Saved on this device.</Text>
                  </>
                ) : null}

                {listener && !listener.needsPassword ? (
                  <>
                    <Pressable
                      accessibilityState={{ disabled: connecting }}
                      accessibilityRole="button"
                      disabled={connecting}
                      onPress={signOut}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        pressed && styles.pressed,
                        connecting && styles.disabled,
                      ]}
                    >
                      <Ionicons name="exit-outline" size={19} color={C.ember} />
                      <Text style={styles.secondaryButtonText}>Sign out</Text>
                    </Pressable>
                  </>
                ) : (
                  <>
                    {accountMode !== "claim" ? (
                      <View accessibilityRole="tablist" style={styles.accountTabs}>
                        {(["login", "signup"] as const).map((mode) => (
                          <Pressable
                            accessibilityState={{
                              disabled: connecting,
                              selected: accountMode === mode,
                            }}
                            accessibilityRole="tab"
                            disabled={connecting}
                            key={mode}
                            onPress={() => {
                              authRequest.current += 1;
                              setConnecting(false);
                              setAccountMode(mode);
                              setAccountPassword("");
                              setPassportError("");
                            }}
                            style={[
                              styles.accountTab,
                              accountMode === mode && styles.accountTabActive,
                              connecting && styles.disabled,
                            ]}
                          >
                            <Text
                              style={[
                                styles.accountTabText,
                                accountMode === mode && styles.accountTabTextActive,
                              ]}
                            >
                              {mode === "login" ? "Sign in" : "Create account"}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    ) : (
                      <Text style={styles.passportIntro}>
                        Add a password.
                      </Text>
                    )}

                    <Text style={styles.fieldLabel}>Server</Text>
                    <TextInput
                      accessibilityLabel="Listening server address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={accountMode !== "claim"}
                      keyboardType="url"
                      onChangeText={(baseUrl) =>
                        setDraftConnection((value) => ({ ...value, baseUrl }))
                      }
                      placeholder="https://music.example.com"
                      placeholderTextColor={C.muted}
                      style={[styles.field, accountMode === "claim" && styles.fieldLocked]}
                      value={draftConnection.baseUrl}
                    />
                    {accountMode !== "login" ? (
                      <>
                        <Text style={styles.fieldLabel}>Name</Text>
                        <TextInput
                          accessibilityLabel="Display name"
                          autoCapitalize="words"
                          autoComplete="name"
                          onChangeText={setAccountName}
                          placeholder="Display name"
                          placeholderTextColor={C.muted}
                          style={styles.field}
                          textContentType="name"
                          value={accountName}
                        />
                      </>
                    ) : null}

                    <Text style={styles.fieldLabel}>Username</Text>
                    <TextInput
                      accessibilityLabel="Username"
                      autoCapitalize="none"
                      autoComplete="username"
                      autoCorrect={false}
                      importantForAutofill="yes"
                      onChangeText={setAccountUsername}
                      placeholder="nightowl"
                      placeholderTextColor={C.muted}
                      style={styles.field}
                      textContentType="username"
                      value={accountUsername}
                    />

                    <Text style={styles.fieldLabel}>Password</Text>
                    <View style={styles.passwordField}>
                      <TextInput
                        accessibilityLabel="Password"
                        autoCapitalize="none"
                        autoComplete={accountMode === "login" ? "current-password" : "new-password"}
                        autoCorrect={false}
                        importantForAutofill="yes"
                        onChangeText={setAccountPassword}
                        onSubmitEditing={authenticate}
                        placeholder={accountMode === "login" ? "Your password" : "12 characters or more"}
                        placeholderTextColor={C.muted}
                        returnKeyType="go"
                        secureTextEntry={!passwordVisible}
                        style={styles.passwordInput}
                        textContentType={accountMode === "login" ? "password" : "newPassword"}
                        value={accountPassword}
                      />
                      <Pressable
                        accessibilityLabel={passwordVisible ? "Hide password" : "Show password"}
                        accessibilityRole="button"
                        onPress={() => setPasswordVisible((value) => !value)}
                        style={styles.passwordReveal}
                      >
                        <Ionicons
                          name={passwordVisible ? "eye-off-outline" : "eye-outline"}
                          size={20}
                          color={C.muted}
                        />
                      </Pressable>
                    </View>
                    <Pressable
                      accessibilityState={{ busy: connecting, disabled: connecting }}
                      accessibilityRole="button"
                      disabled={connecting}
                      onPress={authenticate}
                      style={({ pressed }) => [
                        styles.primaryButton,
                        pressed && styles.pressed,
                        connecting && styles.disabled,
                      ]}
                    >
                      <Text style={styles.primaryButtonText}>
                        {connecting
                          ? "Working…"
                          : accountMode === "signup"
                            ? "Create account"
                            : accountMode === "claim"
                              ? "Save account"
                              : "Sign in"}
                      </Text>
                      {connecting ? (
                        <ActivityIndicator color={C.ink} size="small" />
                      ) : (
                        <Ionicons name="arrow-forward" size={20} color={C.ink} />
                      )}
                    </Pressable>

                    {accountMode === "claim" ? (
                      <Pressable
                        accessibilityState={{ disabled: connecting }}
                        accessibilityRole="button"
                        disabled={connecting}
                        onPress={signOut}
                        style={styles.claimElsewhere}
                      >
                        <Text style={styles.claimElsewhereText}>Switch account</Text>
                      </Pressable>
                    ) : null}
                  </>
                )}
              </ScrollView>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => setTrackMenu(null)}
        transparent
        visible={Boolean(trackMenu)}
      >
        <Pressable
          accessible={false}
          onPress={() => setTrackMenu(null)}
          style={styles.modalScrim}
        >
          <Pressable
            accessibilityViewIsModal
            accessible={false}
            onPress={() => undefined}
            style={[styles.sheet, { paddingBottom: bottomInset + 18 }]}
          >
            <View style={styles.sheetHandle} />
            {trackMenu && (
              <>
                <View style={styles.sheetHeader}>
                  <Text accessibilityRole="header" style={styles.sheetTitle}>
                    Actions
                  </Text>
                  <IconButton
                    icon="close"
                    label="Close track actions"
                    onPress={() => setTrackMenu(null)}
                    size={23}
                  />
                </View>
                <ScrollView
                  showsVerticalScrollIndicator={false}
                  style={styles.sheetScroll}
                >
                  <View style={styles.menuTrack}>
                    <Artwork track={trackMenu} size={64} radius={6} />
                    <View style={styles.trackCopy}>
                      <Text numberOfLines={2} style={styles.menuTrackTitle}>{trackMenu.title}</Text>
                      <Text numberOfLines={1} style={styles.trackMeta}>{trackMenu.artist}</Text>
                    </View>
                  </View>
                  <MenuAction
                    icon="play-skip-forward-outline"
                    label="Add to queue"
                    onPress={() => {
                      setQueue((items) => [...items.filter((id) => id !== trackMenu.id), trackMenu.id]);
                      setTrackMenu(null);
                    }}
                  />
                  <MenuAction
                    icon="list-outline"
                    label="Add to playlist"
                    onPress={() => {
                      setPlaylistPicker(trackMenu);
                      setTrackMenu(null);
                    }}
                  />
                  <MenuAction
                    icon="pricetag-outline"
                    label={`Genre · ${trackMenu.genre}`}
                    onPress={() => {
                      setGenreEditor(trackMenu);
                      setTrackMenu(null);
                    }}
                  />
                  <MenuAction
                    icon={
                      offline[trackMenu.id]
                        ? "trash-outline"
                        : "arrow-down-circle-outline"
                    }
                    label={offline[trackMenu.id] ? "Remove download" : "Download"}
                    onPress={() => {
                      if (offline[trackMenu.id]) removeOffline(trackMenu);
                      else downloadToPhone(trackMenu);
                      setTrackMenu(null);
                    }}
                  />
                  {selectedPlaylist ? (
                    <MenuAction
                      destructive
                      icon="remove-circle-outline"
                      label="Remove"
                      onPress={() => removeFromSelectedPlaylist(trackMenu)}
                    />
                  ) : null}
                  {trackMenu.onlineOnly &&
                  !offline[trackMenu.id] &&
                  tracks.some((item) => item.id === trackMenu.id) ? (
                    <MenuAction
                      destructive
                      icon="close-circle-outline"
                      label="Remove from library"
                      onPress={() => removeSavedTrack(trackMenu)}
                    />
                  ) : null}
                  {trackMenuSourceUrl ? (
                    <MenuAction
                      icon="open-outline"
                      label="Open source"
                      onPress={() => {
                        Linking.openURL(trackMenuSourceUrl);
                        setTrackMenu(null);
                      }}
                    />
                  ) : null}
                </ScrollView>
              </>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => setGenreEditor(null)}
        transparent
        visible={Boolean(genreEditor)}
      >
        <Pressable
          accessible={false}
          onPress={() => setGenreEditor(null)}
          style={styles.modalScrim}
        >
          <Pressable
            accessibilityViewIsModal
            accessible={false}
            onPress={() => undefined}
            style={[styles.sheet, { paddingBottom: bottomInset + 18 }]}
          >
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text accessibilityRole="header" style={styles.sheetTitle}>Genre</Text>
              <IconButton
                icon="close"
                label="Close genre picker"
                onPress={() => setGenreEditor(null)}
                size={23}
              />
            </View>
            <ScrollView
              contentContainerStyle={styles.genrePicker}
              showsVerticalScrollIndicator={false}
              style={styles.sheetScroll}
            >
              {GENRES.map((genre) => (
                <Pressable
                  key={genre}
                  accessibilityRole="button"
                  accessibilityState={{
                    selected: genreEditor?.genre === genre,
                  }}
                  onPress={() =>
                    genreEditor && setTrackGenre(genreEditor, genre)
                  }
                  style={[
                    styles.genrePickerOption,
                    genreEditor?.genre === genre &&
                      styles.genrePickerOptionActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.genrePickerText,
                      genreEditor?.genre === genre &&
                        styles.genrePickerTextActive,
                    ]}
                  >
                    {genre}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        animationType={reducedMotion ? "none" : "slide"}
        onRequestClose={() => setPlaylistPicker(null)}
        transparent
        visible={Boolean(playlistPicker)}
      >
        <Pressable
          accessible={false}
          onPress={() => setPlaylistPicker(null)}
          style={styles.modalScrim}
        >
          <Pressable
            accessibilityViewIsModal
            accessible={false}
            onPress={() => undefined}
            style={[styles.sheet, { paddingBottom: bottomInset + 18 }]}
          >
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text accessibilityRole="header" style={styles.sheetTitle}>Playlist</Text>
              <IconButton
                icon="close"
                label="Close playlist picker"
                onPress={() => setPlaylistPicker(null)}
                size={23}
              />
            </View>
            <ScrollView
              showsVerticalScrollIndicator={false}
              style={styles.sheetScroll}
            >
              {playlists.length ? (
                playlists.map((playlist) => (
                  <MenuAction
                    key={playlist.id}
                    icon="musical-notes-outline"
                    label={`${playlist.name} · ${playlist.count}`}
                    onPress={() =>
                      playlistPicker && addTrackToPlaylist(playlist, playlistPicker)
                    }
                  />
                ))
              ) : (
                <Empty
                  icon="list-outline"
                  title="No playlists yet"
                  detail="Create one in Library."
                />
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function MenuAction({
  icon,
  label,
  onPress,
  destructive = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  destructive?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.menuAction, pressed && styles.pressed]}
    >
      <Ionicons name={icon} size={22} color={destructive ? C.danger : C.text} />
      <Text style={[styles.menuActionText, destructive && { color: C.danger }]}>
        {label}
      </Text>
      <Ionicons name="chevron-forward" size={18} color={C.faint} />
    </Pressable>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MusicApp />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: C.ink },
  flex: { flex: 1 },
  pressed: { opacity: 0.86 },
  disabled: { opacity: 0.42 },
  motionButtonFill: {
    alignItems: "center",
    height: "100%",
    justifyContent: "center",
    width: "100%",
  },
  kineticChipFill: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  topBar: {
    alignItems: "center",
    backgroundColor: C.ink,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: 13,
    paddingHorizontal: 20,
    position: "relative",
  },
  topBarRail: {
    backgroundColor: C.line,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    left: 20,
    position: "absolute",
    right: 20,
  },
  topBarRailSignal: {
    backgroundColor: C.ember,
    height: 2,
    width: 52,
  },
  brand: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    minHeight: 44,
  },
  brandMark: {
    alignItems: "center",
    borderColor: C.signal,
    borderRadius: 16,
    borderWidth: 1.5,
    height: 32,
    justifyContent: "center",
    transform: [{ rotate: "-12deg" }],
    width: 32,
  },
  brandNeedle: {
    backgroundColor: C.ember,
    borderRadius: 1,
    height: 2,
    transform: [{ rotate: "-22deg" }],
    width: 17,
  },
  brandText: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 17,
    fontWeight: "800",
    letterSpacing: 2.6,
  },
  connectionPill: {
    alignItems: "center",
    backgroundColor: C.panel,
    borderColor: C.line,
    borderRadius: 6,
    borderWidth: 1,
    flexDirection: "row",
    flexShrink: 1,
    gap: 7,
    maxWidth: "42%",
    minHeight: 44,
    paddingHorizontal: 12,
  },
  connectionDot: { borderRadius: 4, height: 7, width: 7 },
  connectionText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 11,
    fontWeight: "700",
    flexShrink: 1,
  },
  iconButton: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  errorBanner: {
    alignItems: "center",
    backgroundColor: "#2A1516",
    borderBottomColor: "#4A2326",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  errorText: {
    color: "#F0B8B4",
    flex: 1,
    fontFamily: BODY,
    fontSize: 12,
  },
  errorAction: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
  },
  screenStage: { flex: 1 },
  scrollContent: {
    alignSelf: "center",
    maxWidth: 760,
    paddingHorizontal: 20,
    paddingTop: 18,
    width: "100%",
  },
  pageTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 40,
    fontWeight: "800",
    letterSpacing: -0.7,
    lineHeight: 42,
    marginBottom: 24,
  },
  pageTitleCompact: { fontSize: 32, lineHeight: 33 },
  hero: {
    backgroundColor: "#10191C",
    borderColor: "#2A3B40",
    borderLeftColor: C.ember,
    borderLeftWidth: 3,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 32,
    overflow: "hidden",
    padding: 18,
  },
  heroMain: { zIndex: 1 },
  heroTop: { flexDirection: "row", gap: 18, justifyContent: "space-between" },
  heroCopy: { flex: 1, minHeight: 112, paddingTop: 2 },
  heroCopyCompact: { minHeight: 74 },
  heroStatus: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginBottom: 13,
  },
  heroLabel: {
    color: C.signal,
    fontFamily: UTILITY,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
  },
  heroTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 28,
    fontWeight: "800",
    lineHeight: 30,
  },
  heroTitleCompact: { fontSize: 21, lineHeight: 22 },
  heroArtist: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    marginTop: 8,
  },
  signalRail: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
    height: 42,
    marginVertical: 16,
    overflow: "hidden",
  },
  signalRailCompact: {
    gap: 3,
    height: 30,
    marginVertical: 3,
  },
  signalBar: { borderRadius: 1, flex: 1, minWidth: 2 },
  heroFooter: {
    alignItems: "center",
    borderTopColor: "#274043",
    borderTopWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingTop: 13,
  },
  heroFooterText: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  heroPlay: {
    alignItems: "center",
    backgroundColor: C.signal,
    borderRadius: 23,
    height: 46,
    justifyContent: "center",
    width: 46,
  },
  artwork: {
    alignItems: "center",
    backgroundColor: "#263138",
    justifyContent: "center",
    overflow: "hidden",
  },
  artworkImage: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  artworkRing: {
    borderColor: C.signalDark,
    borderRadius: 100,
    borderWidth: 7,
    height: "66%",
    position: "absolute",
    width: "66%",
  },
  artworkInitials: {
    color: C.signal,
    fontFamily: DISPLAY,
    fontWeight: "900",
    letterSpacing: -1,
  },
  vinylRing: {
    borderColor: "#FFFFFF3D",
    borderWidth: 2,
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  vinylGroove: {
    borderColor: "#FFFFFF24",
    borderWidth: StyleSheet.hairlineWidth,
    position: "absolute",
  },
  vinylLabel: {
    backgroundColor: "#0A1014D9",
    borderColor: C.signal,
    borderWidth: 1,
    position: "absolute",
  },
  vinylSpindle: {
    backgroundColor: C.ember,
    position: "absolute",
  },
  tonearm: {
    alignItems: "flex-start",
    backgroundColor: C.text,
    borderColor: "#FFFFFF55",
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    position: "absolute",
    zIndex: 3,
  },
  tonearmHead: {
    backgroundColor: C.ember,
    borderRadius: 2,
    height: 10,
    marginLeft: -2,
    width: 16,
  },
  tonearmPivot: {
    backgroundColor: C.panelHigh,
    borderColor: C.signal,
    borderWidth: 1,
    position: "absolute",
    zIndex: 4,
  },
  playbackIndicator: {
    alignItems: "center",
    flexDirection: "row",
    gap: 2,
    height: 14,
  },
  playbackIndicatorBar: {
    backgroundColor: C.signal,
    borderRadius: 1,
    height: 12,
    width: 2,
  },
  playbackIndicatorBarMuted: { backgroundColor: C.faint },
  sectionTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 14,
    marginTop: 16,
    minHeight: 44,
  },
  sectionTitleCopy: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 10,
    minWidth: 0,
  },
  sectionTitleAction: { flexShrink: 0 },
  sectionTitleMark: {
    backgroundColor: C.ember,
    borderRadius: 2,
    height: 3,
    width: 17,
  },
  sectionTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 23,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  textAction: {
    color: C.signal,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
    paddingLeft: 12,
    paddingVertical: 14,
  },
  frequencyPanel: {
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderLeftColor: C.ember,
    borderLeftWidth: 3,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 30,
    overflow: "hidden",
    padding: 16,
  },
  frequencyTunerRail: {
    gap: 7,
    paddingBottom: 4,
    paddingTop: 0,
  },
  frequencyTuner: {
    backgroundColor: C.panel,
    borderColor: C.line,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 15,
  },
  frequencyTunerActive: {
    backgroundColor: "#30231F",
    borderColor: C.ember,
  },
  frequencyTunerText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
  },
  frequencyTunerTextActive: { color: C.text },
  frequencyChannelHeader: {
    alignItems: "flex-start",
    borderBottomColor: C.line,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingBottom: 12,
    paddingTop: 17,
  },
  frequencyChannelCopy: { flex: 1, minWidth: 0 },
  frequencyChannelTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 20,
    fontWeight: "800",
  },
  frequencyChannelNumber: {
    color: C.faint,
    fontFamily: UTILITY,
    fontSize: 19,
    fontVariant: ["tabular-nums"],
  },
  frequencyWarning: {
    alignItems: "center",
    backgroundColor: "#251A17",
    flexDirection: "row",
    gap: 10,
    justifyContent: "space-between",
    marginTop: 10,
    padding: 9,
  },
  frequencyWarningText: {
    color: "#DDB6A5",
    flex: 1,
    fontFamily: BODY,
    fontSize: 12,
    lineHeight: 18,
  },
  frequencyRetry: {
    color: C.ember,
    fontFamily: UTILITY,
    fontSize: 11,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  retryButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 8,
  },
  frequencyRow: {
    alignItems: "center",
    borderBottomColor: C.line,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 10,
    minHeight: 82,
    paddingVertical: 10,
  },
  frequencyRank: {
    color: C.ember,
    fontFamily: UTILITY,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    width: 20,
  },
  frequencyTrackCopy: { flex: 1, minWidth: 0 },
  frequencyTrackTitle: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 13,
    fontWeight: "800",
  },
  frequencyTrackMeta: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    marginTop: 5,
  },
  frequencyPlay: {
    alignItems: "center",
    borderColor: C.signalDark,
    borderRadius: 22,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  frequencyLoading: {
    alignItems: "center",
    flexDirection: "row",
    gap: 9,
    minHeight: 74,
    paddingHorizontal: 4,
  },
  frequencyLoadingText: {
    color: C.muted,
    flex: 1,
    fontFamily: BODY,
    fontSize: 12,
  },
  quickGrid: { flexDirection: "row", gap: 12, marginBottom: 28 },
  quickCard: {
    alignItems: "center",
    backgroundColor: C.panel,
    borderColor: C.line,
    borderBottomColor: C.signalDark,
    borderBottomWidth: 3,
    borderRadius: 8,
    borderWidth: 1,
    flex: 1,
    flexDirection: "row",
    gap: 11,
    minHeight: 88,
    padding: 12,
  },
  quickIcon: {
    alignItems: "center",
    borderRadius: 4,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  quickCopy: { flex: 1, minWidth: 0 },
  quickTitle: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 14,
    fontWeight: "800",
  },
  quickMeta: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    marginTop: 4,
  },
  trackRow: {
    alignItems: "center",
    borderBottomColor: "#28333A",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftColor: "transparent",
    borderLeftWidth: 2,
    flexDirection: "row",
    gap: 4,
    minHeight: 74,
    paddingHorizontal: 8,
    paddingVertical: 9,
  },
  trackRowActive: {
    backgroundColor: "#132020",
    borderLeftColor: C.signal,
  },
  trackMain: {
    alignItems: "center",
    alignSelf: "stretch",
    flex: 1,
    flexDirection: "row",
    gap: 11,
    minWidth: 0,
  },
  trackCopy: { flex: 1, minWidth: 0 },
  trackTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
  },
  trackTitle: {
    color: C.text,
    flexShrink: 1,
    fontFamily: BODY,
    fontSize: 14,
    fontWeight: "700",
  },
  trackMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 5,
    marginTop: 5,
  },
  trackMeta: {
    color: C.muted,
    flexShrink: 1,
    fontFamily: BODY,
    fontSize: 12,
  },
  offlineDetail: {
    color: C.signal,
    fontFamily: UTILITY,
    fontSize: 11,
    marginTop: 4,
  },
  downloadingText: {
    color: C.ember,
    fontFamily: BODY,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  empty: {
    alignItems: "center",
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 8,
    borderStyle: "dashed",
    borderWidth: 1,
    marginVertical: 8,
    padding: 28,
  },
  emptyTitle: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 14,
    fontWeight: "800",
    marginTop: 10,
  },
  emptyDetail: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
    maxWidth: 270,
    textAlign: "center",
  },
  searchBox: {
    alignItems: "center",
    backgroundColor: C.text,
    borderColor: C.line,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    minHeight: 58,
    paddingLeft: 16,
    paddingRight: 4,
    shadowColor: C.ember,
    shadowOffset: { height: 5, width: 0 },
    shadowRadius: 14,
  },
  searchBoxFocused: {
    borderColor: C.ember,
    elevation: 7,
    shadowOpacity: 0.24,
  },
  searchInput: {
    color: C.ink,
    flex: 1,
    fontFamily: BODY,
    fontSize: 16,
    height: 58,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}),
  },
  searchClearSlot: {
    height: 44,
    width: 44,
  },
  searchClearButton: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  searchFocusRail: {
    backgroundColor: C.signal,
    borderRadius: 2,
    bottom: -1,
    height: 3,
    left: 16,
    position: "absolute",
    right: 16,
  },
  searchSignalTrack: {
    bottom: -1,
    height: 3,
    left: 8,
    overflow: "hidden",
    position: "absolute",
    right: 8,
  },
  searchSignalSweep: {
    backgroundColor: C.ember,
    height: 3,
    width: 84,
  },
  webSearchButton: {
    backgroundColor: C.signal,
    borderRadius: 6,
    flexShrink: 0,
    height: 48,
    marginLeft: -4,
    width: 48,
  },
  searchNotice: {
    alignItems: "center",
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderWidth: 1,
    flexDirection: "row",
    gap: 9,
    marginBottom: 12,
    padding: 10,
  },
  searchNoticeText: {
    color: C.muted,
    flex: 1,
    fontFamily: BODY,
    fontSize: 12,
    lineHeight: 18,
  },
  searchResult: {
    alignItems: "center",
    borderBottomColor: C.line,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 78,
    paddingVertical: 10,
  },
  searchResultMain: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minWidth: 0,
  },
  pocketButton: {
    alignItems: "center",
    backgroundColor: C.ember,
    borderRadius: 6,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  libraryHeader: {
    alignItems: "flex-end",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 2,
  },
  roundAdd: {
    alignItems: "center",
    backgroundColor: C.signal,
    borderRadius: 6,
    height: 48,
    justifyContent: "center",
    marginBottom: 24,
    width: 48,
  },
  newPlaylist: {
    alignItems: "center",
    backgroundColor: C.panel,
    borderColor: C.line,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    marginBottom: 14,
    padding: 6,
  },
  newPlaylistInput: {
    color: C.text,
    flex: 1,
    fontFamily: BODY,
    fontSize: 14,
    height: 43,
    paddingHorizontal: 10,
  },
  smallPrimary: {
    alignItems: "center",
    backgroundColor: C.signal,
    borderRadius: 6,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 14,
  },
  smallPrimaryText: {
    color: C.ink,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "900",
  },
  smallDanger: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  libraryFilterRail: {
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    height: 52,
    marginBottom: 14,
    overflow: "hidden",
    padding: 4,
    position: "relative",
  },
  libraryFilterSelector: {
    backgroundColor: "#30231F",
    borderColor: C.ember,
    borderRadius: 4,
    borderWidth: 1,
    bottom: 4,
    left: 4,
    overflow: "hidden",
    position: "absolute",
    top: 4,
  },
  libraryFilterSelectorMark: {
    backgroundColor: C.ember,
    bottom: 0,
    height: 3,
    left: 12,
    position: "absolute",
    right: 12,
  },
  libraryFilterItem: {
    flex: 1,
    minHeight: 44,
    zIndex: 1,
  },
  chipText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "700",
  },
  chipTextActive: { color: C.text },
  downloadManager: {
    alignItems: "center",
    backgroundColor: "#102021",
    borderColor: C.signalDark,
    borderLeftColor: C.signal,
    borderLeftWidth: 3,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    marginBottom: 13,
    minHeight: 64,
    padding: 12,
  },
  downloadManagerIcon: {
    alignItems: "center",
    backgroundColor: C.signalDark,
    borderRadius: 4,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  downloadManagerTitle: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
  },
  downloadManagerMeta: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    marginTop: 3,
  },
  downloadClear: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 8,
  },
  downloadClearText: {
    color: C.danger,
    fontFamily: UTILITY,
    fontSize: 11,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  libraryTools: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 2,
  },
  libraryToolsLabel: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  sortButton: {
    alignItems: "center",
    flexDirection: "row",
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 8,
  },
  sortButtonText: {
    color: C.signal,
    fontFamily: UTILITY,
    fontSize: 12,
    fontWeight: "800",
  },
  genreRow: { gap: 7, paddingBottom: 10, paddingTop: 5 },
  genreChip: {
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 4,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  genreChipActive: {
    backgroundColor: C.signalDark,
    borderColor: C.signal,
  },
  genreChipText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "700",
  },
  genreChipTextActive: { color: C.signal },
  playlistRail: { gap: 11, paddingBottom: 16 },
  playlistCard: {
    backgroundColor: C.panel,
    borderColor: C.line,
    borderRadius: 8,
    borderWidth: 1,
    padding: 10,
    width: 144,
  },
  playlistCardActive: {
    backgroundColor: "#172224",
    borderColor: C.signal,
  },
  playlistGlyph: {
    backgroundColor: "#102425",
    borderRadius: 4,
    height: 96,
    justifyContent: "center",
    marginBottom: 10,
    overflow: "hidden",
    paddingHorizontal: 14,
  },
  playlistGlyphAlt: {
    alignItems: "center",
    backgroundColor: "#29241C",
  },
  playlistLetter: {
    color: C.ember,
    fontFamily: DISPLAY,
    fontSize: 46,
    fontWeight: "900",
  },
  playlistName: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
  },
  playlistCount: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    marginTop: 4,
  },
  bottomChrome: {
    backgroundColor: "#0A0C11FA",
    bottom: 0,
    elevation: 20,
    left: 0,
    paddingTop: 7,
    position: "absolute",
    right: 0,
    zIndex: 30,
  },
  miniPlayer: {
    alignSelf: "center",
    alignItems: "center",
    backgroundColor: C.panelHigh,
    borderColor: C.line,
    borderLeftWidth: 0,
    borderRadius: 0,
    borderRightWidth: 0,
    borderWidth: 1,
    elevation: 10,
    flexDirection: "row",
    gap: 6,
    overflow: "hidden",
    paddingHorizontal: 12,
    paddingVertical: 6,
    shadowColor: "#000",
    shadowOffset: { height: 7, width: 0 },
    shadowOpacity: 0.32,
    shadowRadius: 16,
    maxWidth: 640,
    width: "100%",
  },
  miniPlayerMain: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 9,
    minWidth: 0,
  },
  miniPlayerPressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },
  miniProgress: {
    backgroundColor: C.ember,
    height: 2,
    left: 0,
    position: "absolute",
    top: 0,
  },
  miniTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
  },
  miniTitle: {
    color: C.text,
    flex: 1,
    fontFamily: BODY,
    fontSize: 13,
    fontWeight: "800",
  },
  miniArtist: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    marginTop: 3,
  },
  nav: {
    alignSelf: "center",
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: "row",
    height: 64,
    justifyContent: "space-around",
    marginTop: 8,
    maxWidth: 640,
    position: "relative",
    width: "96%",
    overflow: "hidden",
  },
  navNeedle: {
    alignItems: "center",
    left: 0,
    position: "absolute",
    top: 0,
  },
  navNeedleMark: {
    backgroundColor: C.ember,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
    height: 3,
    width: 38,
  },
  navItem: {
    alignItems: "center",
    borderRadius: 4,
    flex: 1,
    gap: 4,
    justifyContent: "center",
    margin: 4,
  },
  navItemActive: { backgroundColor: "transparent" },
  navItemPressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  navText: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 12,
    fontWeight: "700",
  },
  navTextActive: { color: C.text },
  onlinePlayer: {
    backgroundColor: C.inkSoft,
    flex: 1,
  },
  onlinePlayerContent: { paddingBottom: 20 },
  onlineEmbedFrame: {
    backgroundColor: "#000",
    borderColor: C.line,
    borderRadius: 6,
    borderWidth: 1,
    marginHorizontal: 18,
    marginTop: 22,
    overflow: "hidden",
  },
  onlineWebView: {
    backgroundColor: "#000",
    width: "100%",
  },
  onlineTrackCopy: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
    paddingBottom: 20,
    paddingHorizontal: 20,
    paddingTop: 22,
  },
  onlineTrackTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 23,
    fontWeight: "900",
    lineHeight: 25,
  },
  nowPlaying: { backgroundColor: C.inkSoft, flex: 1 },
  nowHeader: {
    alignItems: "center",
    flexDirection: "row",
    paddingHorizontal: 13,
    paddingVertical: 6,
  },
  nowHeaderCopy: { alignItems: "center", flex: 1 },
  nowEyebrow: {
    color: C.ember,
    fontFamily: UTILITY,
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.3,
  },
  nowContext: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 11,
    fontWeight: "700",
    marginTop: 3,
    maxWidth: 230,
  },
  nowContent: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 12,
  },
  nowArtFrame: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 15,
    width: "100%",
  },
  nowPlatter: {
    alignItems: "center",
    backgroundColor: C.panelHigh,
    borderColor: C.line,
    borderWidth: 1,
    justifyContent: "center",
  },
  nowTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginTop: 2,
    width: "100%",
  },
  nowTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 27,
    fontWeight: "900",
    lineHeight: 29,
  },
  nowTitleCompact: { fontSize: 23, lineHeight: 25 },
  nowArtist: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 14,
    marginTop: 6,
  },
  slider: { height: 38, marginTop: 21, width: "100%" },
  timeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: -7,
    width: "100%",
  },
  timeText: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  mainControls: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginVertical: 17,
    width: "100%",
  },
  mainPlay: {
    alignItems: "center",
    backgroundColor: C.signal,
    borderRadius: 34,
    height: 68,
    justifyContent: "center",
    width: 68,
  },
  utilityRow: {
    borderBottomColor: C.line,
    borderBottomWidth: 1,
    borderTopColor: C.line,
    borderTopWidth: 1,
    flexDirection: "row",
    justifyContent: "space-around",
    marginBottom: 18,
    paddingVertical: 14,
    width: "100%",
  },
  utilityButton: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 10,
  },
  utilityText: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 12,
    fontWeight: "700",
  },
  queueRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
    minHeight: 55,
    width: "100%",
  },
  queueTrack: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: 14,
    minWidth: 0,
  },
  queueActions: { alignItems: "center", flexDirection: "row", gap: 8 },
  queueEmpty: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 12,
    paddingBottom: 12,
    width: "100%",
  },
  queueIndex: {
    color: C.ember,
    fontFamily: UTILITY,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
  },
  modalScrim: {
    backgroundColor: "#000000AA",
    flex: 1,
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: C.panelHigh,
    borderColor: C.ember,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderTopWidth: 1,
    maxHeight: "92%",
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  accountSheet: {
    alignSelf: "center",
    maxWidth: 520,
    width: "100%",
  },
  accountSheetRequired: { height: "92%" },
  sheetHandle: {
    alignSelf: "center",
    backgroundColor: C.ember,
    borderRadius: 2,
    height: 4,
    marginBottom: 8,
    width: 38,
  },
  sheetTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 28,
    fontWeight: "900",
    marginBottom: 0,
    marginTop: 0,
  },
  sheetHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 8,
    minHeight: 52,
  },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  passportHeading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
  },
  passportTitle: {
    marginBottom: 0,
  },
  passportIntro: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 14,
    marginTop: 9,
  },
  passportCard: {
    alignItems: "center",
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderLeftColor: C.signal,
    borderLeftWidth: 3,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    marginBottom: 16,
    padding: 13,
  },
  passportMonogram: {
    alignItems: "center",
    backgroundColor: C.signalDark,
    borderColor: C.signal,
    borderRadius: 22,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  passportGroove: {
    borderColor: "#FFFFFF26",
    borderRadius: 17,
    borderWidth: 1,
    height: 34,
    position: "absolute",
    width: 34,
  },
  passportMonogramText: {
    color: C.signal,
    fontFamily: DISPLAY,
    fontSize: 20,
    fontWeight: "900",
  },
  passportIdentity: {
    flex: 1,
    minWidth: 0,
  },
  passportName: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 15,
    fontWeight: "900",
  },
  passportRoute: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    marginTop: 5,
  },
  connectionStatus: {
    color: C.muted,
    fontFamily: UTILITY,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    marginTop: 5,
  },
  passportError: {
    alignItems: "center",
    backgroundColor: "#2A1516",
    borderColor: "#4A2326",
    borderWidth: 1,
    flexDirection: "row",
    gap: 8,
    marginBottom: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  passportErrorText: {
    color: C.danger,
    flex: 1,
    fontFamily: BODY,
    fontSize: 11,
    lineHeight: 16,
  },
  fieldLabel: {
    color: C.text,
    fontFamily: BODY,
    fontSize: 11,
    fontWeight: "800",
    marginBottom: 7,
    marginTop: 8,
  },
  field: {
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 5,
    borderWidth: 1,
    color: C.text,
    fontFamily: BODY,
    fontSize: 16,
    minHeight: 49,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  fieldLocked: {
    color: C.muted,
    opacity: 0.72,
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: C.signal,
    borderRadius: 5,
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 20,
    paddingHorizontal: 17,
    paddingVertical: 15,
  },
  primaryButtonText: {
    color: C.ink,
    fontFamily: BODY,
    fontSize: 13,
    fontWeight: "900",
  },
  accountTabs: {
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderWidth: 1,
    flexDirection: "row",
    marginBottom: 13,
    marginTop: 16,
    padding: 4,
  },
  accountTab: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 8,
  },
  accountTabActive: {
    backgroundColor: C.signalDark,
  },
  accountTabText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 11,
    fontWeight: "800",
  },
  accountTabTextActive: {
    color: C.signal,
  },
  passwordField: {
    alignItems: "center",
    backgroundColor: C.inkSoft,
    borderColor: C.line,
    borderRadius: 5,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 49,
  },
  passwordInput: {
    color: C.text,
    flex: 1,
    fontFamily: BODY,
    fontSize: 16,
    minWidth: 0,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  passwordReveal: {
    alignItems: "center",
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  secondaryButton: {
    alignItems: "center",
    borderColor: "#694634",
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    justifyContent: "center",
    marginTop: 16,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  secondaryButtonText: {
    color: C.ember,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "800",
  },
  claimElsewhere: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingTop: 10,
  },
  claimElsewhereText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 11,
    textDecorationLine: "underline",
  },
  menuTrack: {
    alignItems: "center",
    borderBottomColor: C.line,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 13,
    marginBottom: 8,
    paddingBottom: 15,
  },
  menuTrackTitle: {
    color: C.text,
    fontFamily: DISPLAY,
    fontSize: 20,
    fontWeight: "900",
    lineHeight: 22,
  },
  genrePicker: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  genrePickerOption: {
    alignItems: "center",
    borderColor: C.line,
    borderRadius: 5,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  genrePickerOptionActive: {
    backgroundColor: C.signalDark,
    borderColor: C.signal,
  },
  genrePickerText: {
    color: C.muted,
    fontFamily: BODY,
    fontSize: 12,
    fontWeight: "700",
  },
  genrePickerTextActive: { color: C.signal },
  menuAction: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
    minHeight: 52,
  },
  menuActionText: {
    color: C.text,
    flex: 1,
    fontFamily: BODY,
    fontSize: 13,
    fontWeight: "700",
  },
});
