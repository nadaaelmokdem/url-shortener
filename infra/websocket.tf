# Live click counter: a WebSocket API the dashboard keeps open. The click processor pushes
# new totals to the link owner's connections through the API Gateway management API.

resource "aws_apigatewayv2_api" "ws" {
  name                       = "${local.name}-live"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
  description                = "Live click updates for the dashboard"
}

resource "aws_apigatewayv2_integration" "ws" {
  api_id           = aws_apigatewayv2_api.ws.id
  integration_type = "AWS_PROXY"
  integration_uri  = aws_lambda_function.fn["ws"].invoke_arn
}

# $connect verifies the Cognito access token and the Origin inside the Lambda
# (WebSocket APIs have no built-in JWT authorizer).
resource "aws_apigatewayv2_route" "ws" {
  for_each  = toset(["$connect", "$disconnect"])
  api_id    = aws_apigatewayv2_api.ws.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.ws.id}"
}

resource "aws_apigatewayv2_stage" "ws" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = local.ws_stage
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 40
  }

  depends_on = [aws_apigatewayv2_route.ws]
}

resource "aws_lambda_permission" "ws" {
  statement_id  = "AllowWebSocketInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["ws"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/*/*"
}
