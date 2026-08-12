-- Nocturne account data only. Run this in the SQL editor of YOUR Supabase
-- project. Audio files, device paths, stream URLs, and provider credentials do
-- not belong in these tables.

create table if not exists public.nocturne_users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9_.-]{2,31}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  password_hash jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.nocturne_sessions (
  token_digest text primary key check (char_length(token_digest) = 64),
  user_id uuid not null references public.nocturne_users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists nocturne_sessions_user_expires
  on public.nocturne_sessions (user_id, expires_at desc);

create table if not exists public.nocturne_tracks (
  user_id uuid not null references public.nocturne_users(id) on delete cascade,
  id text not null check (id ~ '^saved_[a-f0-9]{24}$'),
  title text not null check (char_length(title) between 1 and 160),
  artist text not null check (char_length(artist) between 1 and 120),
  source_url text not null,
  artwork_url text not null default '',
  duration_seconds integer not null default 0 check (duration_seconds between 0 and 86400),
  genre text not null default 'Other' check (char_length(genre) between 1 and 40),
  liked boolean not null default false,
  play_count integer not null default 0 check (play_count between 0 and 10000),
  last_played_at timestamptz,
  added_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.nocturne_playlists (
  id text primary key check (id ~ '^pl_[A-Za-z0-9_-]+$'),
  user_id uuid not null references public.nocturne_users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now()
);

create index if not exists nocturne_playlists_user_name
  on public.nocturne_playlists (user_id, name);

create table if not exists public.nocturne_playlist_tracks (
  playlist_id text not null references public.nocturne_playlists(id) on delete cascade,
  track_id text not null,
  position integer not null check (position >= 0),
  primary key (playlist_id, track_id),
  unique (playlist_id, position)
);

create table if not exists public.nocturne_recommendation_profiles (
  user_id uuid primary key references public.nocturne_users(id) on delete cascade,
  genre_plays jsonb not null default '{}'::jsonb,
  artist_plays jsonb not null default '{}'::jsonb,
  recent_source_urls jsonb not null default '[]'::jsonb,
  recent_artists jsonb not null default '[]'::jsonb,
  recent_genres jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- No browser or phone client should talk to these tables directly. The Vercel
-- data API uses the Supabase service-role key server-side and enforces account
-- ownership before every read or write.
alter table public.nocturne_users enable row level security;
alter table public.nocturne_sessions enable row level security;
alter table public.nocturne_tracks enable row level security;
alter table public.nocturne_playlists enable row level security;
alter table public.nocturne_playlist_tracks enable row level security;
alter table public.nocturne_recommendation_profiles enable row level security;

-- The service role is used only by the Vercel data API. No anon or
-- authenticated browser/client role receives table privileges.
grant select, insert, update, delete on all tables in schema public to service_role;
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
