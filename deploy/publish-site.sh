#!/bin/sh
# Runs in the one-off `site` service (`compose run --rm site`, from release.sh and `deploy.sh env`;
# #454). Puts the site's new build and the Caddyfile on the `site` volume, which the web
# container (Caddy) mounts at /srv, without stopping Caddy:
#
#   /srv/Caddyfile            Caddy's config (release.sh then runs `caddy reload`)
#   /srv/releases/<stamp>/    one build of the site, with its runtime env.txt
#   /srv/current              symlink to the release Caddy serves (the Caddyfile's root)
#
# The new release is copied in full first and then `current` is switched to it in one rename, so
# a request sees either the old site or the new one, never half of each. The newest three
# releases are kept.
set -eu
vol=/srv
caddyfile=/deploy/Caddyfile

# A Caddyfile that doesn't load never reaches the volume (a Caddy restart would read it)
caddy validate --config "$caddyfile" --adapter caddyfile

stamp=$(date -u +%Y%m%d%H%M%S)
while [ -e "$vol/releases/$stamp" ]; do
    sleep 1
    stamp=$(date -u +%Y%m%d%H%M%S)
done
staging="$vol/staging"
rm -rf "$staging"
mkdir -p "$vol/releases" "$staging"
cp -a /site/. "$staging/"

# The browser's runtime env (/env.txt, read by src/root.vue), from this container's env
api="https://${API_DOMAIN}"
cat > "$staging/env.txt" <<EOF
{
    "ENV": "production",
    "LOG_LEVEL": "INFO",
    "HORIZON_BE_PUB_HTTP_URL": "${api}",
    "HORIZON_PRC_PUB_HTTP_URL": "${api}",
    "HORIZON_FS_PUB_HTTP_URL": "${api}",
    "HORIZON_API_PUB_HTTP_URL": "${api}/api",
    "HORIZON_SB_PUB_WS_URL": "wss://${WS_DOMAIN}"
}
EOF

mv "$staging" "$vol/releases/$stamp"
# Relative, so it resolves the same in this container and in Caddy's. mv -T (GNU coreutils)
# renames the new link over the old one atomically.
ln -sfn "releases/$stamp" "$vol/current.new"
mv -T "$vol/current.new" "$vol/current"

cp "$caddyfile" "$vol/Caddyfile.new"
mv -f "$vol/Caddyfile.new" "$vol/Caddyfile"

# The glob sorts by name, so by time: remove all but the last three (the newest is $stamp)
set -- "$vol"/releases/*
while [ "$#" -gt 3 ]; do
    if [ "$1" != "$vol/releases/$stamp" ]; then rm -rf "$1"; fi
    shift
done
echo "Published the site as release $stamp"
