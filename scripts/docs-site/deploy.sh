#!/usr/bin/env bash
#
# Changes the published documentation site and pushes the change.
#
#   deploy.sh <site> <message> <command>...
#
# <site> is a checkout of the gh-pages branch, <message> describes the commit, and <command>
# changes the files of the site. Two deploys can run at once, for example when a commit and its
# tag are pushed together. The one that loses the race starts over from the site as the other
# left it, so that neither undoes the work of the other.

set -euo pipefail

site=$1
message=$2
shift 2

for attempt in 1 2 3 4 5; do
  git -C "$site" fetch --quiet origin gh-pages
  git -C "$site" reset --quiet --hard FETCH_HEAD
  git -C "$site" clean --quiet -fdx

  "$@"

  git -C "$site" add --all
  if git -C "$site" diff --cached --quiet; then
    echo 'The site is up to date already.'
    exit 0
  fi
  git -C "$site" \
    -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --quiet --message "$message"
  if git -C "$site" push --quiet origin HEAD:gh-pages; then
    echo 'Pushed the site.'
    exit 0
  fi
  echo "The site changed in the meantime. Starting over (attempt $attempt of 5)."
done

echo 'Could not push the site.' >&2
exit 1
