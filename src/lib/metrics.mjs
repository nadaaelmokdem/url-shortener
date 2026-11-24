// CloudWatch Embedded Metric Format: a structured log line becomes a custom metric,
// with no extra API calls (and no PutMetricData permission needed).
const NAMESPACE = process.env.METRICS_NAMESPACE || 'UrlShortener';

export function emitMetric(name, value = 1, unit = 'Count', dims = {}) {
  const dimensions = { Service: process.env.SERVICE_NAME || 'url-shortener', ...dims };
  // Always publish a Service-only series (for alarms) plus a finer one when extra dims are given.
  const sets = Object.keys(dims).length ? [['Service'], Object.keys(dimensions)] : [['Service']];
  console.log(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: NAMESPACE,
        Dimensions: sets,
        Metrics: [{ Name: name, Unit: unit }],
      }],
    },
    ...dimensions,
    [name]: value,
  }));
}

export function log(level, msg, extra = {}) {
  console.log(JSON.stringify({ level, msg, ...extra }));
}
