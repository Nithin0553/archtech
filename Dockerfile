FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
COPY package.json ./
COPY server ./server
COPY shared ./shared
COPY public ./public
RUN mkdir -p /data && chown -R node:node /app
# Railway volumes are root-owned at mount time; entrypoint grants /data to the app user.
EXPOSE 3000
ENTRYPOINT ["/bin/sh", "/app/server/entrypoint.sh"]
