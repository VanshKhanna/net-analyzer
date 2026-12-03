data "aws_availability_zones" "available" {
  state = "available"
}

data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_vpc" "controller" {
  cidr_block           = "10.77.0.0/24"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = "${var.name}-controller" }
}

resource "aws_internet_gateway" "controller" {
  # CloudFront VPC Origins requires an attached gateway. The private subnets have no route to it.
  vpc_id = aws_vpc.controller.id
}

resource "aws_subnet" "controller" {
  count = 2

  vpc_id            = aws_vpc.controller.id
  availability_zone = data.aws_availability_zones.available.names[count.index]
  cidr_block        = cidrsubnet(aws_vpc.controller.cidr_block, 2, count.index)
}

resource "aws_route_table" "controller" {
  vpc_id = aws_vpc.controller.id
}

resource "aws_route_table_association" "controller" {
  count = 2

  subnet_id      = aws_subnet.controller[count.index].id
  route_table_id = aws_route_table.controller.id
}

resource "aws_security_group" "alb" {
  name        = "${var.name}-alb"
  description = "CloudFront to the private API load balancer"
  vpc_id      = aws_vpc.controller.id
}

resource "aws_security_group" "controller" {
  name        = "${var.name}-controller"
  description = "Run API tasks"
  vpc_id      = aws_vpc.controller.id
}

resource "aws_security_group" "controller_endpoints" {
  name        = "${var.name}-controller-endpoints"
  description = "Private AWS endpoints for run API tasks"
  vpc_id      = aws_vpc.controller.id
}

resource "aws_vpc_security_group_ingress_rule" "alb_cloudfront" {
  security_group_id = aws_security_group.alb.id
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

resource "aws_vpc_security_group_egress_rule" "alb_controller" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.controller.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_vpc_security_group_ingress_rule" "controller_alb" {
  security_group_id            = aws_security_group.controller.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_vpc_security_group_egress_rule" "controller_https" {
  security_group_id = aws_security_group.controller.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_ingress_rule" "controller_endpoints" {
  security_group_id            = aws_security_group.controller_endpoints.id
  referenced_security_group_id = aws_security_group.controller.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

resource "aws_vpc_endpoint" "controller_interface" {
  for_each = toset(["ecr.api", "ecr.dkr", "logs", "sqs"])

  vpc_id              = aws_vpc.controller.id
  service_name        = "com.amazonaws.${local.region}.${each.value}"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = aws_subnet.controller[*].id
  security_group_ids  = [aws_security_group.controller_endpoints.id]
}

resource "aws_vpc_endpoint" "controller_gateway" {
  for_each = toset(["s3", "dynamodb"])

  vpc_id            = aws_vpc.controller.id
  service_name      = "com.amazonaws.${local.region}.${each.value}"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.controller.id]
}

resource "aws_security_group" "worker_sqs" {
  name        = "${var.name}-worker-sqs"
  description = "Private SQS connectivity for the measurement worker"
  vpc_id      = module.worker.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "worker_sqs" {
  security_group_id            = aws_security_group.worker_sqs.id
  referenced_security_group_id = module.worker.network_configuration.awsvpcConfiguration.securityGroups[0]
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

resource "aws_vpc_endpoint" "worker_sqs" {
  vpc_id              = module.worker.vpc_id
  service_name        = "com.amazonaws.${local.region}.sqs"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = module.worker.network_configuration.awsvpcConfiguration.subnets
  security_group_ids  = [aws_security_group.worker_sqs.id]

  depends_on = [aws_vpc_security_group_ingress_rule.worker_sqs]
}

resource "aws_vpc_endpoint" "worker_gateway" {
  for_each = toset(["s3", "dynamodb"])

  vpc_id            = module.worker.vpc_id
  service_name      = "com.amazonaws.${local.region}.${each.value}"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [module.worker.route_table_id]
}
