terraform {
  required_version = ">= 1.11" # write-only arguments and ephemeral values

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }

  # Configure a remote backend with locking before a team uses this, such as S3 with use_lockfile.
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { project = "hookline", environment = var.environment, managed_by = "terraform" }
  }
}
