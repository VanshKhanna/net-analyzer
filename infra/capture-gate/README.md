# Fargate capture gate

This Terraform root creates a disposable 1 vCPU, 2 GiB Linux Fargate task in `us-west-2`, a private ECR repository, and private S3 target buckets in `us-east-1` and `ap-northeast-1`. The worker has a dedicated VPC, no inbound security group rules, and outbound TCP 443. The task runs the repository's capture and analysis code against 4 KB and 25 MB objects in each target region.

## Run end to end

Use Terraform, Docker, AWS CLI v2, and `jq` from the repository root. Select your AWS account through your usual AWS CLI profile. Use a fresh image tag for each build because the ECR repository uses immutable tags.

```sh
tf=infra/capture-gate
export TF_VAR_image_tag="gate-$(date +%s)"
terraform -chdir="$tf" init
terraform -chdir="$tf" apply

base="net-analyzer-worker:$TF_VAR_image_tag"
docker build --platform linux/amd64 -f worker/Dockerfile -t "$base" .

region=$(terraform -chdir="$tf" output -raw region)
repo=$(terraform -chdir="$tf" output -raw worker_repository)
image=$(terraform -chdir="$tf" output -raw worker_image)
aws ecr get-login-password --region "$region" |
  docker login --username AWS --password-stdin "${repo%%/*}"
docker build --platform linux/amd64 --build-arg "WORKER_IMAGE=$base" -t "$image" "$tf"
docker push "$image"

cluster=$(terraform -chdir="$tf" output -raw cluster)
launch=$(aws ecs run-task --region "$region" --cluster "$cluster" \
  --launch-type FARGATE --platform-version 1.4.0 \
  --task-definition "$(terraform -chdir="$tf" output -raw task_definition)" \
  --network-configuration "$(terraform -chdir="$tf" output -json network_configuration)")
task=$(printf '%s' "$launch" | jq -er '.tasks[0].taskArn // error(.failures | tostring)')
aws ecs wait tasks-stopped --region "$region" --cluster "$cluster" --tasks "$task"
aws ecs describe-tasks --region "$region" --cluster "$cluster" --tasks "$task" \
  --query 'tasks[0].{reason:stoppedReason,container:containers[0].{reason:reason,exitCode:exitCode}}'
aws logs get-log-events --region "$region" \
  --log-group-name "$(terraform -chdir="$tf" output -raw log_group)" \
  --log-stream-name "ecs/worker/${task##*/}" --start-from-head \
  --query 'events[].message' --output json | jq -r '.[]'
```

Expect exit code `0`, four passing target records, and `"captureGatePassed": true`. The gate checks the HTTP status and byte count, TCP handshake and response coverage, and zero kernel drops. Logs contain only the measurements. Signed URLs and packet captures stay on the task's temporary storage.

Delete the isolated test environment after the task stops. Destroy also removes the generated target objects and gate images.

```sh
terraform -chdir="$tf" destroy
```
