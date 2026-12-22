output "repository_url" {
  value = module.service.repository_url
}

output "certificate_record" {
  value = module.service.certificate_record
}

# For the DNS of the domain customers' apps live on.
output "app_dns_records" {
  value = {
    certificate = module.service.more_certificate_records[var.app_domain]
    addresses = {
      (var.app_domain)      = module.service.address
      "*.${var.app_domain}" = module.service.address
    }
  }
}

# Every app's first address, and the one shared sign-ins and the dashboard use.
output "dns_records" {
  value = {
    (var.domain)          = module.service.address
    "*.${var.domain}"     = module.service.address
    (var.data_api_domain) = module.service.address
  }
}

# The dashboard's variables. Its token is AUTH_ADMIN_TOKEN in the
# multivrs-auth/service secret.
output "dashboard_environment" {
  value = {
    MULTIVRS_AUTH_API_URL = "https://${var.domain}"
    MULTIVRS_DATA_API_URL = "https://${var.data_app_domain_ready ? var.data_app_domain : var.data_api_domain}"
  }
}

output "data_api_repository_url" {
  value = module.data_api.repository_url
}

# For the DNS of the domain customers use.
output "data_app_dns_records" {
  value = {
    certificate = module.data_api.more_certificate_records[var.data_app_domain]
    address     = module.service.address
  }
}

output "data_api_certificate_record" {
  value = module.data_api.certificate_record
}

output "smtp_repository_url" {
  value = module.smtp.repository_url
}

# The A record for the SMTP server's name. Null until it runs.
output "smtp_address" {
  value = module.smtp.address
}
