FROM node:20-bookworm-slim
WORKDIR /app
COPY . .
RUN npm --prefix backend install && npm --prefix frontend install && npm --prefix frontend run build
RUN cd backend && npx playwright install --with-deps chromium
ENV NODE_ENV=production
CMD ["node", "backend/src/server.js"]
