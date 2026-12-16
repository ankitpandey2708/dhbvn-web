#!/bin/sh
# Vercel "Ignored Build Step" (vercel.json → ignoreCommand).
# Exit 0 = skip the build, exit 1 = build. Any doubt → build.
#
# Skips only when every change since the last deployed commit is a root *.md
# file or under docs/ or specs/ (Quint models + their tests). public/**/SKILL.md
# is served, so it still deploys.

base="${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}"

# Vercel clones shallowly, so the previous commit is usually missing: fetch it.
if ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  git fetch --quiet --depth=1 origin "$base" 2>/dev/null || { echo "Can't fetch $base, building."; exit 1; }
fi

if git diff --quiet "$base" HEAD -- . ':(exclude,glob)*.md' ':(exclude,glob)docs/**' ':(exclude,glob)specs/**'; then
  echo "Only docs changed since $base, skipping build."
  exit 0
fi
echo "Code changed since $base, building."
exit 1
