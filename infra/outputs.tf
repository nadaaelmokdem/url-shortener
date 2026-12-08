output "app_url" {
  description = "Public URL of the app (CloudFront)"
  value       = local.public_url
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.cdn.id
}

output "site_bucket" {
  value = aws_s3_bucket.site.id
}

output "api_gateway_endpoint" {
  description = "Direct API endpoint — requests here are rejected (403) unless they come through CloudFront"
  value       = aws_apigatewayv2_api.http.api_endpoint
}

output "cognito_user_pool_id" {
  value = aws_cognito_user_pool.users.id
}

output "cognito_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "cognito_hosted_ui" {
  value = "https://${aws_cognito_user_pool_domain.hosted_ui.domain}.auth.${var.region}.amazoncognito.com"
}

output "dashboard_url" {
  value = "https://${var.region}.console.aws.amazon.com/cloudwatch/home?region=${var.region}#dashboards/dashboard/${aws_cloudwatch_dashboard.main.dashboard_name}"
}

output "function_names" {
  value = { for k, f in aws_lambda_function.fn : k => f.function_name }
}

output "websocket_url" {
  description = "Live click updates (WebSocket); the dashboard connects with its Cognito access token"
  value       = "${aws_apigatewayv2_api.ws.api_endpoint}/${local.ws_stage}"
}
