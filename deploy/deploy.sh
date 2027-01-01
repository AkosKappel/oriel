#!/usr/bin/env bash
# Deploys a new Oriel image. Run in the deploy folder (~/deploy/oriel):
#   ./deploy.sh              the commit of the latest green CI run on main
#   ./deploy.sh sha-1234567  a specific image tag (also how to roll back)
# Steps: check the image exists, dump the database, switch IMAGE_TAG, pull, start (the
# migrate container runs first), wait for the health check, run the smoke test. Nothing is
# rolled back automatically: migrations only move forward, so the script prints the command
# for going back instead. Every deploy is appended to deploys.log.
set -euo pipefail
# Dumps hold users' notes: readable by the owner only.
umask 077
cd "$(dirname "$0")"

repo=AkosKappel/oriel
image=ghcr.io/akoskappel/oriel
url=$(grep '^BETTER_AUTH_URL=' .env | cut -d= -f2-)
backup_dir=$(grep '^BACKUP_DIR=' .env | cut -d= -f2-)

if [[ $# -ge 1 ]]; then
  tag=$1
else
  sha=$(gh run list -R "$repo" --workflow ci.yml --branch main --status success \
    --limit 1 --json headSha --jq '.[0].headSha')
  [[ -n "$sha" ]] || { echo "No green CI run on main found" >&2; exit 1; }
  tag="sha-${sha:0:7}"
fi

# The container decides what is running: .env already names the new tag when a deploy fails.
# One that is up but failed the smoke test is deployed again too.
container=$(docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' oriel-prod-app 2>/dev/null || true)
if [[ "$container" == "$image:$tag healthy" && "$(tail -n 1 deploys.log 2>/dev/null)" != *" failed" ]]; then
  echo "Already running $tag"
  exit 0
fi
running=${container%% *}
running=${running##*:}
# The last version that deployed well, other than this one.
previous=$(awk -v tag="$tag" '$NF == "ok" && $(NF - 1) != tag { last = $(NF - 1) } END { print last }' deploys.log 2>/dev/null || true)
docker manifest inspect "$image:$tag" >/dev/null ||
  { echo "Image $image:$tag not found on GHCR" >&2; exit 1; }

echo "Deploying $tag (running: ${running:-none})"

# A dump right before the migrations, kept with the nightly ones (14 days). The time in the name
# keeps a second attempt from replacing the dump of the first.
dump="$backup_dir/oriel-$(date +%F-%H%M%S)-before-$tag.dump"
docker compose exec -T db pg_dump -U oriel -d oriel --format=custom >"$dump.part"
mv "$dump.part" "$dump"
echo "Database saved to $dump ($(du -h "$dump" | cut -f1))"

sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$tag/" .env
docker compose pull -q migrate app
docker compose up -d

echo -n "Waiting for the app to be healthy"
for _ in $(seq 1 60); do
  state=$(docker inspect -f '{{.State.Health.Status}}' oriel-prod-app 2>/dev/null || true)
  [[ "$state" == "healthy" ]] && break
  echo -n .
  sleep 2
done
echo " $state"

result=failed
if [[ "$state" == "healthy" ]] && node smoke.ts "$url"; then
  result=ok
fi
echo "$(date -Iseconds) ${running:-none} -> $tag $result" >>deploys.log

if [[ "$result" != ok ]]; then
  echo "Deploy of $tag failed. Logs: docker compose logs migrate powersync-setup app powersync" >&2
  if [[ -n "$previous" ]]; then
    echo "Back to the previous version (same database schema only): ./deploy.sh $previous" >&2
  fi
  echo "Data as it was before: see the restore command in operations.md, with $dump" >&2
  exit 1
fi
echo "Deployed $tag"
