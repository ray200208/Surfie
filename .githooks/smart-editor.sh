#!/bin/sh
# wHACKiest 2026 Brownie Challenge 1 — Zero-Vim Smart Editor
# Configured via: git config core.editor "sh .githooks/smart-editor.sh"

COMMIT_MSG_FILE="$1"
GIT_DIR="$(git rev-parse --git-dir 2>/dev/null || echo .git)"
MARKER="$GIT_DIR/.WHACKIEST_APPROVED"

# If the developer already approved the message in prepare-commit-msg, skip launching Vim!
if [ -f "$MARKER" ]; then
  rm -f "$MARKER"
  exit 0
fi

# Otherwise (e.g., user chose [E] Edit in external editor), open the friendliest available editor
if command -v code >/dev/null 2>&1; then
  exec code --wait "$COMMIT_MSG_FILE"
fi

case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*)
    if command -v notepad >/dev/null 2>&1; then
      exec notepad "$COMMIT_MSG_FILE"
    fi
    ;;
esac

if command -v nano >/dev/null 2>&1; then
  exec nano "$COMMIT_MSG_FILE"
fi

exec vi "$COMMIT_MSG_FILE"
