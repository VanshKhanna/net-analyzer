output "website_url" {
  value = "https://${aws_cloudfront_distribution.site.domain_name}"
}

output "demo_token_store_arn" {
  value = aws_cloudfront_key_value_store.demo_tokens.arn
}

output "application_repository" {
  value = aws_ecr_repository.application.repository_url
}

output "run_queue_url" {
  value = aws_sqs_queue.runs.url
}

output "logs" {
  value = { controller = aws_cloudwatch_log_group.controller.name, worker = module.worker.log_group }
}
