# syntax=docker/dockerfile:1.4
# Base images: ghcr.io/rhanka/base/*, pinned by digest (source of truth: base-images rollout.json).
#   node-dev: npm, busybox, bash, git, apk-tools. Build and dev only. No C toolchain, no Python.
#   node:     runtime. No shell, no package manager, uid 65532, entrypoint /usr/bin/node.
FROM ghcr.io/rhanka/base/node@sha256:5b1f222ce36091f57c82023e7c0b45ecdd24f28c72d40879e4f61c2f169ef5f5 AS runtime

# Native tools and fonts, installed on top of a copy of the runtime image so that apk
# resolves against exactly what production already ships (glibc, OpenSSL, CA bundle...).
FROM ghcr.io/rhanka/base/node-dev@sha256:11975b72663ddc26496810c2619c41b4cdd398ec5bade50847f222264242f2dd AS native
USER 0
RUN apk add --no-cache curl
COPY --from=runtime / /rootfs/
# --no-scripts: the target tree has no shell, so package scripts and triggers cannot run.
# libreoffice-26.8-core ships Writer without the pyuno package, which would pull in Python.
# pandoc has no Wolfi package; no application code calls it (DOCX is read in TypeScript).
RUN apk add --root /rootfs --no-cache --no-scripts \
    fontconfig \
    font-liberation \
    font-noto-cjk \
    libreoffice-26.8-core \
    poppler-utils \
    ttf-dejavu
# Lato (Celestial template rendering) comes from upstream, checksummed.
# Inter is removed from the api image: only the UI shell's CSS variables reference it.
RUN set -eu; \
    lato=/rootfs/usr/share/fonts/lato; \
    mkdir -p "$lato"; \
    for f in Regular Bold Italic BoldItalic; do \
      curl -fsSL -o "$lato/Lato-$f.ttf" "https://github.com/google/fonts/raw/main/ofl/lato/Lato-$f.ttf"; \
    done; \
    cd "$lato"; \
    printf '%s  %s\n' \
      d636e4683231f931eda222d588e944d082bfd3bdba02f928bee461c0f185b251 Lato-Regular.ttf \
      8a0aace75d33794eece4b28187bfc1df0bbd2888b5d8a56e01788c8d65d16be1 Lato-Bold.ttf \
      e399c44efe1387100531d26c7e4800c5d12251b890d6654a3098c7c679cb1786 Lato-Italic.ttf \
      62c1b7f0d2e74b45960154c3520efc337b553db0961bfdc950d5618334596cc8 Lato-BoldItalic.ttf \
      | sha256sum -c -
# lo-light: targeted LibreOffice removal, step 1a — data only (UI icon sets, non-Writer
# module configs, gallery/templates/help). Disjoint paths, see lo-light study section (b).
RUN rm -rf \
    /rootfs/usr/lib/libreoffice/share/config/images_karasa_jaga_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_elementary_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_karasa_jaga.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_elementary.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sukapura_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sukapura_dark_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_colibre_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sukapura.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_colibre_dark_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_colibre.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sukapura_dark.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_colibre_dark.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sifr.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sifr_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sifr_dark_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_sifr_dark.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_breeze.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_breeze_dark.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_breeze_dark_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/images_breeze_svg.zip \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/scalc \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/sweb \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/simpress \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/sabpilot \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/sdraw \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/sbibliography \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/schart \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/spropctrlr \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/smath \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/scanner \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/BasicIDE \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbapp \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/sglobal \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbquery \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/swxform \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbtdata \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/swform \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbtable \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbreport \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbrelation \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/swreport \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/StartModule \
    /rootfs/usr/lib/libreoffice/share/config/soffice.cfg/modules/dbbrowser \
    /rootfs/usr/lib/libreoffice/share/gallery \
    /rootfs/usr/lib/libreoffice/share/template \
    /rootfs/usr/lib/libreoffice/share/xslt \
    /rootfs/usr/lib/libreoffice/share/basic \
    /rootfs/usr/lib/libreoffice/share/uno_packages \
    /rootfs/usr/lib/libreoffice/help \
    /rootfs/usr/lib/libreoffice/readmes \
    /rootfs/usr/lib/libreoffice/CREDITS.fodt \
    /rootfs/usr/lib/libreoffice/share/wizards \
    /rootfs/usr/lib/libreoffice/share/wordbook \
    /rootfs/usr/lib/libreoffice/share/tipoftheday \
    /rootfs/usr/lib/libreoffice/share/toolbarmode \
    /rootfs/usr/lib/libreoffice/share/palette \
    /rootfs/usr/lib/libreoffice/share/themes
# fc-cache runs in a chroot so the cached font paths match production. Whole-second directory
# mtimes keep that cache valid once COPY has dropped the nanoseconds (else 12 s on first use).
# node and zoneinfo are dropped from the copy: the production base already has them.
# terminfo is useless without a terminal. Hard links (terminfo, zoneinfo) break the layer written
# by some builders when a tree is copied to another path; the final check keeps the tree link-free.
RUN find /rootfs/usr/share/fonts -type d -exec touch -d '2026-01-01 00:00:00' {} + && \
    chroot /rootfs /usr/bin/fc-cache -f && \
    rm -rf /rootfs/usr/bin/node /rootfs/usr/share/zoneinfo /rootfs/etc/terminfo && \
    mkdir /data && \
    links="$(find /rootfs -xdev -type f -links +1)" && \
    if [ -n "$links" ]; then echo "unexpected hard links:" >&2; echo "$links" >&2; exit 1; fi
# Upstream's launcher is a shell script; this one runs on node (see the file header).
COPY --chmod=0755 api/docker/libreoffice.cjs /rootfs/usr/bin/libreoffice

FROM ghcr.io/rhanka/base/node-dev@sha256:11975b72663ddc26496810c2619c41b4cdd398ec5bade50847f222264242f2dd AS base
# Root in build and dev stages only: dev bind-mounts sources owned by the host user.
USER 0
# Bound every native tool's scratch space inside /tmp (mounted as tmpfs at runtime).
# No native tool may write to the writable layer (HOME, XDG_*, npm cache).
ENV HOME=/tmp/home \
    XDG_CONFIG_HOME=/tmp/xdg-config \
    XDG_CACHE_HOME=/tmp/xdg-cache \
    XDG_DATA_HOME=/tmp/xdg-data \
    TMPDIR=/tmp \
    MAGICK_TMPDIR=/tmp \
    NPM_CONFIG_CACHE=/tmp/npm-cache \
    SAL_USE_VCLPLUGIN=svp \
    LANG=C.UTF-8
# npm comes from node-dev (11.x), pinned with the image digest: no `npm install -g npm@latest`.
WORKDIR /app
# Workspace manifests first so Docker can cache the install layer when only sources change.
COPY package.json package-lock.json ./
COPY core/typescript/package.json core/typescript/
COPY api/package.json api/
COPY ui/package.json ui/

FROM base AS prod-deps
RUN npm ci --omit=dev --workspaces --include-workspace-root

FROM base AS deps
RUN npm ci
COPY core/ core/
COPY api/ api/
COPY ui/ ui/
WORKDIR /app/api

FROM deps AS development
# Same native tools and fonts as production.
COPY --from=native /rootfs/usr/ /usr/
COPY --from=native /rootfs/etc/fonts/ /etc/fonts/
COPY --from=native /rootfs/var/cache/fontconfig/ /var/cache/fontconfig/
CMD ["npm", "run", "dev"]

FROM deps AS build
RUN npm run build

FROM runtime AS production
# Same scratch-space confinement as the base stage — keep native tools out of the writable layer.
ENV HOME=/tmp/home \
    XDG_CONFIG_HOME=/tmp/xdg-config \
    XDG_CACHE_HOME=/tmp/xdg-cache \
    XDG_DATA_HOME=/tmp/xdg-data \
    TMPDIR=/tmp \
    MAGICK_TMPDIR=/tmp \
    SAL_USE_VCLPLUGIN=svp \
    LANG=C.UTF-8 \
    NODE_ENV=production
COPY --from=native /rootfs/ /
COPY --from=native --chown=65532:65532 /data/ /data/
WORKDIR /app
# Workspace root + member manifests, with the production dependencies resolved by npm ci.
COPY --from=prod-deps /app/ ./
COPY --from=build /app/api/dist api/dist
# Runtime prompt assets loaded by @cv-transpose/core after API bundling.
COPY --from=deps /app/core/spec core/spec
# Template and toolkit files (live under the api workspace)
COPY --from=deps /app/api/templates api/templates
# Lato TTF for the orchestrator's DOCX font embedding (defaultLatoSource(process.cwd())).
COPY --from=deps /app/api/assets/fonts/lato api/assets/fonts/lato
WORKDIR /app/api
# The base entrypoint is /usr/bin/node; uid 65532 is inherited from the base image.
CMD ["dist/index.js"]
