FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 STRETCH_DATA=/data
CMD ["node", "--disable-warning=ExperimentalWarning", "--max-old-space-size=160", "server.js"]
