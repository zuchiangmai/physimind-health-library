# Public library service and offline builder. Pin the base image by digest at deploy time.
FROM node:24-alpine
RUN apk add --no-cache git
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY ops ./ops
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 PUB_DIR=/pub HOME=/tmp
USER 1000:1000
EXPOSE 8080
CMD ["node", "src/server/main.ts"]
