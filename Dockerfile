FROM node:22-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV PUBLIC_DIR=/app/public

COPY backend/package.json ./backend/
COPY backend/config ./backend/config
COPY backend/knowledge ./backend/knowledge
COPY backend/src ./backend/src

COPY index.html robots.txt sitemap.xml ./public/
COPY assets ./public/assets

USER node
EXPOSE 8080

CMD ["node", "backend/src/server.js"]
