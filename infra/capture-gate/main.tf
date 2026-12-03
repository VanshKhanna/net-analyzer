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
  region = local.source_region

  default_tags {
    tags = {
      Project = "net-analyzer"
      Purpose = "capture-gate"
    }
  }
}

locals {
  source_region = "us-west-2"
  target_regions = {
    us-east-1      = "va"
    ap-northeast-1 = "jp"
  }
  sizes = {
    "small.bin" = 4000
    "large.bin" = 25000000
  }
}

resource "aws_s3_bucket" "presets" {
  for_each = local.target_regions

  region        = each.key
  bucket_prefix = "${var.name}-${each.value}-"
  # The task uploads synthetic data to these gate-owned buckets.
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "presets" {
  for_each = aws_s3_bucket.presets

  region                  = each.key
  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "presets" {
  for_each = aws_s3_bucket.presets

  region = each.key
  bucket = each.value.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "presets" {
  for_each = aws_s3_bucket.presets

  region = each.key
  bucket = each.value.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_policy" "presets" {
  for_each = aws_s3_bucket.presets

  region = each.key
  bucket = each.value.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [each.value.arn, "${each.value.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.presets]
}

resource "aws_ecr_repository" "worker" {
  name                 = "${var.name}-worker"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true
}

module "worker" {
  source = "../modules/worker_region"

  name                 = var.name
  image                = "${aws_ecr_repository.worker.repository_url}:${var.image_tag}"
  image_repository_arn = aws_ecr_repository.worker.arn
  environment = {
    CAPTURE_GATE_SOURCE  = local.source_region
    CAPTURE_GATE_BUCKETS = jsonencode({ for region, bucket in aws_s3_bucket.presets : region => bucket.id })
    CAPTURE_GATE_SIZES   = jsonencode(local.sizes)
  }
  task_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["s3:GetObject", "s3:PutObject"]
      Resource = flatten([
        for bucket in aws_s3_bucket.presets : [for key in keys(local.sizes) : "${bucket.arn}/${key}"]
      ])
    }]
  })

  depends_on = [aws_s3_bucket_policy.presets, aws_s3_bucket_ownership_controls.presets, aws_s3_bucket_server_side_encryption_configuration.presets]
}
