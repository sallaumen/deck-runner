# Only login shells opened in a front worktree opt in. The shim rechecks cwd.
case "$PWD/" in
  "$HOME"/projects/(beatgrid|o_colmex|forrozin_page)/.claude/worktrees/*|/tmp/beatgrid-*|/private/tmp/beatgrid-*)
    if [[ -x "$HOME/.local/lib/deck-runner-lanes/bin/mix" && ":$PATH:" != *":$HOME/.local/lib/deck-runner-lanes/bin:"* ]]; then
      export PATH="$HOME/.local/lib/deck-runner-lanes/bin:$PATH"
    fi ;;
esac
