#!/usr/bin/env bash
# Exports load-test evidence (per-minute metrics for the last N minutes) to CSV for the report.
# Usage: scripts/export-metrics.sh [minutes=30]   (run from repo root, after terraform apply)
set -euo pipefail
MIN=${1:-30}
cd "$(dirname "$0")/../infra"
REGION=$(terraform output -raw cognito_hosted_ui | sed -E 's/.*auth\.([a-z0-9-]+)\.amazoncognito.*/\1/')
API=$(terraform output -raw api_gateway_endpoint | sed -E 's#https://([^.]+)\..*#\1#')
REDIRECT_FN=$(terraform output -json function_names | sed -E 's/.*"redirect":"([^"]+)".*/\1/')
SERVICE=${REDIRECT_FN%-redirect}
START=$(date -u -d "-${MIN} minutes" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-"${MIN}"M +%Y-%m-%dT%H:%M:%SZ)
END=$(date -u +%Y-%m-%dT%H:%M:%SZ)

cat > /tmp/queries.json <<JSON
[
 {"Id":"requests","MetricStat":{"Metric":{"Namespace":"AWS/ApiGateway","MetricName":"Count","Dimensions":[{"Name":"ApiId","Value":"$API"}]},"Period":60,"Stat":"Sum"}},
 {"Id":"p95","MetricStat":{"Metric":{"Namespace":"AWS/ApiGateway","MetricName":"Latency","Dimensions":[{"Name":"ApiId","Value":"$API"}]},"Period":60,"Stat":"p95"}},
 {"Id":"errors5xx","MetricStat":{"Metric":{"Namespace":"AWS/ApiGateway","MetricName":"5xx","Dimensions":[{"Name":"ApiId","Value":"$API"}]},"Period":60,"Stat":"Sum"}},
 {"Id":"concurrency","MetricStat":{"Metric":{"Namespace":"AWS/Lambda","MetricName":"ConcurrentExecutions","Dimensions":[{"Name":"FunctionName","Value":"$REDIRECT_FN"}]},"Period":60,"Stat":"Maximum"}},
 {"Id":"ratelimited","MetricStat":{"Metric":{"Namespace":"UrlShortener","MetricName":"RateLimited","Dimensions":[{"Name":"Service","Value":"$SERVICE"}]},"Period":60,"Stat":"Sum"}}
]
JSON

aws cloudwatch get-metric-data --region "$REGION" --start-time "$START" --end-time "$END" \
  --metric-data-queries file:///tmp/queries.json --scan-by TimestampAscending --output json > /tmp/metrics.json

node -e '
const d = require("/tmp/metrics.json").MetricDataResults;
const ids = d.map(r => r.Id); const rows = {};
for (const r of d) r.Timestamps.forEach((t, i) => { (rows[t] ||= {})[r.Id] = r.Values[i]; });
console.log(["timestamp", ...ids].join(","));
for (const t of Object.keys(rows).sort()) console.log([t, ...ids.map(id => rows[t][id] ?? 0)].join(","));
' | tee ../loadtest/metrics.csv
echo "Saved loadtest/metrics.csv — open loadtest/chart.html to graph it." >&2
