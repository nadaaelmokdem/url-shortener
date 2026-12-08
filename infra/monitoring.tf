# ---------- Alert routing ----------
resource "aws_sns_topic" "alerts" {
  name              = "${local.name}-alerts"
  kms_master_key_id = aws_kms_key.main.id
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  api_dims      = { ApiId = aws_apigatewayv2_api.http.id }
  custom_dims   = { Service = local.name }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

# ---------- Alarms ----------
resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${local.name}-api-5xx"
  alarm_description   = "API returned server errors (5xx) — check Lambda logs"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = local.api_dims
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 2
  threshold           = 5
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "api_latency_p95" {
  alarm_name          = "${local.name}-api-latency-p95"
  alarm_description   = "p95 API latency above 1 s for 3 minutes"
  namespace           = "AWS/ApiGateway"
  metric_name         = "Latency"
  dimensions          = local.api_dims
  extended_statistic  = "p95"
  period              = 60
  evaluation_periods  = 3
  threshold           = 1000
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each            = local.functions
  alarm_name          = "${local.name}-${each.key}-errors"
  alarm_description   = "Lambda ${each.key} is throwing errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.fn[each.key].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

# Abuse signal: easy to trigger on purpose with the load test (demo alert).
resource "aws_cloudwatch_metric_alarm" "rate_limited" {
  alarm_name          = "${local.name}-rate-limited-spike"
  alarm_description   = "Many requests are being rate limited — possible abuse or a misbehaving client"
  namespace           = "UrlShortener"
  metric_name         = "RateLimited"
  dimensions          = local.custom_dims
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = var.rate_limited_alarm_threshold
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "dlq" {
  alarm_name          = "${local.name}-clicks-dlq"
  alarm_description   = "Click events failed processing 5 times and landed in the DLQ"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.clicks_dlq.name }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "queue_age" {
  alarm_name          = "${local.name}-clicks-backlog"
  alarm_description   = "Click processing is falling behind (oldest message > 5 min)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = aws_sqs_queue.clicks.name }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 5
  threshold           = 300
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}

# ---------- Dashboard ----------
locals {
  r  = var.region
  fn = { for k, f in aws_lambda_function.fn : k => f.function_name }

  dashboard_widgets = [
    {
      type       = "text", x = 0, y = 0, width = 24, height = 2,
      properties = { markdown = "## ${local.name} — URL shortener\nApp: ${local.public_url} · Alarms → SNS `${aws_sns_topic.alerts.name}`" }
    },
    {
      type = "metric", x = 0, y = 2, width = 8, height = 6,
      properties = {
        title = "Business: redirects / links created / rate limited", region = local.r, stat = "Sum", period = 60, view = "timeSeries",
        metrics = [
          ["UrlShortener", "RedirectServed", "Service", local.name, { label = "Redirects" }],
          [".", "LinkCreated", ".", ".", { label = "Links created" }],
          [".", "RateLimited", ".", ".", { label = "Rate limited (429)", color = "#d62728" }],
          [".", "RedirectNotFound", ".", ".", { label = "Not found" }],
        ]
      }
    },
    {
      type = "metric", x = 8, y = 2, width = 8, height = 6,
      properties = {
        title = "API Gateway requests and errors", region = local.r, stat = "Sum", period = 60, view = "timeSeries",
        metrics = [
          ["AWS/ApiGateway", "Count", "ApiId", aws_apigatewayv2_api.http.id, { label = "Requests" }],
          [".", "4xx", ".", ".", { label = "4xx" }],
          [".", "5xx", ".", ".", { label = "5xx", color = "#d62728" }],
        ]
      }
    },
    {
      type = "metric", x = 16, y = 2, width = 8, height = 6,
      properties = {
        title = "API latency (ms)", region = local.r, period = 60, view = "timeSeries",
        metrics = [
          ["AWS/ApiGateway", "Latency", "ApiId", aws_apigatewayv2_api.http.id, { stat = "p50", label = "p50" }],
          ["...", { stat = "p95", label = "p95" }],
          ["...", { stat = "p99", label = "p99" }],
        ]
        annotations = { horizontal = [{ value = 1000, label = "p95 alarm" }] }
      }
    },
    {
      type = "metric", x = 0, y = 8, width = 8, height = 6,
      properties = {
        title   = "Lambda concurrent executions (auto-scaling)", region = local.r, stat = "Maximum", period = 60, view = "timeSeries",
        metrics = [for k, n in local.fn : ["AWS/Lambda", "ConcurrentExecutions", "FunctionName", n, { label = k }]]
      }
    },
    {
      type = "metric", x = 8, y = 8, width = 8, height = 6,
      properties = {
        title = "Lambda invocations / errors / throttles", region = local.r, stat = "Sum", period = 60, view = "timeSeries",
        metrics = concat(
          [for k, n in local.fn : ["AWS/Lambda", "Invocations", "FunctionName", n, { label = "${k} invocations" }]],
          [for k, n in local.fn : ["AWS/Lambda", "Errors", "FunctionName", n, { label = "${k} errors" }]],
          [for k, n in local.fn : ["AWS/Lambda", "Throttles", "FunctionName", n, { label = "${k} throttles" }]],
        )
      }
    },
    {
      type = "metric", x = 16, y = 8, width = 8, height = 6,
      properties = {
        title   = "Lambda duration p95 (ms)", region = local.r, stat = "p95", period = 60, view = "timeSeries",
        metrics = [for k, n in local.fn : ["AWS/Lambda", "Duration", "FunctionName", n, { label = k }]]
      }
    },
    {
      type = "metric", x = 0, y = 14, width = 8, height = 6,
      properties = {
        title = "Click queue (SQS)", region = local.r, period = 60, view = "timeSeries",
        metrics = [
          ["AWS/SQS", "NumberOfMessagesSent", "QueueName", aws_sqs_queue.clicks.name, { stat = "Sum", label = "Enqueued" }],
          [".", "ApproximateNumberOfMessagesVisible", ".", ".", { stat = "Maximum", label = "Backlog" }],
          [".", "ApproximateAgeOfOldestMessage", ".", ".", { stat = "Maximum", label = "Oldest msg (s)", yAxis = "right" }],
          [".", "ApproximateNumberOfMessagesVisible", ".", aws_sqs_queue.clicks_dlq.name, { stat = "Maximum", label = "DLQ", color = "#d62728" }],
        ]
      }
    },
    {
      type = "metric", x = 8, y = 14, width = 8, height = 6,
      properties = {
        title = "DynamoDB consumed capacity", region = local.r, stat = "Sum", period = 60, view = "timeSeries",
        metrics = [
          ["AWS/DynamoDB", "ConsumedWriteCapacityUnits", "TableName", aws_dynamodb_table.clicks.name, { label = "clicks WCU" }],
          [".", ".", ".", aws_dynamodb_table.ratelimit.name, { label = "ratelimit WCU" }],
          [".", ".", ".", aws_dynamodb_table.links.name, { label = "links WCU" }],
          [".", "ConsumedReadCapacityUnits", ".", aws_dynamodb_table.links.name, { label = "links RCU" }],
        ]
      }
    },
    {
      type = "metric", x = 16, y = 14, width = 8, height = 6,
      properties = {
        # CloudFront metrics are always published in us-east-1 (read-only, works from any stack region)
        title = "CloudFront (global)", region = "us-east-1", period = 60, view = "timeSeries",
        metrics = [
          ["AWS/CloudFront", "Requests", "DistributionId", aws_cloudfront_distribution.cdn.id, "Region", "Global", { stat = "Sum", label = "Requests" }],
          [".", "5xxErrorRate", ".", ".", ".", ".", { stat = "Average", label = "5xx %", yAxis = "right" }],
          [".", "4xxErrorRate", ".", ".", ".", ".", { stat = "Average", label = "4xx %", yAxis = "right" }],
        ]
      }
    },
    {
      type = "alarm", x = 0, y = 20, width = 24, height = 3,
      properties = {
        title = "Alarm status",
        alarms = concat(
          [aws_cloudwatch_metric_alarm.api_5xx.arn, aws_cloudwatch_metric_alarm.api_latency_p95.arn,
            aws_cloudwatch_metric_alarm.rate_limited.arn, aws_cloudwatch_metric_alarm.dlq.arn,
          aws_cloudwatch_metric_alarm.queue_age.arn],
          [for a in aws_cloudwatch_metric_alarm.lambda_errors : a.arn],
        )
      }
    },
  ]
}

resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = local.name
  dashboard_body = jsonencode({ widgets = local.dashboard_widgets })
}
