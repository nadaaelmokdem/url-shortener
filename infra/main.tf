data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  name       = "${var.project}-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  public_url = "https://${aws_cloudfront_distribution.cdn.domain_name}"
}

resource "random_id" "suffix" {
  byte_length = 3
}

# Shared secret CloudFront adds to every API request; Lambdas reject requests without it,
# so nobody can bypass CloudFront/WAF by calling the execute-api URL directly.
resource "random_password" "origin_secret" {
  length  = 40
  special = false
}

# Salt for hashing visitor IPs (we store a hash for unique-visitor counts, never the raw IP).
resource "random_password" "ip_salt" {
  length  = 32
  special = false
}
