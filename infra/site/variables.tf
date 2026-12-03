variable "name" {
  description = "Name prefix for the website resources."
  type        = string
  default     = "net-analyzer-site"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,19}[a-z0-9]$", var.name))
    error_message = "Use 2 to 21 lowercase alphanumeric characters or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "image_tag" {
  description = "Immutable ECR tag of the built website backend image."
  type        = string
}

variable "live_runs_enabled" {
  description = "Allow new live measurements. Demo data remains available when this is false."
  type        = bool
  default     = true
}

variable "budget_email" {
  description = "Email address for the optional deployment budget alert."
  type        = string
  default     = null
}

variable "monthly_budget_usd" {
  description = "Monthly cost threshold used when a budget email is provided."
  type        = number
  default     = 100
}
