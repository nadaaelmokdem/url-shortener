# One role per function, each with only the actions and resources that function needs.

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "fn" {
  for_each           = local.functions
  name               = "${local.name}-${each.key}-role"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

locals {
  links_arn  = aws_dynamodb_table.links.arn
  clicks_arn = aws_dynamodb_table.clicks.arn
  rl_arn     = aws_dynamodb_table.ratelimit.arn
  conn_arn   = aws_dynamodb_table.connections.arn

  # Per-function data-plane permissions.
  fn_statements = {
    api = [
      { actions = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:DeleteItem"], resources = [local.links_arn] },
      { actions = ["dynamodb:Query"], resources = ["${local.links_arn}/index/owner-index", local.clicks_arn] },
      { actions = ["dynamodb:UpdateItem"], resources = [local.rl_arn] },
    ]
    redirect = [
      { actions = ["dynamodb:GetItem"], resources = [local.links_arn] },
      { actions = ["dynamodb:UpdateItem"], resources = [local.rl_arn] },
      { actions = ["sqs:SendMessage"], resources = [aws_sqs_queue.clicks.arn] },
    ]
    processor = [
      { actions = ["dynamodb:BatchWriteItem", "dynamodb:PutItem"], resources = [local.clicks_arn] },
      { actions = ["dynamodb:UpdateItem"], resources = [local.links_arn] },
      {
        actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        resources = [aws_sqs_queue.clicks.arn]
      },
      # live push: find the owner's open dashboards, send to them, forget closed ones
      { actions = ["dynamodb:Query"], resources = ["${local.conn_arn}/index/owner-index"] },
      { actions = ["dynamodb:DeleteItem"], resources = [local.conn_arn] },
      { actions = ["execute-api:ManageConnections"], resources = ["${aws_apigatewayv2_api.ws.execution_arn}/${local.ws_stage}/POST/@connections/*"] },
    ]
    ws = [
      { actions = ["dynamodb:PutItem", "dynamodb:DeleteItem"], resources = [local.conn_arn] },
    ]
  }
}

data "aws_iam_policy_document" "fn" {
  for_each = local.functions

  dynamic "statement" {
    for_each = local.fn_statements[each.key]
    content {
      actions   = statement.value.actions
      resources = statement.value.resources
    }
  }

  # Use of the KMS key only via DynamoDB / Lambda (not arbitrary decrypts).
  statement {
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
    resources = [aws_kms_key.main.arn]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["dynamodb.${var.region}.amazonaws.com", "lambda.${var.region}.amazonaws.com"]
    }
  }

  # Write logs only to this function's own log group.
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.fn[each.key].arn}:*"]
  }

  # X-Ray does not support resource-level permissions.
  statement {
    actions   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "fn" {
  for_each = local.functions
  name     = "least-privilege"
  role     = aws_iam_role.fn[each.key].id
  policy   = data.aws_iam_policy_document.fn[each.key].json
}
