FROM node:22-bookworm-slim

WORKDIR /app
COPY server/server.mjs ./server/server.mjs

ENV MUSIC_HOST=0.0.0.0 \
    MUSIC_PORT=8787 \
    NODE_ENV=production \
    MUSIC_USER_STATE_FILE=/data/user_state.json

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server/server.mjs"]
