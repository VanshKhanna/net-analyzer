output "region" {
  value = local.source_region
}

output "worker_repository" {
  value = aws_ecr_repository.worker.repository_url
}

output "worker_image" {
  value = "${aws_ecr_repository.worker.repository_url}:${var.image_tag}"
}

output "cluster" {
  value = module.worker.cluster
}

output "task_definition" {
  value = module.worker.task_definition
}

output "network_configuration" {
  value = module.worker.network_configuration
}

output "log_group" {
  value = module.worker.log_group
}
