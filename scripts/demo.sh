#!/usr/bin/env bash
# Quick live-demo checks. Usage: scripts/demo.sh <short-code>
set -euo pipefail
cd "$(dirname "$0")/../infra"
URL=$(terraform output -raw app_url); API=$(terraform output -raw api_gateway_endpoint)
echo "== 1. Health through CloudFront (HTTPS)";  curl -s "$URL/api/health"; echo
echo "== 2. HTTP is upgraded to HTTPS";          curl -s -o /dev/null -w "%{http_code} -> %{redirect_url}\n" "http://${URL#https://}/"
echo "== 3. Direct API access is blocked";       curl -s -o /dev/null -w "%{http_code}\n" "$API/api/health"
echo "== 4. Management API needs a login";       curl -s -o /dev/null -w "%{http_code}\n" "$URL/api/links"
if [ -n "${1:-}" ]; then
  echo "== 5. Redirect";                         curl -s -o /dev/null -D - "$URL/r/$1" | grep -iE "^(HTTP|location|x-ratelimit)"
fi
echo "== Dashboard: $(terraform output -raw dashboard_url)"
