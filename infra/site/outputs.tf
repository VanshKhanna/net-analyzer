output "website_url" {
  value = "https://${aws_cloudfront_distribution.site.domain_name}"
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
