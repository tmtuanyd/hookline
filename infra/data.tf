# The queue lives in this database, so its write throughput is the limit of the whole service.
resource "aws_db_subnet_group" "main" {
  name       = local.name
  subnet_ids = [for subnet in aws_subnet.data : subnet.id]
}

resource "aws_db_parameter_group" "main" {
  name   = "${local.name}-pg18"
  family = "postgres18"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  # `deliveries` rows change status several times. Vacuuming early keeps the partial queue indexes small.
  parameter {
    name  = "autovacuum_vacuum_scale_factor"
    value = "0.02"
  }
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_instance" "main" {
  identifier     = local.name
  engine         = "postgres"
  engine_version = "18"
  instance_class = var.database_instance_class

  allocated_storage     = 50
  max_allocated_storage = 500
  storage_type          = "gp3"
  storage_encrypted     = true

  db_name             = "hookline"
  username            = "hookline"
  password_wo         = ephemeral.random_password.database.result
  password_wo_version = var.database_password_version

  db_subnet_group_name   = aws_db_subnet_group.main.name
  parameter_group_name   = aws_db_parameter_group.main.name
  vpc_security_group_ids = [aws_security_group.data.id]
  publicly_accessible    = false
  multi_az               = var.highly_available

  # An accepted event exists only here, so the backups are part of the delivery guarantee.
  backup_retention_period      = 7
  performance_insights_enabled = true
  deletion_protection          = true
  final_snapshot_identifier    = "${local.name}-final"
}

# Shared rate limits and live updates. It holds nothing that cannot be lost.
resource "aws_elasticache_subnet_group" "main" {
  name       = local.name
  subnet_ids = [for subnet in aws_subnet.data : subnet.id]
}

resource "aws_elasticache_replication_group" "main" {
  replication_group_id       = local.name
  description                = "Hookline rate limits and live updates"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = var.redis_node_type
  num_cache_clusters         = var.highly_available ? 2 : 1
  automatic_failover_enabled = var.highly_available
  multi_az_enabled           = var.highly_available
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [aws_security_group.data.id]
  transit_encryption_enabled = true
  at_rest_encryption_enabled = true
}
