mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-west-2a", "us-west-2b"] }
  }
}

mock_provider "aws" {
  alias = "edge"
}

run "website_routes_to_one_queued_worker" {
  command = plan

  providers = {
    aws      = aws
    aws.edge = aws.edge
  }

  variables {
    image_tag = "site-test"
  }

  assert {
    condition = (
      aws_cloudfront_distribution.site.default_cache_behavior[0].target_origin_id == "web" &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[0].path_pattern == "/api/*" &&
      aws_cloudfront_distribution.site.ordered_cache_behavior[0].target_origin_id == "api" &&
      contains(aws_cloudfront_distribution.site.ordered_cache_behavior[0].allowed_methods, "POST")
    )
    error_message = "The site and the API should share a CloudFront distribution. The API must accept POST."
  }

  assert {
    condition     = aws_lb.controller.internal && !aws_ecs_service.controller.network_configuration[0].assign_public_ip
    error_message = "The API load balancer and tasks should stay private."
  }

  assert {
    condition = alltrue([
      for behavior in concat(aws_cloudfront_distribution.site.default_cache_behavior, aws_cloudfront_distribution.site.ordered_cache_behavior) :
      behavior.viewer_protocol_policy == "https-only" &&
      length(behavior.function_association) == 1 &&
      alltrue([for association in behavior.function_association : association.event_type == "viewer-request"])
    ])
    error_message = "Each cache behavior should require HTTPS and run the gate on viewer requests."
  }

  assert {
    condition = (
      aws_sqs_queue.runs.fifo_queue && aws_sqs_queue.dead_letter.fifo_queue &&
      aws_ecs_service.worker.desired_count == 1 && aws_ecs_service.worker.deployment_maximum_percent == 100
    )
    error_message = "The FIFO queue and service deployment settings should preserve serial measurement."
  }

  assert {
    condition     = alltrue([for bucket in aws_s3_bucket_public_access_block.private : bucket.block_public_policy && bucket.restrict_public_buckets])
    error_message = "Frontend files and capture artifacts should stay in private buckets."
  }
}
