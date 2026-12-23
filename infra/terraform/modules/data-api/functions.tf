# Where people's functions run: containers that do nothing else and hold
# nothing but the code itself. Only the database API can reach them, and what
# runs in them has no network of its own.

# What the two show each other. Made here and never kept in Terraform's state.
ephemeral "random_password" "runner" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "runner" {
  count                   = local.functions
  name                    = "${var.name}/runner"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "runner" {
  count                    = local.functions
  secret_id                = aws_secretsmanager_secret.runner[0].id
  secret_string_wo         = ephemeral.random_password.runner.result
  secret_string_wo_version = 1
}

resource "aws_service_discovery_private_dns_namespace" "runner" {
  count = local.functions
  name  = local.runner_zone
  vpc   = var.vpc_id
}

resource "aws_service_discovery_service" "runner" {
  count = local.functions
  name  = "runner"

  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.runner[0].id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

resource "aws_security_group" "runner" {
  count       = local.functions
  name        = "${var.name}-runner"
  description = "Only the database API"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = local.runner_port
    to_port         = local.runner_port
    protocol        = "tcp"
    security_groups = [aws_security_group.tasks.id]
  }

  # To fetch its image and write its log. No database answers here.
  egress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_ecs_task_definition" "runner" {
  count                    = local.functions
  family                   = "${var.name}-runner"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 2048
  execution_role_arn       = aws_iam_role.execution.arn

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  container_definitions = jsonencode([{
    name         = "runner"
    image        = "${aws_ecr_repository.this.repository_url}:${var.runner_image_tag}"
    essential    = true
    portMappings = [{ containerPort = local.runner_port, protocol = "tcp" }]
    # A sandbox that ends must not stay behind.
    linuxParameters = { initProcessEnabled = true }
    secrets         = [{ name = "RUNNER_TOKEN", valueFrom = aws_secretsmanager_secret.runner[0].arn }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this.name
        awslogs-region        = data.aws_region.current.region
        awslogs-stream-prefix = "runner"
      }
    }
  }])

  depends_on = [aws_secretsmanager_secret_version.runner]
}

resource "aws_ecs_service" "runner" {
  count                              = local.functions
  name                               = "${var.name}-runner"
  cluster                            = var.cluster_id
  task_definition                    = aws_ecs_task_definition.runner[0].arn
  desired_count                      = var.runner_tasks
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [aws_security_group.runner[0].id]
    assign_public_ip = true
  }

  service_registries {
    registry_arn = aws_service_discovery_service.runner[0].arn
  }
}
