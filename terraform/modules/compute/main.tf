terraform {
  required_version = ">= 1.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

data "aws_caller_identity" "current" {}

# ==========================================
# IAM ROLE & POLICIES FOR LAMBDAS
# ==========================================
resource "aws_iam_role" "lambda_exec" {
  name = "jobnet-lambda-role-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Action = "sts:AssumeRole"
        Effect = "Allow"
        Principal = {
          Service = "lambda.amazonaws.com"
        }
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_policy" "lambda_custom" {
  name = "jobnet-lambda-policy-${var.environment}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:PutItem",
          "dynamodb:GetItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query",
          "dynamodb:Scan",
          "dynamodb:BatchGetItem",
          "dynamodb:BatchWriteItem"
        ]
        Resource = [
          var.dynamodb_table_arn,
          "${var.dynamodb_table_arn}/index/*"
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetRecords",
          "dynamodb:GetShardIterator",
          "dynamodb:DescribeStream",
          "dynamodb:ListStreams"
        ]
        Resource = [
          "${var.dynamodb_table_arn}/stream/*",
          var.dynamodb_table_stream_arn
        ]
      },
      {
        Effect = "Allow"
        Action = [
          "sqs:SendMessage"
        ]
        Resource = aws_sqs_queue.terms_broadcast_dlq.arn
      },
      {
        Effect = "Allow"
        Action = [
          "s3:PutObject",
          "s3:GetObject",
          "s3:PutObjectAcl",
          "s3:DeleteObject"
        ]
        Resource = "${var.s3_upload_bucket_arn}/*"
      },
      {
        Effect = "Allow"
        Action = [
          "s3:ListBucket"
        ]
        Resource = var.s3_upload_bucket_arn
      },
      {
        Effect = "Allow"
        Action = [
          "ses:SendEmail",
          "ses:SendRawEmail"
        ]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "execute-api:ManageConnections"
        ]
        Resource = "arn:aws:execute-api:${var.aws_region}:*:*/*"
      },
      {
        Effect = "Allow"
        Action = [
          "cognito-idp:AdminGetUser",
          "cognito-idp:AdminUpdateUserAttributes",
          "cognito-idp:AdminDeleteUser",
          "cognito-idp:ListUsers"
        ]
        Resource = var.cognito_user_pool_arn
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "lambda_custom" {
  role       = aws_iam_role.lambda_exec.name
  policy_arn = aws_iam_policy.lambda_custom.arn
}

# ==========================================
# 1. EXPRESS HTTP API LAMBDA
# ==========================================
resource "aws_lambda_function" "api" {
  function_name    = "jobnet-api-${var.environment}"
  filename         = "${var.dist_zips_path}/api.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/api.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 30
  memory_size      = 1024

  environment {
    variables = {
      NODE_ENV               = "production"
      STAGE                  = var.environment
      DYNAMODB_TABLE         = var.dynamodb_table_name
      S3_UPLOAD_BUCKET       = var.s3_upload_bucket_name
      APP_BASE_URL           = var.app_base_url
      SES_FROM_EMAIL         = var.ses_from_email
      CORS_ORIGINS           = join(",", var.cors_origins)
      COGNITO_USER_POOL_ID   = var.cognito_user_pool_id
      COGNITO_CLIENT_ID      = var.cognito_user_pool_client_id
      VAPID_PUBLIC_KEY       = var.vapid_public_key
      VAPID_PRIVATE_KEY      = var.vapid_private_key
      VAPID_SUBJECT          = var.vapid_subject
      GEMINI_API_KEY         = var.gemini_api_key
      GEMINI_API_URL         = var.gemini_api_url
      DEEPSEEK_API_KEY       = var.deepseek_api_key
      DEEPSEEK_API_URL       = var.deepseek_api_url
      AI_PROVIDER            = var.ai_provider
      AI_MODERATION_PROVIDER = var.ai_moderation_provider
      AI_MODERATION_MODEL    = var.ai_moderation_model
      AI_REASONING_PROVIDER  = var.ai_reasoning_provider
      AI_REASONING_MODEL     = var.ai_reasoning_model
      WS_API_ID              = aws_apigatewayv2_api.ws_api.id
    }
  }
}

# ==========================================
# 2. WEBSOCKET ROUTER LAMBDA
# ==========================================
resource "aws_lambda_function" "ws" {
  function_name    = "jobnet-ws-${var.environment}"
  filename         = "${var.dist_zips_path}/ws.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/ws.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 30
  memory_size      = 512

  environment {
    variables = {
      NODE_ENV             = "production"
      STAGE                = var.environment
      DYNAMODB_TABLE       = var.dynamodb_table_name
      S3_UPLOAD_BUCKET     = var.s3_upload_bucket_name
      APP_BASE_URL         = var.app_base_url
      SES_FROM_EMAIL       = var.ses_from_email
      CORS_ORIGINS         = join(",", var.cors_origins)
      COGNITO_USER_POOL_ID = var.cognito_user_pool_id
      COGNITO_CLIENT_ID    = var.cognito_user_pool_client_id
      VAPID_PUBLIC_KEY     = var.vapid_public_key
      VAPID_PRIVATE_KEY    = var.vapid_private_key
      VAPID_SUBJECT        = var.vapid_subject
      WS_API_ID            = aws_apigatewayv2_api.ws_api.id
    }
  }
}

# ==========================================
# 3. WEBSOCKET AUTHORIZER LAMBDA
# ==========================================
resource "aws_lambda_function" "ws_authorizer" {
  function_name    = "jobnet-ws-authorizer-${var.environment}"
  filename         = "${var.dist_zips_path}/wsAuthorizer.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/wsAuthorizer.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 10
  memory_size      = 256

  environment {
    variables = {
      NODE_ENV             = "production"
      STAGE                = var.environment
      DYNAMODB_TABLE       = var.dynamodb_table_name
      S3_UPLOAD_BUCKET     = var.s3_upload_bucket_name
      APP_BASE_URL         = var.app_base_url
      SES_FROM_EMAIL       = var.ses_from_email
      CORS_ORIGINS         = join(",", var.cors_origins)
      COGNITO_USER_POOL_ID = var.cognito_user_pool_id
      COGNITO_CLIENT_ID    = var.cognito_user_pool_client_id
    }
  }
}

# ==========================================
# 4. COGNITO POST CONFIRMATION LAMBDA
# ==========================================
resource "aws_lambda_function" "post_confirmation" {
  function_name    = "jobnet-post-confirmation-${var.environment}"
  filename         = "${var.dist_zips_path}/postConfirmation.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/postConfirmation.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 30
  memory_size      = 512

  environment {
    variables = {
      NODE_ENV             = "production"
      STAGE                = var.environment
      DYNAMODB_TABLE       = var.dynamodb_table_name
      S3_UPLOAD_BUCKET     = var.s3_upload_bucket_name
      APP_BASE_URL         = var.app_base_url
      SES_FROM_EMAIL       = var.ses_from_email
      CORS_ORIGINS         = join(",", var.cors_origins)
      COGNITO_USER_POOL_ID = var.cognito_user_pool_id
    }
  }
}

# ==========================================
# 4B. COGNITO CUSTOM MESSAGE LAMBDA (HTML EMAILS)
# ==========================================
resource "aws_lambda_function" "custom_message" {
  function_name    = "jobnet-custom-message-${var.environment}"
  filename         = "${var.dist_zips_path}/customMessage.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/customMessage.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 15
  memory_size      = 256

  environment {
    variables = {
      NODE_ENV         = "production"
      STAGE            = var.environment
      DYNAMODB_TABLE   = var.dynamodb_table_name
      S3_UPLOAD_BUCKET = var.s3_upload_bucket_name
      APP_BASE_URL     = var.app_base_url
      SES_FROM_EMAIL   = var.ses_from_email
      CORS_ORIGINS     = join(",", var.cors_origins)
    }
  }
}

# ==========================================
# 5. DYNAMODB STREAM SUSPENSION EXPIRY LAMBDA
# ==========================================
resource "aws_lambda_function" "suspension_expiry" {
  function_name    = "jobnet-suspension-expiry-${var.environment}"
  filename         = "${var.dist_zips_path}/suspensionExpiry.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/suspensionExpiry.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 30
  memory_size      = 512

  environment {
    variables = {
      NODE_ENV         = "production"
      STAGE            = var.environment
      DYNAMODB_TABLE   = var.dynamodb_table_name
      S3_UPLOAD_BUCKET = var.s3_upload_bucket_name
      APP_BASE_URL     = var.app_base_url
      SES_FROM_EMAIL   = var.ses_from_email
      CORS_ORIGINS     = join(",", var.cors_origins)
    }
  }
}

# ==========================================
# 6. DEDICATED TERMS SYNC JOB LAMBDA
# ==========================================
resource "aws_lambda_function" "terms_sync" {
  function_name    = "jobnet-terms-sync-${var.environment}"
  filename         = "${var.dist_zips_path}/termsSync.zip"
  source_code_hash = filebase64sha256("${var.dist_zips_path}/termsSync.zip")
  role             = aws_iam_role.lambda_exec.arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  timeout          = 60
  memory_size      = 512

  environment {
    variables = {
      NODE_ENV         = "production"
      STAGE            = var.environment
      DYNAMODB_TABLE   = var.dynamodb_table_name
      S3_UPLOAD_BUCKET = var.s3_upload_bucket_name
      APP_BASE_URL     = var.app_base_url
      SES_FROM_EMAIL   = var.ses_from_email
      CORS_ORIGINS     = join(",", var.cors_origins)
    }
  }
}

# DynamoDB Stream Event Source Mapping for Suspension Expiry
resource "aws_lambda_event_source_mapping" "suspension_stream" {
  event_source_arn  = var.dynamodb_table_stream_arn
  function_name     = aws_lambda_function.suspension_expiry.arn
  starting_position = "LATEST"
  batch_size        = 100

  filter_criteria {
    filter {
      pattern = jsonencode({
        eventName    = ["REMOVE"]
        userIdentity = { principalId = ["dynamodb.amazonaws.com"] }
      })
    }
  }
}

# DynamoDB Stream trigger for new terms broadcast jobs (INSERT of TERMS_BROADCAST#*)
resource "aws_lambda_event_source_mapping" "terms_broadcast_stream" {
  event_source_arn       = var.dynamodb_table_stream_arn
  function_name          = aws_lambda_function.terms_sync.arn
  starting_position      = "LATEST"
  batch_size             = 10
  maximum_retry_attempts = 3

  destination_config {
    on_failure {
      destination_arn = aws_sqs_queue.terms_broadcast_dlq.arn
    }
  }

  filter_criteria {
    filter {
      pattern = jsonencode({
        eventName = ["INSERT"]
        dynamodb = {
          NewImage = {
            PK = { S = [{ prefix = "TERMS_BROADCAST#" }] }
          }
        }
      })
    }
  }
}

resource "aws_sqs_queue" "terms_broadcast_dlq" {
  name                      = "jobnet-terms-broadcast-dlq-${var.environment}"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}

# Scheduled retry to resume terms broadcast jobs left in PROCESSING
resource "aws_cloudwatch_event_rule" "terms_broadcast_retry" {
  name                = "jobnet-terms-broadcast-retry-${var.environment}"
  description         = "Resumes pending JobNet terms broadcast notifications"
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_target" "terms_broadcast_retry" {
  rule      = aws_cloudwatch_event_rule.terms_broadcast_retry.name
  target_id = "terms-sync"
  arn       = aws_lambda_function.terms_sync.arn
}

resource "aws_lambda_permission" "eventbridge_terms_sync" {
  statement_id  = "AllowExecutionFromEventBridgeTermsRetry"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.terms_sync.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.terms_broadcast_retry.arn
}

# ==========================================
# OBSERVABILITY: ALERTS, ALARMS & DLQ
# ==========================================
resource "aws_sns_topic" "alerts" {
  name = "jobnet-alerts-${var.environment}"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.ses_from_email
}

resource "aws_sns_topic_policy" "alerts" {
  arn = aws_sns_topic.alerts.arn

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "AllowAccountOwnerManagement"
        Effect = "Allow"
        Principal = {
          AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"
        }
        Action = [
          "sns:GetTopicAttributes",
          "sns:SetTopicAttributes",
          "sns:AddPermission",
          "sns:RemovePermission",
          "sns:DeleteTopic",
          "sns:Subscribe",
          "sns:ListSubscriptionsByTopic",
          "sns:Publish",
          "sns:Receive",
          "sns:Unsubscribe",
          "sns:GetSubscriptionAttributes",
          "sns:SetSubscriptionAttributes"
        ]
        Resource = aws_sns_topic.alerts.arn
      },
      {
        Sid    = "AllowCloudWatchAlarmsPublish"
        Effect = "Allow"
        Principal = {
          Service = "cloudwatch.amazonaws.com"
        }
        Action   = "sns:Publish"
        Resource = aws_sns_topic.alerts.arn
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
        }
      }
    ]
  })
}

resource "aws_cloudwatch_metric_alarm" "http_api_5xx" {
  alarm_name          = "jobnet-http-api-5xx-${var.environment}"
  alarm_description   = "HTTP API Gateway is returning 5xx responses"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xxError"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    ApiId = aws_apigatewayv2_api.http_api.id
    Stage = aws_apigatewayv2_stage.http_stage.name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "ws_api_5xx" {
  alarm_name          = "jobnet-ws-api-5xx-${var.environment}"
  alarm_description   = "WebSocket API Gateway is returning 5xx responses"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xxError"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    ApiId = aws_apigatewayv2_api.ws_api.id
    Stage = aws_apigatewayv2_stage.ws_stage.name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "api_lambda_errors" {
  alarm_name          = "jobnet-api-errors-${var.environment}"
  alarm_description   = "HTTP API Lambda is reporting errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    FunctionName = aws_lambda_function.api.function_name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "ws_lambda_errors" {
  alarm_name          = "jobnet-ws-errors-${var.environment}"
  alarm_description   = "WebSocket router Lambda is reporting errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    FunctionName = aws_lambda_function.ws.function_name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "terms_sync_lambda_errors" {
  alarm_name          = "jobnet-terms-sync-errors-${var.environment}"
  alarm_description   = "Terms sync/broadcast Lambda is reporting errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    FunctionName = aws_lambda_function.terms_sync.function_name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "terms_sync_lambda_throttles" {
  alarm_name          = "jobnet-terms-sync-throttles-${var.environment}"
  alarm_description   = "Terms sync/broadcast Lambda is being throttled"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    FunctionName = aws_lambda_function.terms_sync.function_name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "terms_broadcast_rule_failures" {
  alarm_name          = "jobnet-terms-broadcast-rule-failures-${var.environment}"
  alarm_description   = "EventBridge failed to invoke the terms broadcast retry Lambda"
  namespace           = "AWS/Events"
  metric_name         = "FailedInvocations"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    RuleName = aws_cloudwatch_event_rule.terms_broadcast_retry.name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "terms_broadcast_dlq_messages" {
  alarm_name          = "jobnet-terms-broadcast-dlq-${var.environment}"
  alarm_description   = "Terms broadcast stream has messages in its dead-letter queue"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  dimensions = {
    QueueName = aws_sqs_queue.terms_broadcast_dlq.name
  }
  alarm_actions = [aws_sns_topic.alerts.arn]
}

# Permission for Cognito to invoke post_confirmation Lambda
resource "aws_lambda_permission" "cognito_post_confirmation" {
  statement_id  = "AllowExecutionFromCognitoUserPool"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.post_confirmation.function_name
  principal     = "cognito-idp.amazonaws.com"
  source_arn    = var.cognito_user_pool_arn
}

# Permission for Cognito to invoke custom_message Lambda
resource "aws_lambda_permission" "cognito_custom_message" {
  statement_id  = "AllowCustomMessageFromCognitoUserPool"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.custom_message.function_name
  principal     = "cognito-idp.amazonaws.com"
  source_arn    = var.cognito_user_pool_arn
}

# ==========================================
# HTTP API GATEWAY V2
# ==========================================
resource "aws_apigatewayv2_api" "http_api" {
  name          = "jobnet-http-api-${var.environment}"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = concat(var.cors_origins, [
      "http://localhost:3000",
      "http://127.0.0.1:3000"
    ])
    allow_methods = ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]
    allow_headers = [
      "Content-Type",
      "content-type",
      "Authorization",
      "authorization",
      "X-Amz-Date",
      "x-amz-date",
      "X-Api-Key",
      "x-api-key",
      "X-Amz-Security-Token",
      "x-amz-security-token",
      "X-Amz-User-Agent",
      "x-amz-user-agent",
      "x-user-id",
      "x-user-role",
      "x-user-email",
      "x-user-type"
    ]
    allow_credentials = true
    max_age           = 3600
  }
}

resource "aws_apigatewayv2_integration" "http_api" {
  api_id                 = aws_apigatewayv2_api.http_api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "default" {
  api_id    = aws_apigatewayv2_api.http_api.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.http_api.id}"
}

resource "aws_apigatewayv2_route" "proxy" {
  api_id    = aws_apigatewayv2_api.http_api.id
  route_key = "ANY /{proxy+}"
  target    = "integrations/${aws_apigatewayv2_integration.http_api.id}"
}

resource "aws_apigatewayv2_stage" "http_stage" {
  api_id      = aws_apigatewayv2_api.http_api.id
  name        = "$default"
  auto_deploy = true
}

resource "aws_lambda_permission" "http_api" {
  statement_id  = "AllowExecutionFromAPIGatewayHTTP"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http_api.execution_arn}/*/*"
}

# ==========================================
# WEBSOCKET API GATEWAY V2
# ==========================================
resource "aws_apigatewayv2_api" "ws_api" {
  name                       = "jobnet-ws-api-${var.environment}"
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"
}

resource "aws_apigatewayv2_authorizer" "ws_auth" {
  api_id           = aws_apigatewayv2_api.ws_api.id
  authorizer_type  = "REQUEST"
  authorizer_uri   = "arn:aws:apigateway:${var.aws_region}:lambda:path/2015-03-31/functions/${aws_lambda_function.ws_authorizer.arn}/invocations"
  name             = "ws-lambda-authorizer"
  identity_sources = ["route.request.querystring.token"]
}

resource "aws_apigatewayv2_integration" "ws_integration" {
  api_id           = aws_apigatewayv2_api.ws_api.id
  integration_type = "AWS_PROXY"
  integration_uri  = "arn:aws:apigateway:${var.aws_region}:lambda:path/2015-03-31/functions/${aws_lambda_function.ws.arn}/invocations"
}

resource "aws_apigatewayv2_route" "ws_connect" {
  api_id             = aws_apigatewayv2_api.ws_api.id
  route_key          = "$connect"
  target             = "integrations/${aws_apigatewayv2_integration.ws_integration.id}"
  authorization_type = "CUSTOM"
  authorizer_id      = aws_apigatewayv2_authorizer.ws_auth.id
}

resource "aws_apigatewayv2_route" "ws_disconnect" {
  api_id    = aws_apigatewayv2_api.ws_api.id
  route_key = "$disconnect"
  target    = "integrations/${aws_apigatewayv2_integration.ws_integration.id}"
}

resource "aws_apigatewayv2_route" "ws_default" {
  api_id    = aws_apigatewayv2_api.ws_api.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.ws_integration.id}"
}

resource "aws_apigatewayv2_route" "ws_send_message" {
  api_id    = aws_apigatewayv2_api.ws_api.id
  route_key = "sendMessage"
  target    = "integrations/${aws_apigatewayv2_integration.ws_integration.id}"
}

resource "aws_apigatewayv2_stage" "ws_stage" {
  api_id      = aws_apigatewayv2_api.ws_api.id
  name        = var.environment
  auto_deploy = true
}

resource "aws_lambda_permission" "ws_authorizer" {
  statement_id  = "AllowExecutionFromAPIGatewayAuthorizer"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ws_authorizer.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws_api.execution_arn}/authorizers/${aws_apigatewayv2_authorizer.ws_auth.id}"
}

resource "aws_lambda_permission" "ws_invoke" {
  statement_id  = "AllowExecutionFromAPIGatewayWS"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.ws.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws_api.execution_arn}/*/*"
}
