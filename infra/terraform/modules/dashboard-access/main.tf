# The dashboard's identity in this account: list and download dumps, remove
# the data kept for paused databases, start jobs, and read Postgres logs. Its access key is created by hand and kept
# only in the dashboard's environment, never in Terraform state.

variable "name" {
  type = string
}

variable "backup_bucket_arn" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "cluster_arn" {
  type = string
}

variable "backup_task_definition_arns" {
  description = "Each server's backup task definition, without its revision."
  type        = list(string)
}

variable "pass_role_arns" {
  type = list(string)
}

variable "log_group_arns" {
  type = list(string)
}

variable "admin_secret_arns" {
  description = "The secrets RDS keeps each server's admin password in; they change weekly."
  type        = list(string)
}

resource "aws_iam_user" "dashboard" {
  name = "${var.name}-dashboard"
}

data "aws_iam_policy_document" "dashboard" {
  statement {
    sid       = "ListDumps"
    actions   = ["s3:ListBucket"]
    resources = [var.backup_bucket_arn]
  }
  statement {
    sid       = "ReadDumps"
    actions   = ["s3:GetObject"]
    resources = ["${var.backup_bucket_arn}/*"]
  }
  statement {
    sid       = "ForgetPausedDatabases"
    actions   = ["s3:DeleteObject"]
    resources = ["${var.backup_bucket_arn}/paused/*"]
  }
  statement {
    sid       = "DecryptDumps"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
  statement {
    sid       = "StartRestores"
    actions   = ["ecs:RunTask"]
    resources = [for arn in var.backup_task_definition_arns : "${arn}:*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [var.cluster_arn]
    }
  }
  statement {
    sid       = "WatchRestores"
    actions   = ["ecs:DescribeTasks"]
    resources = ["*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [var.cluster_arn]
    }
  }
  statement {
    sid       = "PassJobRoles"
    actions   = ["iam:PassRole"]
    resources = var.pass_role_arns
  }
  statement {
    sid       = "ReadPostgresLogs"
    actions   = ["logs:FilterLogEvents"]
    resources = flatten([for arn in var.log_group_arns : [arn, "${arn}:*"]])
  }
  statement {
    sid       = "ReadAdminPassword"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = var.admin_secret_arns
  }
}

resource "aws_iam_user_policy" "dashboard" {
  name   = "databases"
  user   = aws_iam_user.dashboard.name
  policy = data.aws_iam_policy_document.dashboard.json
}

output "user_name" {
  value = aws_iam_user.dashboard.name
}
