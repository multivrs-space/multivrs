variable "domain" {
  type    = string
  default = "auth.multivrs.space"
}

variable "image_tag" {
  description = "Tag of the Auth image pushed to its repository."
  type        = string
}

variable "email_from" {
  type    = string
  default = "Multivrs Auth <auth@multivrs.space>"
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

variable "data_api_image_tag" {
  description = "Tag of the database API's image. Null until it's time to run it."
  type        = string
  default     = null
}

variable "dashboard_url" {
  type    = string
  default = "https://multivrs.space"
}
