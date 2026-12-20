#!/usr/bin/env bash
# Deploy / redeploy acv to a remote host without overwriting config or data.
# Usage: ./deploy.sh <user@host> <abs. path>
# Example: ./deploy.sh corona@vps.example.com /opt/acv

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

usage() {
  echo "Usage: $0 <user@host> <abs. path>" >&2
  echo "Example: $0 corona@vps.example.com /opt/acv" >&2
  exit 1
}

if [[ $# -ne 2 ]]; then
  usage
fi

TARGET_HOST="$1"
REMOTE_PATH="$2"

if [[ -z "$TARGET_HOST" || "$TARGET_HOST" == -* || "$TARGET_HOST" =~ [[:space:]] ]]; then
  echo "Error: Invalid host: $TARGET_HOST" >&2
  exit 1
fi

if [[ "$REMOTE_PATH" != /* ]]; then
  echo "Error: Target path must be an absolute path starting with '/': $REMOTE_PATH" >&2
  exit 1
fi

# Strip trailing slash(es), except when path is literally "/"
while [[ "$REMOTE_PATH" != "/" && "$REMOTE_PATH" == */ ]]; do
  REMOTE_PATH="${REMOTE_PATH%/}"
done

if [[ "$REMOTE_PATH" == "/" ]]; then
  echo "Error: Refusing to deploy directly to '/'" >&2
  exit 1
fi

if [[ "$REMOTE_PATH" == *"/../"* || "$REMOTE_PATH" == *"/.." || "$REMOTE_PATH" == *".."* ]]; then
  echo "Error: Target path must not contain '..': $REMOTE_PATH" >&2
  exit 1
fi

if [[ "$REMOTE_PATH" =~ [[:cntrl:]] ]]; then
  echo "Error: Target path contains control characters." >&2
  exit 1
fi

for cmd in ssh rsync; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: Required command not found: $cmd" >&2
    exit 1
  fi
done

for req_file in Dockerfile .dockerignore docker-compose.yml .env.example package.json package-lock.json server.js; do
  if [[ ! -f "$ROOT/$req_file" ]]; then
    echo "Error: Missing required local file: $req_file" >&2
    exit 1
  fi
done

if [[ ! -d "$ROOT/public" ]]; then
  echo "Error: Missing required local directory: public/" >&2
  exit 1
fi

REMOTE_PATH_Q="$(printf '%q' "$REMOTE_PATH")"

echo "==> Ensuring remote directory $REMOTE_PATH on $TARGET_HOST"
ssh "$TARGET_HOST" "mkdir -p $REMOTE_PATH_Q 2>/dev/null || (sudo mkdir -p $REMOTE_PATH_Q && sudo chown \"\$(id -un):\$(id -gn)\" $REMOTE_PATH_Q)"

# Seed docker-compose.yml and .env only on first deploy (never overwrite or modify existing ones)
COMPOSE_EXISTS="$(ssh "$TARGET_HOST" "test -f $REMOTE_PATH_Q/docker-compose.yml && echo yes || echo no")"
if [[ "$COMPOSE_EXISTS" == "no" ]]; then
  echo "==> Seeding docker-compose.yml on remote (will not be overwritten on future deploys)"
  rsync -az --ignore-existing "$ROOT/docker-compose.yml" "${TARGET_HOST}:${REMOTE_PATH}/docker-compose.yml"
else
  echo "==> Keeping existing remote docker-compose.yml untouched"
fi

ENV_EXISTS="$(ssh "$TARGET_HOST" "test -f $REMOTE_PATH_Q/.env && echo yes || echo no")"
ENV_SEEDED=0
if [[ "$ENV_EXISTS" == "no" ]]; then
  echo "==> Seeding .env from .env.example on remote (will not be overwritten on future deploys)"
  rsync -az --ignore-existing --chmod=F600 "$ROOT/.env.example" "${TARGET_HOST}:${REMOTE_PATH}/.env"
  ENV_SEEDED=1
else
  echo "==> Keeping existing remote .env untouched"
fi

RSYNC_EXCLUDES=(
  --include '.env.example'
  --exclude '.git/'
  --exclude '.git'
  --exclude '.gitignore'
  --exclude '.gitattributes'
  --exclude '.github/'
  --exclude 'node_modules/'
  --exclude 'data/'
  --exclude 'uploads/'
  --exclude 'tmp/'
  --exclude '.deploy-cache/'
  --exclude '.env'
  --exclude '.env.*'
  --exclude 'docker-compose.yml'
  --exclude 'docker-compose.yaml'
  --exclude 'docker-compose.override.yml'
  --exclude 'docker-compose.override.yaml'
  --exclude 'docker-compose.*.yml'
  --exclude 'docker-compose.*.yaml'
  --exclude '*.log'
  --exclude 'npm-debug.log*'
  --exclude '*.sqlite*'
  --exclude '*.db'
  --exclude '.DS_Store'
  --exclude '.idea/'
  --exclude '.vscode/'
  --exclude '.cursor/'
  --exclude 'agent-transcripts/'
  --exclude 'deploy.sh'
)

echo "==> Syncing build/runtime files to ${TARGET_HOST}:${REMOTE_PATH} (preserving config, data, uploads; excluding git)"
rsync -az --delete \
  --filter='protect .env' \
  --filter='protect .env.*' \
  --filter='protect docker-compose.yml' \
  --filter='protect docker-compose.yaml' \
  --filter='protect docker-compose.override.yml' \
  --filter='protect docker-compose.override.yaml' \
  --filter='protect docker-compose.*.yml' \
  --filter='protect docker-compose.*.yaml' \
  --filter='protect data/' \
  --filter='protect uploads/' \
  "${RSYNC_EXCLUDES[@]}" \
  "$ROOT/" \
  "${TARGET_HOST}:${REMOTE_PATH}/"

if [[ "$ENV_SEEDED" -eq 1 ]]; then
  echo "==> First deploy complete. Please edit ${REMOTE_PATH}/.env on ${TARGET_HOST} (set ADMIN_PASSWORD, PUBLIC_URL, etc.), then run:"
  echo "    ssh ${TARGET_HOST} \"cd $REMOTE_PATH_Q && docker compose up -d --build\""
  echo "    (or re-run this script)"
  exit 0
fi

echo "==> Building and restarting container on ${TARGET_HOST}"
ssh "$TARGET_HOST" "bash -s -- $REMOTE_PATH_Q" <<'REMOTE_BUILD'
set -euo pipefail
REMOTE_PATH="$1"
cd "$REMOTE_PATH"

if grep -qE '^ADMIN_PASSWORD=(|dein-sicheres-passwort)[[:space:]]*$' .env 2>/dev/null || ! grep -qE '^ADMIN_PASSWORD=.+' .env 2>/dev/null; then
  echo "Error: Please set a real ADMIN_PASSWORD in $REMOTE_PATH/.env before starting." >&2
  exit 1
fi

docker compose build --pull
docker compose up -d --force-recreate --remove-orphans
docker image prune -f >/dev/null 2>&1 || true
docker compose ps
echo "Deployed acv → $REMOTE_PATH"
REMOTE_BUILD

echo "==> Done"
