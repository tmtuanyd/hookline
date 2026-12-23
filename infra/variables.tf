variable "region" {
  description = "AWS region. Pick one close to the receivers, because every delivery waits for them."
  type        = string
  default     = "ap-southeast-1"
}

variable "environment" {
  type    = string
  default = "staging"
}

variable "certificate_arn" {
  description = "ACM certificate of the public host name."
  type        = string
}

variable "image_tag" {
  description = "Tag of the images in ECR, one per release. The repositories refuse to overwrite a tag."
  type        = string
}

variable "allow_external_endpoints" {
  description = "Lets workspaces deliver to their own https addresses. Keep it off for a public demo."
  type        = bool
  default     = false
}

variable "highly_available" {
  description = "A standby database, a second Redis node and a NAT gateway per zone. Costs roughly double for those parts."
  type        = bool
  default     = false
}

variable "database_instance_class" {
  type    = string
  default = "db.t4g.medium"
}

variable "redis_node_type" {
  type    = string
  default = "cache.t4g.micro"
}

variable "api_count" {
  type    = number
  default = 2
}

variable "worker_count" {
  type    = number
  default = 2
}

variable "database_password_version" {
  description = "Raise this to create and store a new database password."
  type        = number
  default     = 1
}
