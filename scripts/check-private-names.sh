#!/usr/bin/env bash
# Fail when a tracked file, path or Office document text matches
# PRIVATE_NAME_PATTERN, an extended regex (case-insensitive) kept in a CI
# secret. The repository and its CI logs are public, so the script never
# prints a match: paths are printed with any matching part masked.
#
#   PRIVATE_NAME_PATTERN='...' scripts/check-private-names.sh
#
# REQUIRE_PATTERN=true makes a missing pattern an error (CI on this
# repository); otherwise a missing pattern skips the check (fork PRs, where
# secrets are not available).
set -euo pipefail

pattern="${PRIVATE_NAME_PATTERN:-}"
if [ -z "$pattern" ]; then
  if [ "${REQUIRE_PATTERN:-false}" = "true" ]; then
    echo "PRIVATE_NAME_PATTERN is not set" >&2
    exit 1
  fi
  echo "PRIVATE_NAME_PATTERN is not set; check skipped"
  exit 0
fi

mask() {
  sed -E "s/${pattern}/***/Ig"
}

found=0

# 1. Tracked path names.
paths=$(git ls-files | grep -E -i -- "$pattern" || true)
if [ -n "$paths" ]; then
  echo "Tracked paths matching the private-name pattern:"
  printf '%s\n' "$paths" | mask | sed 's/^/  /'
  found=1
fi

# 2. Text content (binary files are skipped; lockfile hashes can contain
#    the letters by chance).
texts=$(git grep -I -l -i -E -e "$pattern" -- . ':!*package-lock.json' || true)
if [ -n "$texts" ]; then
  echo "Tracked text files matching the private-name pattern:"
  printf '%s\n' "$texts" | mask | sed 's/^/  /'
  found=1
fi

# 3. Text inside Office Open XML documents (zip containers).
while IFS= read -r file; do
  [ -n "$file" ] || continue
  # No `grep -q` here: with pipefail, grep exiting early makes unzip fail
  # with SIGPIPE and the whole test false.
  if { unzip -p "$file" 2>/dev/null || true; } | grep -a -E -i -- "$pattern" >/dev/null; then
    echo "Office document text matching the private-name pattern:"
    printf '  %s\n' "$file" | mask
    found=1
  fi
done < <(git ls-files -- '*.docx' '*.dotx' '*.xlsx' '*.pptx')

if [ "$found" -ne 0 ]; then
  echo "Private names found in tracked files (see masked list above)." >&2
  exit 1
fi
echo "No private name in tracked files."
