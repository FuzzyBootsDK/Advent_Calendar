FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app

# Production dependencies only: jsdom and other devDependencies stay out of the image.
# --ignore-scripts: better-sqlite3 and sharp ship prebuilt binaries; the implicit node-gyp
# rebuild would otherwise fail because the slim image has no Python or compiler.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Build-time smoke test: a future dependency that needs an install script (skipped above) fails
# the build here instead of shipping an image that cannot start.
RUN node -e "require('sharp'); require('better-sqlite3')(':memory:').close()"

COPY src/ ./src/
COPY web/ ./web/
COPY scripts/hash-password.js ./scripts/hash-password.js

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
ENV ADVENT_DATA_DIR=/data
EXPOSE 8100 8101

# No curl in the slim image: use node, and fail unless both listeners answer 200.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const get=(p)=>new Promise((ok,no)=>require('http').get('http://127.0.0.1:'+p+'/healthz',(r)=>{r.resume();r.statusCode===200?ok():no(new Error(String(r.statusCode)))}).on('error',no)); Promise.all([get(8100),get(8101)]).then(()=>process.exit(0),()=>process.exit(1))"]

CMD ["node", "src/server.js"]
