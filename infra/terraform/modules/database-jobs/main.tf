# Jobs that run against each shared Postgres server as one-off Fargate tasks:
# nightly dumps of every database, a weekly restore drill, and restores the
# dashboard starts. A task that fails sends an alert.

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  description = "Public subnets: tasks get a public address to reach the server and S3 without a NAT gateway."
  type        = list(string)
}

variable "kms_key_arn" {
  type = string
}

variable "alarm_topic_arn" {
  type = string
}

variable "servers" {
  description = "The Postgres servers, by a short key such as pg17. A server that isn't nightly is only used by jobs the dashboard starts."
  type = map(object({
    host             = string
    port             = number
    admin_username   = string
    admin_secret_arn = string
    nightly          = optional(bool, true)
  }))
}

variable "backup_bucket" {
  type = string
}

variable "backup_bucket_arn" {
  type = string
}

variable "image_tag" {
  description = "Tag of the jobs image in this module's ECR repository."
  type        = string
}

variable "backup_schedule" {
  type    = string
  default = "cron(0 1 * * ? *)"
}

variable "drill_schedule" {
  type    = string
  default = "cron(0 3 ? * SUN *)"
}

data "aws_region" "current" {}

resource "aws_ecr_repository" "jobs" {
  name                 = "${var.name}-jobs"
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = var.kms_key_arn
  }
}

resource "aws_ecr_lifecycle_policy" "jobs" {
  repository = aws_ecr_repository.jobs.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 10 images"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = 10
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_ecs_cluster" "this" {
  name = var.name
}

resource "aws_cloudwatch_log_group" "jobs" {
  name              = "/multivrs/${var.name}/jobs"
  retention_in_days = 30
}

resource "aws_security_group" "jobs" {
  name        = "${var.name}-jobs"
  description = "Database jobs: outbound only"
  vpc_id      = var.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Pulls the image, writes logs and reads the admin password.
resource "aws_iam_role" "execution" {
  name               = "${var.name}-jobs-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [for server in values(var.servers) : server.admin_secret_arn]
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "execution" {
  name   = "admin-secret"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution.json
}

# What the job itself may do: read and write dumps, nothing else.
resource "aws_iam_role" "task" {
  name               = "${var.name}-jobs-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "task" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = [var.backup_bucket_arn]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:PutObjectTagging", "s3:AbortMultipartUpload"]
    resources = ["${var.backup_bucket_arn}/*"]
  }
  statement {
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "backups"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

locals {
  commands = {
    backup = ["backup-all"]
    drill  = ["drill"]
  }
  schedules = {
    backup = var.backup_schedule
    drill  = var.drill_schedule
  }
  # One backup and one drill task per server, keyed "pg17-backup".
  tasks = {
    for pair in setproduct(keys(var.servers), keys(local.commands)) :
    "${pair[0]}-${pair[1]}" => { server = pair[0], job = pair[1] }
  }
}

# `backup` also runs restores: the dashboard starts it with another command.
resource "aws_ecs_task_definition" "this" {
  for_each                 = local.tasks
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    cpu_architecture        = "ARM64"
    operating_system_family = "LINUX"
  }

  ephemeral_storage {
    size_in_gib = 50
  }

  container_definitions = jsonencode([{
    name      = "jobs"
    image     = "${aws_ecr_repository.jobs.repository_url}:${var.image_tag}"
    essential = true
    command   = local.commands[each.value.job]
    environment = [
      { name = "PGHOST", value = var.servers[each.value.server].host },
      { name = "PGPORT", value = tostring(var.servers[each.value.server].port) },
      { name = "PGUSER", value = var.servers[each.value.server].admin_username },
      { name = "PGDATABASE", value = "postgres" },
      { name = "PGSSLMODE", value = "require" },
      { name = "BACKUP_BUCKET", value = var.backup_bucket },
      { name = "AWS_REGION", value = data.aws_region.current.region },
    ]
    secrets = [
      { name = "PGPASSWORD", valueFrom = "${var.servers[each.value.server].admin_secret_arn}:password::" },
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.jobs.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${var.name}-jobs-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["ecs:RunTask"]
    resources = [for task in aws_ecs_task_definition.this : "${task.arn_without_revision}:*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [aws_ecs_cluster.this.arn]
    }
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.execution.arn, aws_iam_role.task.arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "run-jobs"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}

resource "aws_scheduler_schedule" "this" {
  for_each                     = { for key, task in local.tasks : key => task if var.servers[task.server].nightly }
  name                         = "${var.name}-${each.key}"
  schedule_expression          = local.schedules[each.value.job]
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.this.arn
    role_arn = aws_iam_role.scheduler.arn

    ecs_parameters {
      task_definition_arn = aws_ecs_task_definition.this[each.key].arn
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = var.subnet_ids
        security_groups  = [aws_security_group.jobs.id]
        assign_public_ip = true
      }
    }

    retry_policy {
      maximum_retry_attempts = 2
    }
  }
}

# A job that exits with an error, or never starts, raises an alert.
resource "aws_cloudwatch_event_rule" "failed" {
  name = "${var.name}-jobs-failed"
  event_pattern = jsonencode({
    source        = ["aws.ecs"]
    "detail-type" = ["ECS Task State Change"]
    detail = {
      clusterArn = [aws_ecs_cluster.this.arn]
      lastStatus = ["STOPPED"]
      "$or" = [
        { containers = { exitCode = [{ "anything-but" = 0 }] } },
        { stopCode = ["TaskFailedToStart"] },
      ]
    }
  })
}

resource "aws_cloudwatch_event_target" "failed" {
  rule = aws_cloudwatch_event_rule.failed.name
  arn  = var.alarm_topic_arn
}

output "cluster_arn" {
  value = aws_ecs_cluster.this.arn
}

output "repository_url" {
  value = aws_ecr_repository.jobs.repository_url
}

output "backup_task_families" {
  description = "Each server's backup (and restore) task, by server key."
  value = {
    for key in keys(var.servers) : key => aws_ecs_task_definition.this["${key}-backup"].family
  }
}

output "backup_task_definition_arns" {
  description = "Without their revisions."
  value = [
    for key in keys(var.servers) : aws_ecs_task_definition.this["${key}-backup"].arn_without_revision
  ]
}

output "execution_role_arn" {
  value = aws_iam_role.execution.arn
}

output "task_role_arn" {
  value = aws_iam_role.task.arn
}

output "security_group_id" {
  value = aws_security_group.jobs.id
}

output "subnet_ids" {
  value = var.subnet_ids
}
