variable "project" {
  description = "Name prefix for all resources"
  type        = string
  default     = "url-shortener"
}

variable "environment" {
  description = "Deployment environment (dev, prod, ...)"
  type        = string
  default     = "prod"
}

variable "region" {
  description = "AWS region for the stack"
  type        = string
  default     = "eu-north-1"
}

variable "alert_email" {
  description = "Email that receives CloudWatch alarm notifications (confirm the SNS subscription email!)"
  type        = string
}

variable "create_limit_per_minute" {
  description = "App-level rate limit: links a single user may create per minute"
  type        = number
  default     = 20
}

variable "redirect_limit_per_minute" {
  description = "App-level rate limit: redirects a single client IP may perform per minute"
  type        = number
  default     = 300
}

variable "api_throttle_rate" {
  description = "API Gateway steady-state requests/second across the whole API"
  type        = number
  default     = 1000
}

variable "api_throttle_burst" {
  description = "API Gateway burst capacity"
  type        = number
  default     = 2000
}

variable "click_retention_days" {
  description = "Raw click events are deleted by DynamoDB TTL after this many days"
  type        = number
  default     = 90
}

variable "rate_limited_alarm_threshold" {
  description = "Alarm when more than this many requests are rate limited in one minute (abuse signal)"
  type        = number
  default     = 50
}

variable "enable_waf" {
  description = "Attach AWS WAF (managed rules + IP rate rule) to CloudFront. Adds ~USD 6-8/month."
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention"
  type        = number
  default     = 14
}

variable "deletion_protection" {
  description = "Protect the links table from accidental deletion (turn off to allow terraform destroy)"
  type        = bool
  default     = false
}
