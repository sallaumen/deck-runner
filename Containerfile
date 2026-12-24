FROM docker.io/library/node:22-bookworm-slim AS node
FROM docker.io/library/elixir:1.19.5-otp-27 AS mix-base
ENV DEBIAN_FRONTEND=noninteractive MIX_ENV=test ERL_FLAGS="+S 3:3" HEX_CACERTS_PATH=/etc/ssl/certs/ca-certificates.crt
RUN printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d && chmod +x /usr/sbin/policy-rc.d && apt-get update && apt-get install -y --no-install-recommends postgresql postgresql-client python3 ca-certificates build-essential git curl && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN mix local.hex --force && mix local.rebar --force
RUN apt-get update && apt-get install -y --no-install-recommends jq sqlite3 zstd && rm -rf /var/lib/apt/lists/* && useradd -m -u 1000 runner && cp -a /root/.mix /opt/mix && mkdir -p /opt/hex && chown -R runner:runner /opt/mix /opt/hex
ENV MIX_HOME=/opt/mix HEX_HOME=/opt/hex
RUN apt-get update && apt-get install -y --no-install-recommends gh && rm -rf /var/lib/apt/lists/*
COPY run-project.sh /usr/local/bin/run-project
RUN chmod +x /usr/local/bin/run-project
ENTRYPOINT ["/usr/local/bin/run-project"]

# Bookworm ships ImageMagick 6. Build the security-patched Debian 13 source
# against Bookworm's libraries without mixing binary distributions.
FROM mix-base AS imaging
WORKDIR /tmp/imaging
RUN printf '%s\n' 'deb-src https://deb.debian.org/debian trixie main' \
    'deb-src https://deb.debian.org/debian-security trixie-security main' > /tmp/im.list \
 && apt-get -o Dir::Etc::sourcelist=/tmp/im.list -o Dir::Etc::sourceparts=- update \
 && apt-get -o Dir::Etc::sourcelist=/tmp/im.list -o Dir::Etc::sourceparts=- source imagemagick \
 && cd imagemagick-7.* \
 && ./configure --prefix=/opt/imagemagick --disable-shared --without-perl --without-x \
      --disable-openmp --disable-hdri --with-quantum-depth=16 --disable-docs \
 && make -j2 && make install

FROM mix-base
COPY --from=imaging /opt/imagemagick/bin/magick /usr/local/bin/magick
COPY --from=imaging /opt/imagemagick/etc/ /opt/imagemagick/etc/
RUN magick -version | grep -q '^Version: ImageMagick 7' \
 && for format in png jpeg webp; do \
      magick -size 3x2 xc:red "$format:-" | magick identify -format '%wx%h' - | grep -qx 3x2 || exit 1; \
    done
