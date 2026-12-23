output "load_balancer" {
  description = "Point the public host name here with a CNAME or alias record."
  value       = aws_lb.main.dns_name
}

output "repositories" {
  value = { for name, repository in aws_ecr_repository.main : name => repository.repository_url }
}

output "webhook_source_addresses" {
  description = "Every webhook comes from one of these. Receivers can allow them in a firewall."
  value       = [for address in aws_eip.nat : address.public_ip]
}

output "run_migrations" {
  description = "Run this for each release before the services are updated."
  value = join(" ", [
    "aws ecs run-task --launch-type FARGATE",
    "--cluster ${aws_ecs_cluster.main.name}",
    "--task-definition ${aws_ecs_task_definition.main["migrate"].family}",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", [for subnet in aws_subnet.private : subnet.id])}],securityGroups=[${aws_security_group.worker.id}]}'",
  ])
}
