FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/core/package.json packages/core/package.json
RUN npm install
COPY . .
WORKDIR /app/apps/web
RUN npm run build
CMD ["npm", "run", "start"]
