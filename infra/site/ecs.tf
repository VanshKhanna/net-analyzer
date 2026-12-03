resource "aws_cloudwatch_log_group" "controller" {
  name              = "/ecs/${var.name}-controller"
  retention_in_days = 14
}

resource "aws_iam_role" "controller_execution" {
  name               = "${var.name}-controller-execution"
  assume_role_policy = local.task_trust
}

resource "aws_iam_role_policy" "controller_execution" {
  name = "pull-image-and-write-logs"
  role = aws_iam_role.controller_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "ecr:GetAuthorizationToken", Resource = "*" },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = aws_ecr_repository.application.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.controller.arn}:log-stream:ecs/controller/*"
      }
    ]
  })
}

resource "aws_iam_role" "controller" {
  name               = "${var.name}-controller-task"
  assume_role_policy = local.task_trust
}

resource "aws_iam_role_policy" "controller" {
  name = "admit-dispatch-and-read-runs"
  role = aws_iam_role.controller.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.runs.arn },
      { Effect = "Allow", Action = "s3:GetObject", Resource = "${aws_s3_bucket.artifacts.arn}/runs/*/result.json" },
      {
        Effect    = "Allow"
        Action    = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
        Resource  = aws_dynamodb_table.runs.arn
        Condition = local.source_keys
      }
    ]
  })
}

resource "aws_ecs_cluster" "controller" {
  name = "${var.name}-controller"
}

resource "aws_ecs_task_definition" "controller" {
  family                   = "${var.name}-controller"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.controller_execution.arn
  task_role_arn            = aws_iam_role.controller.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([{
    name         = "controller"
    image        = local.image
    essential    = true
    user         = "65534"
    entryPoint   = ["python", "-u", "-m", "controller"]
    command      = ["--host", "0.0.0.0", "--port", tostring(local.port), "--source", local.region, "--backend", "aws"]
    portMappings = [{ containerPort = local.port, protocol = "tcp" }]
    environment = [for name, value in merge(local.environment, { LIVE_RUNS_ENABLED = tostring(var.live_runs_enabled) }) : {
      name  = name
      value = value
    }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.controller.name
        awslogs-region        = local.region
        awslogs-stream-prefix = "ecs"
      }
    }
  }])

  depends_on = [aws_iam_role_policy.controller_execution, aws_iam_role_policy.controller]
}

resource "aws_lb" "controller" {
  name               = "${var.name}-api"
  internal           = true
  load_balancer_type = "application"
  subnets            = aws_subnet.controller[*].id
  security_groups    = [aws_security_group.alb.id]

  drop_invalid_header_fields = true
}

resource "aws_lb_target_group" "controller" {
  name        = "${var.name}-api"
  port        = local.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.controller.id

  health_check {
    path     = "/healthz"
    matcher  = "200"
    interval = 15
  }
}

resource "aws_lb_listener" "controller" {
  load_balancer_arn = aws_lb.controller.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.controller.arn
  }
}

resource "aws_ecs_service" "controller" {
  name                              = "${var.name}-controller"
  cluster                           = aws_ecs_cluster.controller.arn
  task_definition                   = aws_ecs_task_definition.controller.arn
  desired_count                     = 1
  launch_type                       = "FARGATE"
  platform_version                  = "1.4.0"
  wait_for_steady_state             = true
  health_check_grace_period_seconds = 30

  network_configuration {
    subnets          = aws_subnet.controller[*].id
    security_groups  = [aws_security_group.controller.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.controller.arn
    container_name   = "controller"
    container_port   = local.port
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  depends_on = [aws_lb_listener.controller, aws_vpc_endpoint.controller_interface,
    aws_vpc_endpoint.controller_gateway, aws_route_table_association.controller,
    aws_vpc_security_group_ingress_rule.controller_endpoints, aws_vpc_security_group_ingress_rule.controller_alb,
  aws_vpc_security_group_egress_rule.controller_https, aws_vpc_security_group_egress_rule.alb_controller]
}

module "worker" {
  source = "../modules/worker_region"

  name                 = "${var.name}-worker"
  image                = local.image
  image_repository_arn = aws_ecr_repository.application.arn
  entry_point          = ["python", "-u", "-m", "worker.cloud_worker"]
  stop_timeout         = 90
  environment          = local.environment

  task_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage"], Resource = aws_sqs_queue.runs.arn },
      { Effect = "Allow", Action = "s3:PutObject", Resource = "${aws_s3_bucket.artifacts.arn}/runs/*" },
      {
        Effect    = "Allow"
        Action    = ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
        Resource  = aws_dynamodb_table.runs.arn
        Condition = local.source_keys
      }
    ]
  })
}

resource "aws_ecs_service" "worker" {
  name                               = "${var.name}-worker"
  cluster                            = module.worker.cluster
  task_definition                    = module.worker.task_definition
  desired_count                      = 1
  launch_type                        = "FARGATE"
  platform_version                   = "1.4.0"
  wait_for_steady_state              = true
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = module.worker.network_configuration.awsvpcConfiguration.subnets
    security_groups  = module.worker.network_configuration.awsvpcConfiguration.securityGroups
    assign_public_ip = true
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  depends_on = [aws_vpc_endpoint.worker_sqs, aws_vpc_endpoint.worker_gateway, aws_s3_bucket_policy.artifacts]
}
