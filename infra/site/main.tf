terraform {
  required_version = ">= 1.7.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.20.0"
    }
  }
}

provider "aws" {
  region = local.region

  default_tags {
    tags = { Project = "net-analyzer", Environment = var.name }
  }
}

provider "aws" {
  alias  = "edge"
  region = "us-east-1"
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  region     = "us-west-2"
  port       = 8080
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition
  image      = "${aws_ecr_repository.application.repository_url}@${data.aws_ecr_image.application.image_digest}"
  environment = {
    AWS_DEFAULT_REGION  = local.region
    SOURCE_ID           = local.region
    RUNS_TABLE          = aws_dynamodb_table.runs.name
    RUN_QUEUE_URL       = aws_sqs_queue.runs.url
    RUN_ARTIFACT_BUCKET = aws_s3_bucket.artifacts.id
  }
  task_trust = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = local.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:ecs:${local.region}:${local.account_id}:*" }
      }
    }]
  })
  source_keys = {
    "ForAllValues:StringEquals" = { "dynamodb:LeadingKeys" = [local.region] }
    Null                        = { "dynamodb:LeadingKeys" = "false" }
  }
}

resource "aws_ecr_repository" "application" {
  name                 = "${var.name}-application"
  image_tag_mutability = "IMMUTABLE"
}

data "aws_ecr_image" "application" {
  repository_name = aws_ecr_repository.application.name
  image_tag       = var.image_tag
}
