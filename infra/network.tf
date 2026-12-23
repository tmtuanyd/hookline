data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name       = "hookline-${var.environment}"
  cidr       = "10.20.0.0/16"
  zones      = slice(data.aws_availability_zones.available.names, 0, 2)
  zone_index = { for index, zone in local.zones : zone => index }
  nat_zones  = var.highly_available ? local.zones : slice(local.zones, 0, 1)
}

resource "aws_vpc" "main" {
  cidr_block           = local.cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = local.name }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
}

# Public: only the load balancer and the NAT gateways.
resource "aws_subnet" "public" {
  for_each          = local.zone_index
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(local.cidr, 8, each.value)
  tags              = { Name = "${local.name}-public-${each.key}" }
}

# Private: the tasks. They reach receivers through NAT, so all webhooks leave from known addresses.
resource "aws_subnet" "private" {
  for_each          = local.zone_index
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(local.cidr, 8, each.value + 10)
  tags              = { Name = "${local.name}-private-${each.key}" }
}

# Data: no route to the internet at all.
resource "aws_subnet" "data" {
  for_each          = local.zone_index
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(local.cidr, 8, each.value + 20)
  tags              = { Name = "${local.name}-data-${each.key}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

resource "aws_eip" "nat" {
  for_each   = toset(local.nat_zones)
  domain     = "vpc"
  depends_on = [aws_internet_gateway.main]
}

resource "aws_nat_gateway" "main" {
  for_each      = toset(local.nat_zones)
  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = aws_subnet.public[each.key].id
}

resource "aws_route_table" "private" {
  for_each = aws_subnet.private
  vpc_id   = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main[contains(local.nat_zones, each.key) ? each.key : local.nat_zones[0]].id
  }
}

resource "aws_route_table_association" "private" {
  for_each       = aws_subnet.private
  subnet_id      = each.value.id
  route_table_id = aws_route_table.private[each.key].id
}

# Image layers come from S3. This endpoint is free and keeps them off the NAT bill.
resource "aws_vpc_endpoint" "s3" {
  vpc_id          = aws_vpc.main.id
  service_name    = "com.amazonaws.${var.region}.s3"
  route_table_ids = [for table in aws_route_table.private : table.id]
}

# Security groups: one per role, and rules that name the other role instead of an address range.
resource "aws_security_group" "load_balancer" {
  name        = "${local.name}-alb"
  description = "Public entry"
  vpc_id      = aws_vpc.main.id
}

resource "aws_security_group" "api" {
  name        = "${local.name}-api"
  description = "API tasks"
  vpc_id      = aws_vpc.main.id
}

resource "aws_security_group" "worker" {
  name        = "${local.name}-worker"
  description = "Worker and migration tasks"
  vpc_id      = aws_vpc.main.id
}

resource "aws_security_group" "data" {
  name        = "${local.name}-data"
  description = "Postgres and Redis"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "load_balancer" {
  for_each          = toset(["80", "443"])
  security_group_id = aws_security_group.load_balancer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "load_balancer_to_api" {
  security_group_id            = aws_security_group.load_balancer.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
}

# The load balancer brings visitors; the worker calls the built-in test receivers.
resource "aws_vpc_security_group_ingress_rule" "api" {
  for_each = {
    load_balancer = aws_security_group.load_balancer.id
    worker        = aws_security_group.worker.id
  }
  security_group_id            = aws_security_group.api.id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
}

resource "aws_vpc_security_group_egress_rule" "worker_to_api" {
  security_group_id            = aws_security_group.worker.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
}

# ECR, CloudWatch and Secrets Manager for all tasks, and customers' receivers for the worker.
resource "aws_vpc_security_group_egress_rule" "https" {
  for_each          = local.task_groups
  security_group_id = each.value
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "to_data" {
  for_each                     = local.task_to_data
  security_group_id            = each.value.group
  referenced_security_group_id = aws_security_group.data.id
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

resource "aws_vpc_security_group_ingress_rule" "data" {
  for_each                     = local.task_to_data
  security_group_id            = aws_security_group.data.id
  referenced_security_group_id = each.value.group
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

locals {
  api_port    = 4117
  task_groups = { api = aws_security_group.api.id, worker = aws_security_group.worker.id }
  task_to_data = {
    api_postgres    = { group = aws_security_group.api.id, port = 5432 }
    api_redis       = { group = aws_security_group.api.id, port = 6379 }
    worker_postgres = { group = aws_security_group.worker.id, port = 5432 }
    worker_redis    = { group = aws_security_group.worker.id, port = 6379 }
  }
}
