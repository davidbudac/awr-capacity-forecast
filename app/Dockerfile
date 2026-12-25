# Build from the repository root: docker build -f app/Dockerfile -t awrcap-control-center .
FROM node:24-slim AS build
WORKDIR /src
COPY app/package.json app/package-lock.json app/
RUN cd app && npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN cd app && node dev/build.mjs

FROM node:24-slim
ENV NODE_ENV=production AWRCAP_HOST=0.0.0.0 AWRCAP_DATA_DIR=/data
COPY --from=build /src/app/dist/server /app/dist/server
COPY --from=build /src/app/dist/web /app/dist/web
COPY --from=build /src/app/dist/suite /app/dist/suite
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 7820
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:7820/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/dist/server/main.js"]
