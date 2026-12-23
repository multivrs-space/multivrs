variable "domain" {
  type    = string
  default = "auth.multivrs.space"
}

variable "app_domain" {
  description = "Where customers' apps live: <app>.<app_domain>. `domain` keeps the admin API, shared sign-ins and apps set up before."
  type        = string
  default     = "auth.multivrs.app"
}

variable "app_domain_ready" {
  description = "Give apps their address there. Only once its certificate is issued and its DNS records work; `scripts/auth-aws.sh move` checks and sets it."
  type        = bool
  default     = false
}

variable "shared_domain" {
  description = "Where Google and GitHub send people back to for apps using our keys. Null for `domain`. Only once both know the new address; `scripts/auth-aws.sh providers` sets it."
  type        = string
  default     = null
}

variable "image_tag" {
  description = "Tag of the Auth image pushed to its repository."
  type        = string
}

variable "email_from" {
  description = "Who codes come from when an app has no sender of its own. `scripts/auth-aws.sh sender` moves it to the customers' domain."
  type        = string
  default     = "Multivrs Auth <auth@multivrs.space>"
}

variable "alert_email" {
  description = "Where alarms are emailed. Kept out of the repository in a .tfvars file."
  type        = string
  default     = null
}

variable "tasks" {
  description = "1 while building; 2 before real users depend on it."
  type        = number
  default     = 1
}

variable "database_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "database_standby" {
  description = "A second copy that takes over if the first fails. Turn on before real users depend on it."
  type        = bool
  default     = false
}

variable "data_api_domain" {
  type    = string
  default = "data.multivrs.space"
}

variable "data_app_domain" {
  description = "The database API's address for customers. `data_api_domain` keeps answering for apps set up with it."
  type        = string
  default     = "data.multivrs.app"
}

variable "data_app_domain_ready" {
  description = "Answer there. Only once its certificate is issued and its DNS records work; `scripts/auth-aws.sh databases` checks and sets it."
  type        = bool
  default     = false
}

variable "data_api_image_tag" {
  description = "Tag of the database API's image. Null until it's time to run it."
  type        = string
  default     = null
}

variable "functions_image_tag" {
  description = "Tag of the image that runs databases' functions. Null until `scripts/auth-aws.sh functions`."
  type        = string
  default     = null
}

variable "smtp_domain" {
  description = "The SMTP server's name for customers."
  type        = string
  default     = "smtp.multivrs.app"
}

variable "smtp_image_tag" {
  description = "Tag of the SMTP server's image. Null until it's time to run it."
  type        = string
  default     = null
}

variable "dashboard_url" {
  type    = string
  default = "https://multivrs.space"
}
