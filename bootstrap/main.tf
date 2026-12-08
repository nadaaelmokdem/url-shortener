# One-time setup (run locally with admin credentials):
#   * S3 bucket for Terraform remote state (versioned, encrypted, TLS-only)
#   * GitHub Actions OIDC identity provider + deploy role (no long-lived AWS keys in GitHub)
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.70" }
  }
}

variable "region" {
  type    = string
  default = "eu-north-1"
}

variable "project" {
  type    = string
  default = "url-shortener"
}

variable "github_repo" {
  description = "owner/repo allowed to deploy, e.g. my-team/url-shortener"
  type        = string
}

variable "create_oidc_provider" {
  description = "Set false if the account already has the GitHub OIDC provider"
  type        = bool
  default     = true
}

provider "aws" {
  region = var.region
}

data "aws_caller_identity" "me" {}

locals {
  account = data.aws_caller_identity.me.account_id
}

resource "aws_s3_bucket" "state" {
  bucket = "${var.project}-tfstate-${local.account}"
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "aws:kms"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

resource "aws_iam_openid_connect_provider" "github" {
  count           = var.create_oidc_provider ? 1 : 0
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"] # not used for validation by AWS anymore, but required
}

locals {
  oidc_arn = var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : "arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"
}

# Only workflows from the main branch (and the "production" environment) of this repo may assume the role.
resource "aws_iam_role" "deploy" {
  name = "${var.project}-github-deploy"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = local.oidc_arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com" }
        StringLike = {
          "token.actions.githubusercontent.com:sub" = [
            "repo:${var.github_repo}:ref:refs/heads/main",
            "repo:${var.github_repo}:environment:production",
            "repo:${var.github_repo}:pull_request",
          ]
        }
      }
    }]
  })
}

# Deploy permissions scoped to this project's resources by name prefix wherever the service allows it.
resource "aws_iam_role_policy" "deploy" {
  name = "deploy-${var.project}"
  role = aws_iam_role.deploy.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "State"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
        Resource = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
      },
      {
        Sid    = "ProjectScoped"
        Effect = "Allow"
        Action = ["dynamodb:*", "sqs:*", "lambda:*", "logs:*", "sns:*", "s3:*", "cloudwatch:*"]
        Resource = [
          "arn:aws:dynamodb:${var.region}:${local.account}:table/${var.project}-*",
          "arn:aws:sqs:${var.region}:${local.account}:${var.project}-*",
          "arn:aws:lambda:${var.region}:${local.account}:function:${var.project}-*",
          "arn:aws:lambda:${var.region}:${local.account}:event-source-mapping:*",
          "arn:aws:logs:${var.region}:${local.account}:log-group:*${var.project}-*",
          "arn:aws:sns:${var.region}:${local.account}:${var.project}-*",
          "arn:aws:s3:::${var.project}-*",
          "arn:aws:cloudwatch::${local.account}:dashboard/${var.project}-*",
          "arn:aws:cloudwatch:${var.region}:${local.account}:alarm:${var.project}-*",
        ]
      },
      {
        Sid    = "IamForProjectRolesOnly"
        Effect = "Allow"
        Action = ["iam:GetRole", "iam:CreateRole", "iam:DeleteRole", "iam:TagRole", "iam:UntagRole", "iam:UpdateAssumeRolePolicy",
          "iam:PutRolePolicy", "iam:GetRolePolicy", "iam:DeleteRolePolicy", "iam:ListRolePolicies",
        "iam:ListAttachedRolePolicies", "iam:ListInstanceProfilesForRole", "iam:PassRole"]
        Resource = "arn:aws:iam::${local.account}:role/${var.project}-*"
      },
      {
        # These services don't support resource-level scoping for create/list/describe calls.
        Sid    = "ServicesWithoutResourceScoping"
        Effect = "Allow"
        Action = ["apigateway:*", "cloudfront:*", "cognito-idp:*", "kms:*", "wafv2:*", "xray:*",
          "lambda:CreateEventSourceMapping", "lambda:GetEventSourceMapping", "lambda:ListEventSourceMappings",
          "logs:DescribeLogGroups", "logs:CreateLogDelivery", "logs:PutResourcePolicy", "logs:DescribeResourcePolicies",
        "cloudwatch:DescribeAlarms", "sns:ListTopics", "sts:GetCallerIdentity"]
        Resource = "*"
      },
    ]
  })
}

output "state_bucket" {
  value = aws_s3_bucket.state.id
}

output "deploy_role_arn" {
  description = "Put this in the GitHub repo variable AWS_DEPLOY_ROLE_ARN"
  value       = aws_iam_role.deploy.arn
}
