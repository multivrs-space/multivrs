locals {
  servers = [
    for key, server in module.postgres : {
      id                   = "${local.location}-${local.server_keys[key]}"
      location             = local.location
      version              = trimprefix(key, "free-")
      host                 = "${local.location}-${local.server_keys[key]}.${var.public_domain}"
      adminHost            = server.address
      port                 = server.port
      adminUser            = server.admin_username
      adminSecretArn       = server.admin_secret_arn
      logGroup             = server.log_group_name
      backupTaskDefinition = module.jobs.backup_task_families[local.server_keys[key]]
    }
  ]
}

# Everything the dashboard needs, by the environment variable it goes in.
# The DATABASES_AWS_* key is created by hand for the user named below.
output "dashboard_environment" {
  value = {
    DATABASES_AWS_REGION          = "us-east-1"
    DATABASES_BACKUP_BUCKET       = module.backups.bucket
    DATABASES_JOBS_CLUSTER        = module.jobs.cluster_arn
    DATABASES_JOBS_SUBNETS        = join(",", module.jobs.subnet_ids)
    DATABASES_JOBS_SECURITY_GROUP = module.jobs.security_group_id
    DATABASES_SERVERS             = jsonencode(local.servers)
  }
}

# A CNAME per server, for the DNS of the public domain. The same names on
# multivrs.space stay, for connection strings made before.
output "dns_records" {
  value = {
    for server in local.servers : replace(server.host, "/\\.multivrs\\.(app|space)$/", "") => server.adminHost
  }
}

output "dashboard_user" {
  value = module.dashboard.user_name
}

output "jobs_repository_url" {
  value = module.jobs.repository_url
}
