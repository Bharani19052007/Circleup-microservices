# Node.js runtime
FROM node:22-bookworm-slim

# Production environment
ENV NODE_ENV=production

# Service working directory
WORKDIR /app/services/group-service

# Copy dependency files
COPY services/group-service/package.json ./
COPY services/group-service/package-lock.json ./

# Install production dependencies
RUN npm ci --omit=dev \
    && npm cache clean --force

# Copy shared gRPC proto files
COPY proto/ /app/proto/

# Copy application source code
COPY services/group-service/src/ ./src/

# Run as a non-root user
USER node

# REST API port
EXPOSE 3002

# gRPC port
EXPOSE 50052

# Start Group Service
CMD ["node", "src/server.js"]