# etjs web server: website, WebAssembly client, WebSocket-to-UDP gateway and
# download proxy. Build the client first (make client). No game files are
# inside: players' browsers download the free release themselves, or mount a
# folder with etmain/pak0.pk3 ... pak2.pk3 at /data to serve your own.
FROM node:22-alpine

WORKDIR /app
COPY gateway/package.json gateway/package-lock.json gateway/
RUN cd gateway && npm ci --omit=dev --no-audit --no-fund
COPY gateway/src gateway/src
COPY web/public web/public
COPY LICENSE NOTICE ./
# what the server remembers across restarts; mount a volume here to keep it
RUN mkdir /state && chown node:node /state

ENV NODE_ENV=production \
    ETJS_HOST=0.0.0.0 \
    ETJS_PORT=8080 \
    ETJS_DATA_DIR=/data \
    ETJS_STATE_DIR=/state \
    ETJS_POLICY=master
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:8080/config.js || exit 1
CMD ["node", "gateway/src/server.mjs"]
