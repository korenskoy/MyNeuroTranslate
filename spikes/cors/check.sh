#!/usr/bin/env bash
set -euo pipefail

chrome_origin=chrome-extension://abcdefghijklmnopabcdefghijklmnop
firefox_origin=moz-extension://b4fc3d29-490e-4730-87ea-d687d7599d75

probe() {
  local method=$1 url=$2 origin=$3
  shift 3
  local headers
  if headers=$(curl --silent --show-error --connect-timeout 8 --max-time 16 \
    --dump-header - --output /dev/null --request "$method" --header "Origin: $origin" "$@" "$url"); then
    printf '%s\n' "$headers" | tr -d '\r' | awk '/^HTTP\// || tolower($0) ~ /^access-control-allow-/'
  else
    printf 'curl failed\n'
  fi
}

for origin in "$chrome_origin" "$firefox_origin"; do
  for target in \
    'Anthropic|https://api.anthropic.com/v1/messages' \
    'OpenAI|https://api.openai.com/v1/chat/completions' \
    'OpenRouter|https://openrouter.ai/api/v1/chat/completions' \
    'Gemini|https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'; do
    IFS='|' read -r provider url <<< "$target"
    request_headers='authorization, content-type'
    post_headers=()
    if [[ $provider == Anthropic ]]; then
      request_headers='x-api-key, anthropic-version, content-type, anthropic-dangerous-direct-browser-access'
      post_headers=(--header 'anthropic-version: 2023-06-01' --header 'anthropic-dangerous-direct-browser-access: true')
    fi

    printf '\n%s %s OPTIONS\n' "$provider" "$origin"
    probe OPTIONS "$url" "$origin" \
      --header 'Access-Control-Request-Method: POST' --header "Access-Control-Request-Headers: $request_headers"

    printf '%s %s POST without credentials\n' "$provider" "$origin"
    probe POST "$url" "$origin" --header 'Content-Type: application/json' --data '{}' ${post_headers[@]+"${post_headers[@]}"}
  done
done
printf '\nOllama /api/version\n'
probe GET http://localhost:11434/api/version "$chrome_origin"
