# syntax=docker/dockerfile:1.4
# Base images: ghcr.io/rhanka/base/*, pinned by digest (source of truth: base-images rollout.json).
FROM ghcr.io/rhanka/base/node-dev@sha256:11975b72663ddc26496810c2619c41b4cdd398ec5bade50847f222264242f2dd AS base
# Root in build and dev stages only: dev bind-mounts sources owned by the host user.
USER 0
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .

FROM base AS development
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

FROM base AS build
ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

# Unprivileged nginx (uid 65532): no shell, pid and temp files under /tmp, port 8080.
FROM ghcr.io/rhanka/base/web@sha256:9b6202a18408c3b8bf8882fb80139f3ba41b6541d3b676fc09b800961144b8fa AS production
COPY --from=build /app/build /usr/share/nginx/html
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
