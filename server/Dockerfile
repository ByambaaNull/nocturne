FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates python3 python3-pip \
  && pip3 install --break-system-packages --no-cache-dir yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server/server.mjs ./server/server.mjs

ENV MUSIC_HOST=0.0.0.0 \
    MUSIC_PORT=8787 \
    NODE_ENV=production \
    MUSIC_LIBRARY_FILE=/data/music_library.json \
    MUSIC_PLAYLISTS_FILE=/data/playlists.json \
    MUSIC_USER_STATE_FILE=/data/user_state.json \
    MUSIC_DIR=/data/music \
    YTDLP_PYTHON=python3

RUN mkdir -p /data/music
VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server/server.mjs"]
