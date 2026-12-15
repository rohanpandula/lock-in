FROM node:24.22.1-alpine3.23
WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public
ENV DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
