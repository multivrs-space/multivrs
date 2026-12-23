# The automatic database API: its own containers behind Auth's load balancer,
# at an address of its own. It holds no data; it asks the dashboard which
# database a key opens, and connects to that one.

variable "name" {
  type = string
}

variable "domain" {
  type = string
}

variable "more_domains" {
  description = "Other addresses it answers at, and whether each has its certificate's record in the DNS yet."
  type        = map(bool)
  default     = {}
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

variable "cluster_id" {
  type = string
}

variable "balancer" {
  type = object({
    arn_suffix        = string
    listener_arn      = string
    security_group_id = string
  })
}

variable "image_tag" {
  description = "Tag of the API's image in this module's repository. Null runs nothing yet."
  type        = string
  default     = null
}

variable "tasks" {
  type    = number
  default = 1
}

variable "dashboard_url" {
  type = string
}

variable "runner_image_tag" {
  description = "Tag of the image that runs people's functions. Null runs none, and functions answer that they aren't on."
  type        = string
  default     = null
}

variable "runner_tasks" {
  type    = number
  default = 1
}

data "aws_region" "current" {}

locals {
  port = 4500
  runs = var.image_tag == null ? 0 : 1

  functions    = var.image_tag == null || var.runner_image_tag == null ? 0 : 1
  runner_port  = 4600
  runner_zone  = "${var.name}.internal"
  runner_names = { address = "DATA_API_RUNNER", token = "DATA_API_RUNNER_TOKEN" }

  ready_domains = { for domain, ready in var.more_domains : domain => ready if ready && local.runs == 1 }
}

resource "aws_ecr_repository" "this" {
  name                 = var.name
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = var.kms_key_arn
  }
}

resource "aws_ecr_lifecycle_policy" "this" {
  repository = aws_ecr_repository.this.name
  policy = jsonencode({
    # The runner's come first, so releases of the API never push them out.
    rules = [{
      rulePriority = 1
      description  = "Keep the runner's last 5 images"
      selection = {
        tagStatus     = "tagged"
        tagPrefixList = ["runner-"]
        countType     = "imageCountMoreThan"
        countNumber   = 5
      }
      action = { type = "expire" }
      }, {
      rulePriority = 2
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

# The dashboard's MULTIVRS_SERVE_TOKEN, typed into the console. Until
# then no key opens anything.
resource "aws_secretsmanager_secret" "dashboard" {
  name       = "${var.name}/dashboard"
  kms_key_id = var.kms_key_arn
}

resource "aws_secretsmanager_secret_version" "dashboard" {
  secret_id                = aws_secretsmanager_secret.dashboard.id
  secret_string_wo         = "not-set"
  secret_string_wo_version = 1
}

resource "aws_acm_certificate" "this" {
  domain_name       = var.domain
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Waits until the record in the `certificate_record` output is in the DNS.
resource "aws_acm_certificate_validation" "this" {
  count           = local.runs
  certificate_arn = aws_acm_certificate.this.arn
}

resource "aws_lb_listener_certificate" "this" {
  count           = local.runs
  listener_arn    = var.balancer.listener_arn
  certificate_arn = aws_acm_certificate_validation.this[0].certificate_arn
}

resource "aws_acm_certificate" "more" {
  for_each          = var.more_domains
  domain_name       = each.key
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_acm_certificate_validation" "more" {
  for_each        = local.ready_domains
  certificate_arn = aws_acm_certificate.more[each.key].arn
}

resource "aws_lb_listener_certificate" "more" {
  for_each        = local.ready_domains
  listener_arn    = var.balancer.listener_arn
  certificate_arn = aws_acm_certificate_validation.more[each.key].certificate_arn
}

resource "aws_lb_target_group" "this" {
  count                = local.runs
  name                 = var.name
  port                 = local.port
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30

  health_check {
    path                = "/healthz"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener_rule" "this" {
  count        = local.runs
  listener_arn = var.balancer.listener_arn

  condition {
    host_header {
      values = concat([var.domain], keys(local.ready_domains))
    }
  }

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this[0].arn
  }
}

resource "aws_security_group" "tasks" {
  name        = "${var.name}-tasks"
  description = "Only the load balancer"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = local.port
    to_port         = local.port
    protocol        = "tcp"
    security_groups = [var.balancer.security_group_id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/multivrs/${var.name}"
  retention_in_days = 30
}

data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Pulls the image, writes logs and reads the one secret.
resource "aws_iam_role" "execution" {
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = concat([aws_secretsmanager_secret.dashboard.arn], aws_secretsmanager_secret.runner[*].arn)
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "execution" {
  name   = "secrets"
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution.json
}

resource "aws_ecs_task_definition" "this" {
  count                    = local.runs
  family                   = var.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name                   = "api"
    image                  = "${aws_ecr_repository.this.repository_url}:${var.image_tag}"
    essential              = true
    readonlyRootFilesystem = true
    portMappings           = [{ containerPort = local.port, protocol = "tcp" }]
    environment = concat([
      { name = "CONTROL_PLANE_URL", value = var.dashboard_url },
      { name = "DATA_API_LISTEN", value = "0.0.0.0:${local.port}" },
      { name = "DATA_API_DATABASE_CA", value = "/etc/ssl/postgres-ca.pem" },
      ], [
      for service in aws_service_discovery_service.runner :
      { name = local.runner_names.address, value = "${service.name}.${local.runner_zone}:${local.runner_port}" }
    ])
    secrets = concat([
      { name = "CONTROL_PLANE_TOKEN", valueFrom = aws_secretsmanager_secret.dashboard.arn },
      ], [
      for secret in aws_secretsmanager_secret.runner :
      { name = local.runner_names.token, valueFrom = secret.arn }
    ])
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "api"
      }
    }
  }])

  depends_on = [aws_secretsmanager_secret_version.runner]
}

# A release that doesn't come up healthy goes back to the one before.
resource "aws_ecs_service" "this" {
  count                              = local.runs
  name                               = var.name
  cluster                            = var.cluster_id
  task_definition                    = aws_ecs_task_definition.this[0].arn
  desired_count                      = var.tasks
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 30

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.this[0].arn
    container_name   = "api"
    container_port   = local.port
  }

  depends_on = [aws_lb_listener_rule.this]
}

resource "aws_cloudwatch_metric_alarm" "down" {
  count               = local.runs
  alarm_name          = "${var.name}-down"
  alarm_description   = "No healthy copy of the database API for 2 minutes"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 2
  treat_missing_data  = "breaching"
  dimensions = {
    LoadBalancer = var.balancer.arn_suffix
    TargetGroup  = aws_lb_target_group.this[0].arn_suffix
  }
  alarm_actions = [var.alarm_topic_arn]
  ok_actions    = [var.alarm_topic_arn]
}

output "repository_url" {
  value = aws_ecr_repository.this.repository_url
}

output "certificate_record" {
  value = one([
    for option in aws_acm_certificate.this.domain_validation_options : {
      name  = option.resource_record_name
      type  = option.resource_record_type
      value = option.resource_record_value
    }
  ])
}

# The same for each of `more_domains`, by domain.
output "more_certificate_records" {
  value = {
    for domain, certificate in aws_acm_certificate.more : domain => one([
      for option in certificate.domain_validation_options : {
        name  = option.resource_record_name
        type  = option.resource_record_type
        value = option.resource_record_value
      }
    ])
  }
}
