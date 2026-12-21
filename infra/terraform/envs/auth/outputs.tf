output "repository_url" {
  value = module.service.repository_url
}

output "certificate_record" {
  value = module.service.certificate_record
}

# Every app's address, and the one shared sign-ins and the dashboard use.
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
    MULTIVRS_DATA_API_URL = "https://${var.data_api_domain}"
  }
}

output "data_api_repository_url" {
  value = module.data_api.repository_url
}

output "data_api_certificate_record" {
  value = module.data_api.certificate_record
}
