# etjs web server: website, WebAssembly client, WebSocket-to-UDP gateway and
# download proxy. Build the client first (make client); game data is mounted
# at /data (etmain/pak0.pk3 ... pak2.pk3) and is never baked into the image.
FROM node:22-alpine

WORKDIR /app
COPY gateway/package.json gateway/package-lock.json* gateway/
RUN cd gateway && npm install --omit=dev --no-audit --no-fund
COPY gateway/src gateway/src
COPY web/public web/public

ENV ETJS_HOST=0.0.0.0 \
    ETJS_PORT=8080 \
    ETJS_DATA_DIR=/data \
    ETJS_POLICY=master
EXPOSE 8080
USER node
CMD ["node", "gateway/src/server.mjs"]
