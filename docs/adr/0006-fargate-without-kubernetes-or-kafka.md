# 6. ECS Fargate; no Kubernetes and no Kafka

**Status:** accepted, never deployed

## Context

The system is two stateless services, one database and one Redis. The infrastructure in [`infra/`](../../infra) should be what a small team would really run.

## Decision

ECS on Fargate behind an Application Load Balancer, RDS for Postgres, ElastiCache for Redis. Written in Terraform. `terraform fmt` and `terraform validate` pass; it has never been planned against an account or applied.

**Kubernetes** would add a control plane, upgrades, ingress, secrets and autoscaling add-ons to look after for two services. It becomes worthwhile with many services that share a platform, a team that runs it, or a need that Fargate does not meet, such as scaling on queue length with KEDA, custom networking or several clouds.

**Kafka** would add a second system that has to be consistent with the database. It becomes worthwhile when other systems want to read the same events, or when ingestion outgrows one Postgres primary. See [ADR 1](0001-postgres-as-the-queue.md).

## What the money goes to

In rough order for the default settings, to be checked against the current price list: the RDS instance and its storage, the four Fargate tasks, the NAT gateway (per hour and per gigabyte), the load balancer, Redis, and CloudWatch logs, which grow with traffic. `highly_available = true` adds a standby database, a second Redis node and a second NAT gateway.

## When to revisit

When worker count should follow the backlog. The first step is a CloudWatch metric for the age of the oldest due delivery and target tracking on it, still without Kubernetes.
