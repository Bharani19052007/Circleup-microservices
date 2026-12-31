FROM node:24-alpine

ENV NODE_ENV=production

WORKDIR /app

COPY package*.json ./

RUN npm ci --ignore-scripts --omit=dev && npm cache clean --force

COPY --chown=node:node src/ ./src/
COPY --chown=node:node producer/*.js ./producer/

USER node

EXPOSE 5008 50058 50158

HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:5008/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
