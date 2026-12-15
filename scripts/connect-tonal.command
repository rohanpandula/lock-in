#!/bin/zsh -f
set -eu
umask 077
cd "${0:A:h:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo 'Connect Lock In using your Tonal app login.'
echo 'This checks your profile and movement library through the unofficial API.'
echo 'Lock In saves session tokens in the private server database. Your password is discarded.'
IFS= read -r 'loginEmail?Tonal email: '
IFS= read -rs 'loginPassword?Tonal password (hidden): '
echo
statusCode=0
builtin printf '%s\n%s\n' "$loginEmail" "$loginPassword" | docker compose exec -T lockin node --disable-warning=ExperimentalWarning src/connect-tonal.js || statusCode=$?
unset loginEmail loginPassword
read -r '?Press Return to close.'
exit "$statusCode"
