# A Postgres server. By default it's one that customer databases share: their
# apps connect from networks with no fixed addresses, so the server is public
# and only accepts TLS; each database has its own login that can open nothing
# else. Our own services use a private one.

variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "kms_key_arn" {
  type = string
}

variable "alarm_topic_arn" {
  type = string
}

variable "engine_version" {
  description = "Postgres major version, e.g. 17. Each version is its own server."
  type        = string
  default     = "17"
}

variable "instance_class" {
  type    = string
  default = "db.t4g.small"
}

variable "allocated_storage_gb" {
  type    = number
  default = 20
}

variable "max_allocated_storage_gb" {
  type    = number
  default = 200
}

variable "allowed_cidrs" {
  description = "Addresses that may open a Postgres connection."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "publicly_accessible" {
  type    = bool
  default = true
}

variable "multi_az" {
  description = "Keep a standby in a second zone, at twice the price."
  type        = bool
  default     = false
}

variable "database_name" {
  description = "A database to make with the server, if any."
  type        = string
  default     = null
}

variable "managed_password" {
  description = "Let AWS make and rotate the admin password. A service that holds one connection string needs a password that stays."
  type        = bool
  default     = true
}

variable "admin_password" {
  description = "Used when the password isn't managed. Never stored in the state."
  type        = string
  default     = null
  ephemeral   = true
}

variable "admin_password_version" {
  description = "Raise it to set a new admin_password."
  type        = number
  default     = 1
}

variable "traffic_alarm_gb_per_day" {
  description = "Traffic out is billed per GB and can't be told apart by database, so one that sends a lot raises an alert."
  type        = number
  default     = 50
}

variable "connection_alarm_threshold" {
  type    = number
  default = 150
}

variable "log_retention_days" {
  type    = number
  default = 14
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

resource "aws_security_group" "this" {
  name        = "${var.name}-postgres"
  description = "Postgres over TLS"
  vpc_id      = var.vpc_id

  ingress {
    description = "Postgres"
    from_port   = 5432
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = var.allowed_cidrs
  }
}

resource "aws_db_parameter_group" "this" {
  name   = var.name
  family = "postgres${var.engine_version}"

  # Refuse connections without TLS.
  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }
  # Live updates read the write-ahead log; set now so no reboot is needed later.
  parameter {
    name         = "rds.logical_replication"
    value        = "1"
    apply_method = "pending-reboot"
  }
  # Each database whose changes are being watched right now takes one of each.
  dynamic "parameter" {
    for_each = toset(["max_replication_slots", "max_wal_senders"])
    content {
      name         = parameter.value
      value        = "100"
      apply_method = "pending-reboot"
    }
  }
  # A stalled change reader may hold at most 10 GB of log before its slot is dropped.
  parameter {
    name  = "max_slot_wal_keep_size"
    value = "10240"
  }
  parameter {
    name         = "shared_preload_libraries"
    value        = "pg_stat_statements"
    apply_method = "pending-reboot"
  }
  parameter {
    name         = "track_io_timing"
    value        = "1"
    apply_method = "pending-reboot"
  }
  # Slow statements and lock waits reach each database's log view.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
  parameter {
    name  = "log_lock_waits"
    value = "1"
  }
}

# Created first, so the instance's logs expire instead of being kept forever.
resource "aws_cloudwatch_log_group" "postgresql" {
  name              = "/aws/rds/instance/${var.name}/postgresql"
  retention_in_days = var.log_retention_days
}

resource "aws_db_instance" "this" {
  identifier     = var.name
  engine         = "postgres"
  engine_version = var.engine_version
  instance_class = var.instance_class

  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = var.kms_key_arn

  db_name                       = var.database_name
  username                      = "multivrs_admin"
  manage_master_user_password   = var.managed_password ? true : null
  master_user_secret_kms_key_id = var.managed_password ? var.kms_key_arn : null
  password_wo                   = var.managed_password ? null : var.admin_password
  password_wo_version           = var.managed_password ? null : var.admin_password_version

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.this.id]
  publicly_accessible    = var.publicly_accessible
  multi_az               = var.multi_az
  ca_cert_identifier     = "rds-ca-rsa2048-g1"

  parameter_group_name       = aws_db_parameter_group.this.name
  auto_minor_version_upgrade = true
  apply_immediately          = false
  maintenance_window         = "sun:02:00-sun:02:30"

  backup_retention_period   = 7
  backup_window             = "00:00-00:30"
  copy_tags_to_snapshot     = true
  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${var.name}-final"

  performance_insights_enabled          = true
  performance_insights_kms_key_id       = var.kms_key_arn
  performance_insights_retention_period = 7
  enabled_cloudwatch_logs_exports       = ["postgresql"]

  depends_on = [aws_cloudwatch_log_group.postgresql]
}

locals {
  alarms = {
    cpu = {
      metric      = "CPUUtilization"
      comparison  = "GreaterThanThreshold"
      threshold   = 80
      description = "CPU above 80% for 15 minutes"
    }
    storage = {
      metric      = "FreeStorageSpace"
      comparison  = "LessThanThreshold"
      threshold   = 2 * 1024 * 1024 * 1024
      description = "Less than 2 GB of storage free"
    }
    connections = {
      metric      = "DatabaseConnections"
      comparison  = "GreaterThanThreshold"
      threshold   = var.connection_alarm_threshold
      description = "Connections near the server's limit"
    }
    replication_lag = {
      metric      = "OldestReplicationSlotLag"
      comparison  = "GreaterThanThreshold"
      threshold   = 5 * 1024 * 1024 * 1024
      description = "A replication slot holds more than 5 GB of log"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each            = local.alarms
  alarm_name          = "${var.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = "AWS/RDS"
  metric_name         = each.value.metric
  comparison_operator = each.value.comparison
  threshold           = each.value.threshold
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  treat_missing_data  = "notBreaching"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.this.identifier }
  alarm_actions       = [var.alarm_topic_arn]
  ok_actions          = [var.alarm_topic_arn]
}

# Averaged over 6 hours, so a nightly dump doesn't set it off.
resource "aws_cloudwatch_metric_alarm" "traffic" {
  alarm_name          = "${var.name}-traffic-out"
  alarm_description   = "Sending data at more than ${var.traffic_alarm_gb_per_day} GB a day"
  namespace           = "AWS/RDS"
  metric_name         = "NetworkTransmitThroughput"
  comparison_operator = "GreaterThanThreshold"
  threshold           = floor(var.traffic_alarm_gb_per_day * 1024 * 1024 * 1024 / 86400)
  statistic           = "Average"
  period              = 21600
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.this.identifier }
  alarm_actions       = [var.alarm_topic_arn]
  ok_actions          = [var.alarm_topic_arn]
}

output "identifier" {
  value = aws_db_instance.this.identifier
}

output "address" {
  value = aws_db_instance.this.address
}

output "port" {
  value = aws_db_instance.this.port
}

output "admin_username" {
  value = aws_db_instance.this.username
}

output "admin_secret_arn" {
  value = one(aws_db_instance.this.master_user_secret[*].secret_arn)
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.postgresql.name
}

output "log_group_arn" {
  value = aws_cloudwatch_log_group.postgresql.arn
}
