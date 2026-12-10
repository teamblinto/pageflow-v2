#!/usr/bin/env bash
# Runs on the server, as the only command that the key of GitHub Actions can start.
# Gets "<commit> <GitHub user>" as its command, and on stdin one line with a registry token, then
# a .tar.gz with compose.yaml, seccomp-chromium.json and this file.
set -euo pipefail

root=/opt/pageflow
read -r sha user <<< "${SSH_ORIGINAL_COMMAND:-}"
[[ $sha =~ ^[0-9a-f]{40}$ && $user =~ ^[A-Za-z0-9_-]+(\[bot\])?$ ]] || { echo 'Use: <commit> <GitHub user>' >&2; exit 64; }
exec 9> "$root/.lock"
flock --nonblock 9 || { echo 'Another deploy is running.' >&2; exit 1; }

# The login is gone when this ends.
DOCKER_CONFIG=$(mktemp -d)
export DOCKER_CONFIG
trap 'rm -rf "$DOCKER_CONFIG"' EXIT
IFS= read -r token
docker login ghcr.io --username "$user" --password-stdin <<< "$token" > /dev/null 2>&1 || { echo 'The registry refuses the token.' >&2; exit 1; }

previous=$(readlink "$root/current" || true)
release=$root/releases/$sha
rm -rf "$release.new"
mkdir -p "$release.new"
tar -xz --no-same-owner -C "$release.new"
ln -s "$root/secrets" "$release.new/secrets"
rm -rf "$release"
mv "$release.new" "$release"

compose() {
  local dir=$1
  shift
  PAGEFLOW_TAG=${dir##*/} docker compose --project-directory "$dir" --env-file "$root/.env" -f "$dir/compose.yaml" "$@" < /dev/null
}
setting() { sed -n "s/^$1=//p" "$root/.env"; }
start() {
  compose "$1" up --detach --no-build --remove-orphans --wait --wait-timeout 180 || return 1
  compose "$1" exec -T app pageflow doctor || return 1
  local name
  # The first time, Caddy still has to get the certificates.
  for name in APP PUBLIC PRIVATE; do
    curl --fail --silent --show-error --output /dev/null --max-time 10 --retry 12 --retry-delay 5 --retry-all-errors "$(setting "PAGEFLOW_${name}_URL")/healthz" || return 1
  done
}

compose "$release" pull --quiet
if ! start "$release"; then
  # Not printed: the repository is public, so anyone can read this output, and the logs hold visitors' addresses.
  (umask 077 && compose "$release" logs --timestamps --tail 500 > "$root/failed.log" 2>&1) || true
  compose "$release" ps --all --format 'table {{.Service}}\t{{.Status}}' || true
  echo "$sha doesn’t work. Its logs are in $root/failed.log on the server." >&2
  if [[ -n $previous && $previous != "$release" ]]; then
    if start "$previous"; then
      echo "Went back to ${previous##*/}." >&2
    else
      echo "${previous##*/} doesn’t start any more, probably because the database was migrated. Leaving $sha running." >&2
      compose "$release" up --detach --no-build --remove-orphans || true
    fi
  fi
  exit 1
fi

ln -sfn "$release" "$root/current"
install -m 0755 "$release/deploy.sh" /usr/local/bin/pageflow-deploy.new
mv /usr/local/bin/pageflow-deploy.new /usr/local/bin/pageflow-deploy

# Keeps this version and the one before it.
for dir in "$root"/releases/*; do
  [[ $dir == "$release" || $dir == "$previous" ]] || rm -rf "$dir"
done
docker image ls --filter "reference=$(setting PAGEFLOW_IMAGES)-*" --format '{{.Repository}}:{{.Tag}}' | while read -r image; do
  [[ -d $root/releases/${image##*:} ]] || docker image rm "$image" > /dev/null
done
echo "$sha is live."
