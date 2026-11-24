# Click events are buffered in SQS so redirects never wait on analytics writes.
resource "aws_sqs_queue" "clicks_dlq" {
  name                      = "${local.name}-clicks-dlq"
  message_retention_seconds = 1209600 # 14 days
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "clicks" {
  name                       = "${local.name}-clicks"
  visibility_timeout_seconds = 180 # 6x processor timeout
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.clicks_dlq.arn
    maxReceiveCount     = 5
  })
}
