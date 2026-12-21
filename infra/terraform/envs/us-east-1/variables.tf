variable "postgres_versions" {
  description = "Postgres major versions customers can pick; each is its own server."
  type        = list(string)
  default     = ["17", "18"]
}

variable "free_postgres_version" {
  description = "Postgres version of the server for free databases. Null until there should be one."
  type        = string
  default     = null
}

variable "alert_email" {
  description = "Where backup failures and server alarms are emailed. Kept out of the repository in a .tfvars file."
  type        = string
  default     = null
}

variable "postgres_allowed_cidrs" {
  type    = list(string)
  default = ["0.0.0.0/0"]
}

variable "jobs_image_tag" {
  description = "Tag of the database jobs image pushed to the jobs repository."
  type        = string
}

variable "public_domain" {
  description = "Customers connect to <location>-pg<version>.<public_domain>, a CNAME to the server."
  type        = string
  default     = "db.multivrs.space"
}
