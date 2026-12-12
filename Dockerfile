FROM node:22-alpine AS build

WORKDIR /app

COPY package.json ./
COPY src/frontend/package.json ./src/frontend/package.json
COPY src/backend/package.json ./src/backend/package.json
RUN npm install

COPY src/frontend ./src/frontend
RUN npm run build --workspace=foxlight-frontend

FROM nginx:alpine

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/src/frontend/dist /usr/share/nginx/html

EXPOSE 80
