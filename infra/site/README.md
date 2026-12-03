# Net Analyzer website

This Terraform root deploys the website and live preset measurements in `us-west-2`.

```text
Browser -> CloudFront + WAF -> private S3 frontend
                            -> /api/* -> private ALB -> controller
                                                        | DynamoDB run state
                                                        v
                                                   SQS FIFO + DLQ
                                                        |
                                                        v
                                            Fargate worker in its own VPC
                                                        |
                                               private S3 run artifacts
```

The frontend uses the same origin for `/api` and the static assets. One worker processes the queue serially. The controller reserves a DynamoDB slot before accepting a run, publishes pending jobs to SQS, and releases the slot when the worker finishes or the run expires. Results are available through the API for 24 hours. Raw captures and result files remain private in S3 and expire after three days.

## Deploy

Run from the repository root with Terraform 1.7+, Node.js 22.12+ or a newer supported release, Docker, AWS CLI v2, and credentials for the intended AWS account. Keep the image tag and the state under `infra/site` for future plans.

```sh
tf=infra/site
export TF_VAR_image_tag="site-$(git rev-parse --short HEAD)-$(date +%s)"
npm --prefix web ci
npm --prefix web run build
terraform -chdir="$tf" init

# Bootstrap the private registry on the first deployment.
terraform -chdir="$tf" apply -target=aws_ecr_repository.application
repo=$(terraform -chdir="$tf" output -raw application_repository)
base="net-analyzer-worker:$TF_VAR_image_tag"
image="$repo:$TF_VAR_image_tag"
docker build --platform linux/amd64 -f worker/Dockerfile -t "$base" .
docker build --platform linux/amd64 --build-arg "WORKER_IMAGE=$base" -t "$image" "$tf"
aws ecr get-login-password --region us-west-2 |
  docker login --username AWS --password-stdin "${repo%%/*}"
docker push "$image"

terraform -chdir="$tf" plan -out=site.tfplan
terraform -chdir="$tf" apply site.tfplan
terraform -chdir="$tf" output -raw website_url
```

To publish a new build, use a new `image_tag`, push the image, and run a full plan and apply. The ECS task definitions use the ECR digest for that tag. Set `budget_email` and `monthly_budget_usd` to enable the optional account-level budget notification. Set `live_runs_enabled=false` to pause new work while visitors can still use the demo. The queue age and DLQ alarms and controller and worker log groups are in CloudWatch.

## Verify the live path

Open the Terraform `website_url`, switch to **Live runs**, and select **Run comparison**. Both runs should move through the queue and show completed results. To check the same path over HTTP, use `curl` and `jq`.

```sh
url=$(terraform -chdir="$tf" output -raw website_url)
curl -fsS "$url/" >/dev/null
curl -fsS "$url/api/sources" | jq -e 'any(.[]; .id == "us-west-2")'
run=$(curl -fsS "$url/api/runs" -H 'Content-Type: application/json' \
  -d '{"sourceId":"us-west-2","target":{"kind":"preset","id":"us-east-1-small"}}' |
  jq -er '.runId')
for attempt in $(seq 1 90); do
  result=$(curl -fsS "$url/api/runs/$run") || break
  status=$(printf '%s' "$result" | jq -r '.status')
  if [ "$status" = done ] || [ "$status" = failed ]; then break; fi
  sleep 2
done
printf '%s\n' "$result" | jq -e '.status == "done" and .layers.application.status == 200'
```
