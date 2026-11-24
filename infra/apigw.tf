resource "aws_apigatewayv2_api" "http" {
  name          = "${local.name}-api"
  protocol_type = "HTTP"
  description   = "URL shortener API (fronted by CloudFront)"
}

resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.http.id
  name             = "cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.users.id}"
    audience = [aws_cognito_user_pool_client.web.id]
  }
}

resource "aws_apigatewayv2_integration" "fn" {
  for_each               = toset(["api", "redirect"])
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn[each.key].invoke_arn
  payload_format_version = "2.0"
}

locals {
  routes = {
    "GET /api/health"             = { fn = "api", auth = false }
    "POST /api/links"             = { fn = "api", auth = true }
    "GET /api/links"              = { fn = "api", auth = true }
    "GET /api/links/{code}"       = { fn = "api", auth = true }
    "GET /api/links/{code}/stats" = { fn = "api", auth = true }
    "DELETE /api/links/{code}"    = { fn = "api", auth = true }
    "GET /r/{code}"               = { fn = "redirect", auth = false }
    "HEAD /r/{code}"              = { fn = "redirect", auth = false }
  }
}

resource "aws_apigatewayv2_route" "r" {
  for_each           = local.routes
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.fn[each.value.fn].id}"
  authorization_type = each.value.auth ? "JWT" : "NONE"
  authorizer_id      = each.value.auth ? aws_apigatewayv2_authorizer.cognito.id : null
}

resource "aws_cloudwatch_log_group" "api_access" {
  name              = "/aws/apigateway/${local.name}"
  retention_in_days = var.log_retention_days
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  # Layer 1 of rate limiting: account-wide token bucket at the gateway.
  default_route_settings {
    throttling_rate_limit    = var.api_throttle_rate
    throttling_burst_limit   = var.api_throttle_burst
    detailed_metrics_enabled = true
  }

  # Creating links is the expensive/abusable operation: tighter gateway limit.
  route_settings {
    route_key                = "POST /api/links"
    throttling_rate_limit    = 20
    throttling_burst_limit   = 40
    detailed_metrics_enabled = true
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    format = jsonencode({
      requestId      = "$context.requestId"
      routeKey       = "$context.routeKey"
      status         = "$context.status"
      latencyMs      = "$context.responseLatency"
      integrationMs  = "$context.integrationLatency"
      ip             = "$context.identity.sourceIp"
      userAgent      = "$context.identity.userAgent"
      error          = "$context.error.message"
      authorizerErr  = "$context.authorizer.error"
      requestTimeUtc = "$context.requestTime"
    })
  }

  depends_on = [aws_apigatewayv2_route.r]
}

resource "aws_lambda_permission" "apigw" {
  for_each      = toset(["api", "redirect"])
  statement_id  = "AllowApiGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
