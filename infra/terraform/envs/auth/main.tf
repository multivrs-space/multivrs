# Multivrs Auth in us-east-1, apart from customers' databases: its own
# network, its own private Postgres server and its own state.
#
# The first time, in order:
#   1. terraform apply -target=module.service.aws_ecr_repository.this \
#        -target=module.service.aws_acm_certificate.this
#   2. Add the `certificate_record` output to the DNS, and push the image to
#      `repository_url` with the tag in production.tfvars.
#   3. terraform apply
#   4. Add the `dns_records` output to the DNS, and fill in the
#      multivrs-auth/provided secret in the console.

terraform {
  # 1.11 for write-only values: passwords never reach the state file.
  required_version = ">= 1.11"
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

  # bucket comes from `terraform init -backend-config="bucket=<state bucket>"`.
  backend "s3" {
    key          = "auth/us-east-1.tfstate"
    region       = "af-south-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = "us-east-1"
  default_tags {
    tags = {
      Project     = "multivrs-auth"
      Environment = "production"
      ManagedBy   = "terraform"
    }
  }
}

locals {
  name     = "multivrs-auth"
  database = "auth"
}

resource "aws_kms_key" "auth" {
  description             = "Multivrs Auth: storage, secrets, images"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "auth" {
  name          = "alias/${local.name}"
  target_key_id = aws_kms_key.auth.key_id
}

resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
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
  cidr   = "10.41.0.0/16"
}

# Made here and stored only in Secrets Manager. Raising a version writes a
# new value; a new encryption key would lose every signing key, so don't.
ephemeral "random_password" "made" {
  for_each = toset(["database", "encryption", "codes", "admin"])
  length   = each.key == "encryption" ? 32 : 48
  special  = false
}

resource "aws_secretsmanager_secret" "database" {
  name       = "${local.name}/database"
  kms_key_id = aws_kms_key.auth.arn
}

resource "aws_secretsmanager_secret_version" "database" {
  secret_id                = aws_secretsmanager_secret.database.id
  secret_string_wo         = ephemeral.random_password.made["database"].result
  secret_string_wo_version = 1
}

# Read back, so the server and the service are given the same one.
ephemeral "aws_secretsmanager_secret_version" "database" {
  secret_id = aws_secretsmanager_secret_version.database.secret_id
}

module "postgres" {
  source                     = "../../modules/postgres-server"
  name                       = local.name
  engine_version             = "17"
  instance_class             = var.database_class
  multi_az                   = var.database_standby
  database_name              = local.database
  vpc_id                     = module.network.vpc_id
  subnet_ids                 = module.network.private_subnet_ids
  publicly_accessible        = false
  allowed_cidrs              = [module.network.vpc_cidr]
  managed_password           = false
  admin_password             = ephemeral.aws_secretsmanager_secret_version.database.secret_string
  kms_key_arn                = aws_kms_key.auth.arn
  alarm_topic_arn            = aws_sns_topic.alerts.arn
  connection_alarm_threshold = 60
}

resource "aws_secretsmanager_secret" "service" {
  name       = "${local.name}/service"
  kms_key_id = aws_kms_key.auth.arn
}

resource "aws_secretsmanager_secret_version" "service" {
  secret_id = aws_secretsmanager_secret.service.id
  secret_string_wo = jsonencode({
    DATABASE_URL = join("", [
      "postgresql://${module.postgres.admin_username}:",
      ephemeral.aws_secretsmanager_secret_version.database.secret_string,
      "@${module.postgres.address}:${module.postgres.port}/${local.database}",
      "?sslmode=verify-full&sslrootcert=/etc/ssl/postgres-ca.pem",
    ])
    AUTH_ENCRYPTION_KEY = base64encode(ephemeral.random_password.made["encryption"].result)
    AUTH_CODE_SECRET    = ephemeral.random_password.made["codes"].result
    AUTH_ADMIN_TOKEN    = ephemeral.random_password.made["admin"].result
  })
  secret_string_wo_version = 1
}

# What only we know, typed into the console after the first apply. Until
# then codes are written to the log instead of emailed.
resource "aws_secretsmanager_secret" "provided" {
  name       = "${local.name}/provided"
  kms_key_id = aws_kms_key.auth.arn
}

locals {
  provided = {
    # smtps://user:password@host:465
    AUTH_EMAIL_TRANSPORT = "log"
    # Lent to every app's development environment.
    AUTH_DEV_GOOGLE_CLIENT_ID     = ""
    AUTH_DEV_GOOGLE_CLIENT_SECRET = ""
    AUTH_DEV_GITHUB_CLIENT_ID     = ""
    AUTH_DEV_GITHUB_CLIENT_SECRET = ""
  }
}

resource "aws_secretsmanager_secret_version" "provided" {
  secret_id                = aws_secretsmanager_secret.provided.id
  secret_string_wo         = jsonencode(local.provided)
  secret_string_wo_version = 1
}

module "service" {
  source          = "../../modules/auth-service"
  name            = local.name
  domain          = var.domain
  more_domains    = { (var.app_domain) = var.app_domain_ready }
  vpc_id          = module.network.vpc_id
  subnet_ids      = module.network.public_subnet_ids
  kms_key_arn     = aws_kms_key.auth.arn
  alarm_topic_arn = aws_sns_topic.alerts.arn
  image_tag       = var.image_tag
  tasks           = var.tasks

  environment = {
    AUTH_BASE_DOMAIN      = var.app_domain_ready ? var.app_domain : var.domain
    AUTH_OLD_BASE_DOMAINS = var.app_domain_ready ? var.domain : ""
    # Google and GitHub know this one by its address.
    AUTH_SHARED_ORIGIN = "https://${coalesce(var.shared_domain, var.domain)}"
    AUTH_LISTEN        = "0.0.0.0:4400"
    AUTH_EMAIL_FROM    = var.email_from
    # The load balancer adds the address it saw to the end.
    AUTH_CLIENT_IP_HEADER = "x-forwarded-for"
  }

  secrets = merge(
    {
      for key in ["DATABASE_URL", "AUTH_ENCRYPTION_KEY", "AUTH_CODE_SECRET", "AUTH_ADMIN_TOKEN"] :
      key => "${aws_secretsmanager_secret_version.service.secret_arn}:${key}::"
    },
    {
      for key in keys(local.provided) :
      key => "${aws_secretsmanager_secret_version.provided.secret_arn}:${key}::"
    },
  )
  secret_arns = [
    aws_secretsmanager_secret.service.arn,
    aws_secretsmanager_secret.provided.arn,
  ]
}

# The automatic database API shares the load balancer and the cluster. It
# runs nothing, and costs about a dollar a month, until `data_api_image_tag` is set.
module "data_api" {
  source          = "../../modules/data-api"
  name            = "multivrs-data-api"
  domain          = var.data_api_domain
  more_domains    = { (var.data_app_domain) = var.data_app_domain_ready }
  vpc_id          = module.network.vpc_id
  subnet_ids      = module.network.public_subnet_ids
  kms_key_arn     = aws_kms_key.auth.arn
  alarm_topic_arn = aws_sns_topic.alerts.arn
  cluster_id      = module.service.cluster_id
  balancer        = module.service.balancer
  image_tag       = var.data_api_image_tag
  tasks           = var.tasks
  dashboard_url   = var.dashboard_url

  # About $25 a month once it's set.
  runner_image_tag = var.functions_image_tag
}

# Customers' apps that send with SMTP. It costs nothing until
# `smtp_image_tag` is set, which `scripts/auth-aws.sh smtp` does.
module "smtp" {
  source          = "../../modules/smtp-server"
  name            = "multivrs-smtp"
  hostname        = var.smtp_domain
  vpc_id          = module.network.vpc_id
  subnet_id       = module.network.public_subnet_ids[0]
  kms_key_arn     = aws_kms_key.auth.arn
  alarm_topic_arn = aws_sns_topic.alerts.arn
  cluster         = { id = module.service.cluster_id, name = module.service.cluster_name }
  image_tag       = var.smtp_image_tag
  dashboard_url   = var.dashboard_url
}
