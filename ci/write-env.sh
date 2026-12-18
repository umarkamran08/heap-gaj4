#!/usr/bin/env bash
# Env files CI writes from repo secrets (the workflow's "Write env files" step runs this). Never print a secret.
set -eu
[ -n "${OPENAI_API_KEY:-}" ] || echo "::warning::secret OPENAI_API_KEY is not set; the Copilot Runtime will fail"
umask 077
# Doc: export OPENAI_API_KEY before npx tsx server.ts; start-all.sh sources runtime.env (gitignored).
printf 'OPENAI_API_KEY=%s\n' "${OPENAI_API_KEY:-}" > runtime.env
