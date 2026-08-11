# Nocturne mobile design system

> Global source of truth for the Android, iOS, and web-preview UI. Preserve product behavior and data flows; page overrides may change composition but not these tokens or interaction rules without an explicit redesign.

**Product:** A private, account-based music player for one listener.
**Context:** Late-night listening, commuting, discovery, and offline playback.
**Direction:** Pocket hi-fi — an analog tuner and turntable translated into a quiet native interface.
**Design dials:** Variance 8/10 · Motion 7/10 · Density 6/10.

## Design thesis

Nocturne should feel like a small piece of listening equipment, not a Spotify clone and not a grid of generic dark cards. Screens are arranged as an instrument stack: a chassis label, one active control surface, then calm content rails. Warm paper carries primary reading, sea glass communicates system state, and ember appears only where music has energy.

The signature is the **tuning needle**: a short illuminated rail that glides or grows to show focus, selection, navigation, progress, and active playback. The only continuous decorative-looking motion is the record/equalizer while audio is actually playing.

## Tokens

### Color

| Name | Hex | Use |
|---|---:|---|
| Night | `#0A0C11` | App background and modal scrim base |
| Console | `#161D23` | Cards, dock, player chassis |
| Hairline | `#34414A` | Dividers, inactive rails, field borders |
| Paper | `#EFE7D4` | Primary text and light control faces |
| Sea glass | `#A3D6C9` | Focus, success, connection, active system state |
| Ember | `#DF7F59` | Playback energy, current musical selection, tuning needle |

Supporting colors: raised console `#1C252C`, muted text `#9BA7AD`, faint text `#63727A`, sea-glass well `#294842`, danger `#F07167`.

Never replace this with generic indigo/green, pink brutalism, pure black, or album-art-derived chrome. Color must not be the only state indicator.

### Type

- **Display:** `Avenir Next Condensed` on iOS, `sans-serif-condensed` on Android, `Arial Narrow` fallback. Use for screen titles and the current record only.
- **Body:** `Avenir Next` / native sans. Use at 16pt for inputs, 14–16pt for important content, and at least 12pt for secondary text.
- **Utility:** `Menlo` / native monospace. Use sparingly for time, bitrate, storage, and short equipment labels.
- Use sentence case. Short nouns beat promotional phrases. Minimal copy means fewer words, never unreadably small text.

### Space, shape, and layers

- Spacing scale: `4 / 8 / 12 / 16 / 24 / 32`.
- Phone gutters: 18px small phones, 22px large phones; increase on tablets/landscape.
- Radii: 4px controls, 8px cards/surfaces, 999px only for physical discs, knobs, and compact status lamps.
- Minimum target: 44pt iOS and 48dp Android; add `hitSlop` when the visible glyph is smaller.
- Local layer scale: base 0, content 10, mini-player 20, navigation 30, sheet 60, modal 100. Do not invent arbitrary large z-index values.
- Avoid stacked floating cards. Prefer rails, dividers, and one raised active surface per view.

## Screen composition

### Home

```text
NOCTURNE                       listener lamp

FOR YOU
┌ active recommendation / current station ┐
│ art or record  title  one primary play   │
└───────────────────────────────────────────┘
adjacent-taste rail

RECENT
quiet track rows
```

- The first recommendation/current track is the visual anchor.
- Recommendation rows explain themselves through artist, genre, and artwork; remove marketing copy.
- Quick actions look like instrument keys, not dashboard statistic cards.

### Search

```text
SEARCH.
┌ loupe  Song or artist        clear / tune ┐
└━━━━━━ animated tuning rail ━━━━━━━━━━━━━━━┘
status/error (only when needed)

ONLINE / LIBRARY
result rows with 44pt play and download actions
```

- Keep stable field bounds. Focus uses transform/opacity, a visible sea-glass/ember rail, and a 1.01 maximum scale.
- Reserve the trailing clear/submit target so text never jumps.
- Loading replaces the trailing action with a spinner after 300ms and prevents duplicate submission.
- Reveal the result group once; do not bounce every row indefinitely.

### Library

```text
LIBRARY                       add
All | Liked | Offline   ← one gliding selector
download/storage instrument (only in Offline)
genre rail · sort
playlist covers
track rows
```

- One gliding filter indicator mirrors the navigation needle.
- Offline storage, quality, and clear action stay in one compact instrument panel.
- Genre chips may squish on press; variable-width rails do not get a shared glider.

### Mini and full player

- Mini-player is a fixed listening strip: artwork, title/artist, progress rail, one play control. It must never cover scroll content or navigation.
- Full player is the strongest physical metaphor: platter, spinning record, tonearm, elapsed/remaining time, then transport controls.
- The platter turns only while audio plays, preserves angular speed through pause/resume, freezes on Reduce Motion, and stops at the end.
- Sheets use a strong scrim and a single spring entrance; content order follows screen-reader order.

## Motion system

- Immediate touch response: 80–100ms.
- Micro enter/exit: 160–220ms; exits about 65% of entrance time.
- State and navigation spring: 220–300ms.
- Press: controls scale to `0.96`; large cards to `0.985`; main play may use `0.92`.
- Focus/selection overshoot never exceeds `1.015`.
- Animate only opacity and transforms for routine UI. Never animate width, height, top, or left on native screens.
- Use the existing React Native `Animated` system and native driver where supported. Do not add an animation dependency for focus, press, or simple sheet motion.
- Reduced Motion: keep state changes and focus contrast, remove travel, rotation, stagger, and overshoot.
- Maximum two prominent moving elements per screen at once. No ambient blobs, marquee text, magnetic hover, confetti, or decorative bouncing.

## Interaction and accessibility

- Use `Pressable` with visible pressed feedback and native disabled semantics.
- Every icon-only control requires a descriptive accessibility label.
- Search keeps `returnKeyType="search"`, a persistent accessible label, live loading/error/result announcements, and a visible focus treatment on web/keyboard.
- Primary text contrast must meet 4.5:1; secondary text and functional glyphs at least 3:1.
- Respect safe areas, Dynamic Type, landscape, and the fixed navigation/player stack.
- Errors state what happened and offer one recovery action. Empty states provide a next step in one short sentence.

## Do not use

- Spotify-style green, generic purple gradients, all-glass layouts, or an identical rounded card around every section.
- Inter/Outfit as a one-family default, emojis as structural icons, tiny 10pt explanatory copy, or placeholder-only form labels.
- Infinite animation unrelated to playback/loading, long result staggers, scroll-jacking, or layout-shifting focus effects.
- Dense technical explanation in the product UI.

## Delivery checks

- Validate type checking, server tests, Expo Doctor, and Android/iOS/web exports.
- Visually inspect Home, Search, Library, mini-player, full player, sheets, empty/loading/error states at 375px, a large phone, and landscape.
- Verify Reduce Motion, Dynamic Type, 44/48pt targets, contrast, focus order, safe areas, and that fixed controls do not cover content.
