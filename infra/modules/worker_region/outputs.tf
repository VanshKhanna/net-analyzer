output "cluster" {
  description = "ECS cluster ARN."
  value       = aws_ecs_cluster.worker.arn
}

output "task_definition" {
  description = "Registered Fargate task definition ARN, including the revision."
  value       = aws_ecs_task_definition.worker.arn
}

output "network_configuration" {
  description = "Network configuration for ECS RunTask."
  value = {
    awsvpcConfiguration = {
      subnets        = [aws_subnet.worker.id]
      securityGroups = [aws_security_group.worker.id]
      assignPublicIp = "ENABLED"
    }
  }

  depends_on = [aws_route_table_association.worker, aws_vpc_security_group_egress_rule.https]
}

output "log_group" {
  description = "CloudWatch Logs group name."
  value       = aws_cloudwatch_log_group.worker.name
}

output "vpc_id" {
  value = aws_vpc.worker.id
}

output "route_table_id" {
  value = aws_route_table.worker.id
}
