# The Worker on Node, for a server of one's own (README.md, "On a server").
# Build the file it runs first:
#   npm run build:node && docker build --platform linux/amd64 .
FROM node:24-alpine
ENV NODE_ENV=production TZ=UTC PORT=3000
COPY dist/node/server.cjs /app/
USER 65532:65532
EXPOSE 3000
CMD ["node", "/app/server.cjs"]
