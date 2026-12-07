FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 BASE_PATH=/library DATA_FILE=/app/data/library.json
WORKDIR /app
COPY --chown=node:node package.json server.mjs ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "server.mjs"]
