terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # bucket comes from `terraform init -backend-config="bucket=<state bucket>"`.
  # The state bucket lives in af-south-1, where it was first made.
  backend "s3" {
    key          = "databases/us-east-1.tfstate"
    region       = "af-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = {
      Project     = "multivrs-database"
      Environment = "production"
      ManagedBy   = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  # The location's short code, as customers see it in hostnames.
  location = "iad1"
  name     = "multivrs-db-${local.location}"
}

resource "aws_kms_key" "databases" {
  description             = "Multivrs databases (${local.location}): storage, dumps, secrets, logs"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "databases" {
  name          = "alias/${local.name}"
  target_key_id = aws_kms_key.databases.key_id
}

resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
}

data "aws_iam_policy_document" "alerts" {
  statement {
    sid       = "AccountPublishes"
    actions   = ["SNS:Publish"]
    resources = [aws_sns_topic.alerts.arn]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }
  statement {
    sid       = "EventsAndAlarmsPublish"
    actions   = ["SNS:Publish"]
    resources = [aws_sns_topic.alerts.arn]
    principals {
      type        = "Service"
      identifiers = ["events.amazonaws.com", "cloudwatch.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts.json
}

resource "aws_sns_topic_subscription" "alerts_email" {
  count     = var.alert_email == null ? 0 : 1
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

module "network" {
  source = "../../modules/network"
  name   = local.name
}

locals {
  # One shared server per Postgres version customers can pick.
  paid_servers = { for version in var.postgres_versions : version => version }
  # Free databases share one of their own, so they can't slow the others.
  free_servers = var.free_postgres_version == null ? {} : {
    "free-${var.free_postgres_version}" = var.free_postgres_version
  }
  # By the key in names: "pg17", "free-pg17".
  server_keys = merge(
    { for key, version in local.paid_servers : key => "pg${version}" },
    { for key, version in local.free_servers : key => "free-pg${version}" },
  )
}

module "postgres" {
  source          = "../../modules/postgres-server"
  for_each        = merge(local.paid_servers, local.free_servers)
  name            = "${local.name}-${local.server_keys[each.key]}"
  engine_version  = each.value
  vpc_id          = module.network.vpc_id
  subnet_ids      = module.network.public_subnet_ids
  kms_key_arn     = aws_kms_key.databases.arn
  alarm_topic_arn = aws_sns_topic.alerts.arn
  allowed_cidrs   = var.postgres_allowed_cidrs
}

module "backups" {
  source      = "../../modules/database-backups"
  bucket_name = "${local.name}-backups-${data.aws_caller_identity.current.account_id}"
  kms_key_arn = aws_kms_key.databases.arn
}

module "jobs" {
  source          = "../../modules/database-jobs"
  name            = local.name
  vpc_id          = module.network.vpc_id
  subnet_ids      = module.network.public_subnet_ids
  kms_key_arn     = aws_kms_key.databases.arn
  alarm_topic_arn = aws_sns_topic.alerts.arn
  servers = {
    for key, server in module.postgres : local.server_keys[key] => {
      host             = server.address
      port             = server.port
      admin_username   = server.admin_username
      admin_secret_arn = server.admin_secret_arn
      nightly          = !startswith(key, "free-")
    }
  }
  backup_bucket     = module.backups.bucket
  backup_bucket_arn = module.backups.bucket_arn
  image_tag         = var.jobs_image_tag
}

module "dashboard" {
  source                      = "../../modules/dashboard-access"
  name                        = local.name
  backup_bucket_arn           = module.backups.bucket_arn
  kms_key_arn                 = aws_kms_key.databases.arn
  cluster_arn                 = module.jobs.cluster_arn
  backup_task_definition_arns = module.jobs.backup_task_definition_arns
  pass_role_arns              = [module.jobs.execution_role_arn, module.jobs.task_role_arn]
  log_group_arns              = [for server in module.postgres : server.log_group_arn]
  admin_secret_arns           = [for server in module.postgres : server.admin_secret_arn]
}
