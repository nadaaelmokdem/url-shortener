# One deployment package (the AWS SDK v3 is provided by the Node.js runtime, so no node_modules).
data "archive_file" "src" {
  type        = "zip"
  source_dir  = "${path.module}/../src"
  output_path = "${path.module}/.build/src.zip"
}

locals {
  functions = {
    api = {
      handler = "handlers/api.handler"
      timeout = 10
      memory  = 256
    }
    redirect = {
      handler = "handlers/redirect.handler"
      timeout = 5
      memory  = 256
    }
    processor = {
      handler = "handlers/processor.handler"
      timeout = 30
      memory  = 256
    }
    ws = {
      handler = "handlers/ws.handler"
      timeout = 5
      memory  = 128
    }
  }

  ws_stage = "live"

  common_env = {
    LINKS_TABLE               = aws_dynamodb_table.links.name
    CLICKS_TABLE              = aws_dynamodb_table.clicks.name
    RATELIMIT_TABLE           = aws_dynamodb_table.ratelimit.name
    CONNECTIONS_TABLE         = aws_dynamodb_table.connections.name
    WS_ENDPOINT               = "https://${aws_apigatewayv2_api.ws.id}.execute-api.${var.region}.amazonaws.com/${local.ws_stage}"
    USER_POOL_ID              = aws_cognito_user_pool.users.id
    USER_POOL_CLIENT_ID       = aws_cognito_user_pool_client.web.id
    CLICK_QUEUE_URL           = aws_sqs_queue.clicks.url
    PUBLIC_BASE_URL           = local.public_url
    ORIGIN_SECRET             = random_password.origin_secret.result
    IP_SALT                   = random_password.ip_salt.result
    CREATE_LIMIT_PER_MINUTE   = tostring(var.create_limit_per_minute)
    REDIRECT_LIMIT_PER_MINUTE = tostring(var.redirect_limit_per_minute)
    CLICK_RETENTION_DAYS      = tostring(var.click_retention_days)
    SERVICE_NAME              = local.name
    METRICS_NAMESPACE         = "UrlShortener"
    NODE_OPTIONS              = "--enable-source-maps"
  }
}

resource "aws_cloudwatch_log_group" "fn" {
  for_each          = local.functions
  name              = "/aws/lambda/${local.name}-${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_lambda_function" "fn" {
  for_each = local.functions

  function_name    = "${local.name}-${each.key}"
  role             = aws_iam_role.fn[each.key].arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"] # Graviton: ~20% cheaper per GB-second
  handler          = each.value.handler
  timeout          = each.value.timeout
  memory_size      = each.value.memory
  filename         = data.archive_file.src.output_path
  source_code_hash = data.archive_file.src.output_base64sha256
  kms_key_arn      = aws_kms_key.main.arn # env vars (incl. secrets) encrypted at rest with our key

  environment {
    variables = local.common_env
  }

  tracing_config {
    mode = "Active" # X-Ray
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy.fn]
}

resource "aws_lambda_event_source_mapping" "clicks" {
  event_source_arn                   = aws_sqs_queue.clicks.arn
  function_name                      = aws_lambda_function.fn["processor"].arn
  batch_size                         = 100
  maximum_batching_window_in_seconds = 5
  function_response_types            = ["ReportBatchItemFailures"]
  scaling_config {
    maximum_concurrency = 10 # caps write pressure on DynamoDB during spikes
  }
}
