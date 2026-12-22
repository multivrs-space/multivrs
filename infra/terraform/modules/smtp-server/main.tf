# The SMTP server: one container on one small machine with an address of its
# own. A load balancer in front would cost more than all of this together, and
# couldn't do the encryption anyway (STARTTLS happens inside the program).
#
# An update stops the old container before it starts the new one, since both
# need the same ports: a minute without SMTP, which mail programs retry over.

variable "name" {
  type = string
}

variable "hostname" {
  description = "The name customers connect to. The server gets its own certificate for it."
  type        = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  description = "A public subnet."
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "alarm_topic_arn" {
  type = string
}

variable "cluster" {
  type = object({
    id   = string
    name = string
  })
}

variable "image_tag" {
  description = "Tag of the image in this module's repository. Null runs nothing yet, and costs nothing."
  type        = string
  default     = null
}

variable "instance_type" {
  type    = string
  default = "t4g.micro"
}

variable "dashboard_url" {
  type = string
}

data "aws_region" "current" {}

locals {
  runs = var.image_tag == null ? 0 : 1
  # Public port, to the one inside the container.
  ports     = { "587" = 2587, "465" = 2465, "80" = 8080 }
  attribute = "multivrs.service"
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

resource "aws_security_group" "this" {
  count       = local.runs
  name        = var.name
  description = "Mail programs, and the certificate authority's check on port 80"
  vpc_id      = var.vpc_id

  dynamic "ingress" {
    for_each = local.ports
    content {
      from_port   = tonumber(ingress.key)
      to_port     = tonumber(ingress.key)
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

data "aws_iam_policy_document" "assume" {
  for_each = toset(["ec2", "ecs-tasks"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["${each.key}.amazonaws.com"]
    }
  }
}

# The machine: joins the cluster, and nothing else.
resource "aws_iam_role" "machine" {
  count              = local.runs
  name               = "${var.name}-machine"
  assume_role_policy = data.aws_iam_policy_document.assume["ec2"].json
}

resource "aws_iam_role_policy_attachment" "machine" {
  count      = local.runs
  role       = aws_iam_role.machine[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonEC2ContainerServiceforEC2Role"
}

resource "aws_iam_instance_profile" "machine" {
  count = local.runs
  name  = "${var.name}-machine"
  role  = aws_iam_role.machine[0].name
}

resource "aws_iam_role" "execution" {
  count              = local.runs
  name               = "${var.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.assume["ecs-tasks"].json
}

resource "aws_iam_role_policy_attachment" "execution" {
  count      = local.runs
  role       = aws_iam_role.execution[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_ssm_parameter" "machine_image" {
  name = "/aws/service/ecs/optimized-ami/amazon-linux-2023/arm64/recommended/image_id"
}

# No SSH and no way in but the three ports. A newer system comes with a new
# machine: `scripts/auth-aws.sh smtp-machine`.
resource "aws_instance" "this" {
  count                       = local.runs
  ami                         = data.aws_ssm_parameter.machine_image.insecure_value
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [aws_security_group.this[0].id]
  iam_instance_profile        = aws_iam_instance_profile.machine[0].name
  associate_public_ip_address = true
  user_data_replace_on_change = true
  user_data                   = <<-EOT
    #!/bin/bash
    cat >>/etc/ecs/ecs.config <<'CONFIG'
    ECS_CLUSTER=${var.cluster.name}
    ECS_INSTANCE_ATTRIBUTES={"${local.attribute}":"${var.name}"}
    CONFIG
    install -d -m 700 -o 1000 -g 1000 /var/lib/smtp
  EOT

  # Containers can't reach the machine's own credentials.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  # Full speed is billed by the hour otherwise.
  credit_specification {
    cpu_credits = "standard"
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 30
    encrypted   = true
  }

  tags = {
    Name = var.name
  }

  lifecycle {
    ignore_changes = [ami]
  }

  depends_on = [aws_iam_role_policy_attachment.machine]
}

# Stays the same when the machine is replaced, so the DNS never changes.
resource "aws_eip" "this" {
  count  = local.runs
  domain = "vpc"
  tags = {
    Name = var.name
  }
}

resource "aws_eip_association" "this" {
  count         = local.runs
  allocation_id = aws_eip.this[0].id
  instance_id   = aws_instance.this[0].id
}

resource "aws_cloudwatch_log_group" "this" {
  count             = local.runs
  name              = "/multivrs/${var.name}"
  retention_in_days = 30
}

resource "aws_ecs_task_definition" "this" {
  count                    = local.runs
  family                   = var.name
  requires_compatibilities = ["EC2"]
  network_mode             = "bridge"
  execution_role_arn       = aws_iam_role.execution[0].arn

  # On the machine's disk, so an update doesn't ask for another certificate.
  volume {
    name      = "data"
    host_path = "/var/lib/smtp"
  }

  container_definitions = jsonencode([{
    name                   = "smtp"
    image                  = "${aws_ecr_repository.this.repository_url}:${var.image_tag}"
    essential              = true
    memory                 = 640
    memoryReservation      = 384
    user                   = "1000:1000"
    readonlyRootFilesystem = true
    # Longer than the program gives messages on their way (20 seconds).
    stopTimeout = 30
    portMappings = [
      for public, inside in local.ports :
      { hostPort = tonumber(public), containerPort = inside, protocol = "tcp" }
    ]
    mountPoints = [{ sourceVolume = "data", containerPath = "/data", readOnly = false }]
    environment = [
      { name = "CONTROL_PLANE_URL", value = var.dashboard_url },
      { name = "SMTP_HOSTNAME", value = var.hostname },
      { name = "SMTP_PORT", value = tostring(local.ports["587"]) },
      { name = "SMTP_SECURE_PORT", value = tostring(local.ports["465"]) },
      { name = "SMTP_CHALLENGE_PORT", value = tostring(local.ports["80"]) },
      { name = "SMTP_DATA_DIR", value = "/data" },
    ]
    # Port 8080 answers from the start; the mail ports only once there's a
    # certificate, and a restart wouldn't bring that any sooner.
    healthCheck = {
      command = [
        "CMD", "node", "-e",
        "fetch('http://127.0.0.1:${local.ports["80"]}/').then(() => process.exit(0), () => process.exit(1))",
      ]
      interval    = 30
      timeout     = 10
      retries     = 3
      startPeriod = 30
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this[0].name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "smtp"
      }
    }
  }])
}

# A release that doesn't come up healthy goes back to the one before.
resource "aws_ecs_service" "this" {
  count                              = local.runs
  name                               = var.name
  cluster                            = var.cluster.id
  task_definition                    = aws_ecs_task_definition.this[0].arn
  desired_count                      = 1
  launch_type                        = "EC2"
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  placement_constraints {
    type       = "memberOf"
    expression = "attribute:${local.attribute} == ${var.name}"
  }

  depends_on = [
    aws_iam_role_policy_attachment.execution,
    aws_eip_association.this,
  ]
}

# A running service reports its CPU every minute; a stopped one says nothing.
resource "aws_cloudwatch_metric_alarm" "down" {
  count               = local.runs
  alarm_name          = "${var.name}-down"
  alarm_description   = "The SMTP server hasn't been running for 5 minutes"
  namespace           = "AWS/ECS"
  metric_name         = "CPUUtilization"
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  statistic           = "SampleCount"
  period              = 60
  evaluation_periods  = 5
  treat_missing_data  = "breaching"
  dimensions = {
    ClusterName = var.cluster.name
    ServiceName = aws_ecs_service.this[0].name
  }
  alarm_actions = [var.alarm_topic_arn]
  ok_actions    = [var.alarm_topic_arn]
}

output "repository_url" {
  value = aws_ecr_repository.this.repository_url
}

# For an A record, unproxied. Null until it runs.
output "address" {
  value = one(aws_eip.this[*].public_ip)
}
