variable "name" {
  description = "Name prefix for this disposable capture gate."
  type        = string
  default     = "net-analyzer-capture-gate"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,28}[a-z0-9]$", var.name))
    error_message = "Use 2 to 30 lowercase alphanumeric characters or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "image_tag" {
  description = "Unique immutable ECR tag for the capture-gate image."
  type        = string
  default     = "gate"

  validation {
    condition     = can(regex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$", var.image_tag))
    error_message = "Use a valid container image tag of at most 128 characters."
  }
}
