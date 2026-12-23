resource "aws_ecr_repository" "main" {
  for_each             = toset(["api", "worker"])
  name                 = "${local.name}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_cloudwatch_log_group" "main" {
  for_each          = toset(["api", "worker", "migrate"])
  name              = "/${local.name}/${each.key}"
  retention_in_days = 14
}

resource "aws_ecs_cluster" "main" {
  name = local.name
}

# Lets the worker reach the built-in receivers without leaving the network.
resource "aws_service_discovery_private_dns_namespace" "main" {
  name = "${local.name}.internal"
  vpc  = aws_vpc.main.id
}

resource "aws_service_discovery_service" "api" {
  name = "api"
  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.main.id
    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

locals {
  environment = {
    LOG_LEVEL                = "info"
    REDIS_URL                = "rediss://${aws_elasticache_replication_group.main.primary_endpoint_address}:6379"
    ALLOW_EXTERNAL_ENDPOINTS = tostring(var.allow_external_endpoints)
    RECEIVER_BASE_URL        = "http://api.${aws_service_discovery_private_dns_namespace.main.name}:${local.api_port}"
    # Only the load balancer may name the client address that rate limits count by.
    TRUSTED_PROXIES = join(",", [for subnet in aws_subnet.public : subnet.cidr_block])
  }

  # The three kinds of task differ only in these values.
  tasks = {
    api     = { image = "api", cpu = 512, memory = 1024, command = null, ports = [local.api_port] }
    worker  = { image = "worker", cpu = 512, memory = 1024, command = null, ports = [] }
    migrate = { image = "worker", cpu = 256, memory = 512, command = ["node", "packages/platform/dist/migrate.js"], ports = [] }
  }
}

resource "aws_ecs_task_definition" "main" {
  for_each                 = local.tasks
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name                   = each.key
    image                  = "${aws_ecr_repository.main[each.value.image].repository_url}:${var.image_tag}"
    command                = each.value.command
    essential              = true
    readonlyRootFilesystem = true
    # Above SHUTDOWN_GRACE_MS (20 s), so a stopping worker can finish its requests.
    stopTimeout  = 30
    portMappings = [for port in each.value.ports : { containerPort = port }]
    environment  = [for name, value in local.environment : { name = name, value = value }]
    secrets = [
      { name = "DATABASE_URL", valueFrom = aws_secretsmanager_secret.database_url.arn },
      { name = "ENCRYPTION_KEY", valueFrom = aws_secretsmanager_secret.encryption_key.arn },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.main[each.key].name
        awslogs-region        = var.region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

resource "aws_ecs_service" "api" {
  name            = "api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.main["api"].arn
  launch_type     = "FARGATE"
  desired_count   = var.api_count

  network_configuration {
    subnets         = [for subnet in aws_subnet.private : subnet.id]
    security_groups = [aws_security_group.api.id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = local.api_port
  }
  service_registries {
    registry_arn = aws_service_discovery_service.api.arn
  }
  # /readyz fails until this release's migrations ran, so a release without them rolls back.
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  depends_on = [aws_lb_listener.https]
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.main["worker"].arn
  launch_type     = "FARGATE"
  desired_count   = var.worker_count

  network_configuration {
    subnets         = [for subnet in aws_subnet.private : subnet.id]
    security_groups = [aws_security_group.worker.id]
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
}
