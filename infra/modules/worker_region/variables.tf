variable "name" {
  description = "Name for the regional ECS, IAM, and network resources."
  type        = string
}

variable "image" {
  description = "ECR image URI with a tag or digest. The image entrypoint runs the workload."
  type        = string
}

variable "image_repository_arn" {
  description = "ECR repository the task execution role may pull from."
  type        = string
}

variable "environment" {
  description = "Non-secret environment variables supplied to the task."
  type        = map(string)
  default     = {}
}

variable "task_policy" {
  description = "IAM policy JSON for the worker application role."
  type        = string
}

variable "entry_point" {
  description = "Optional entry point for the worker container."
  type        = list(string)
  default     = null
}

variable "stop_timeout" {
  description = "Optional task stop timeout in seconds."
  type        = number
  default     = null
}
