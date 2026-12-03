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

Use Terraform 1.7+, Node.js 22.12+ or a newer supported release, Docker, and AWS CLI v2. Sign in to the account that owns the site and run from the checkout with its Terraform state.

```sh
./infra/site/deploy.sh
```

The script builds the current checkout, including local source edits, and pushes the backend to the existing private ECR registry with a new immutable tag. Terraform shows the plan and asks for confirmation before applying it. The script prints the website URL and image tag after apply. The ECS task definitions use the ECR digest for that tag.

Set `AWS_PROFILE` to select a named profile. If Terraform is outside `PATH`, set `TERRAFORM_BIN` to its executable path. Keep the printed image tag for subsequent manual Terraform plans.

Set `budget_email` and `monthly_budget_usd` to enable the optional account-level budget notification. Set `live_runs_enabled=false` to pause new work while visitors can still use the demo. The queue age and DLQ alarms and controller and worker log groups are in CloudWatch.

### First deployment

For a new environment, create the registry once and then run the script. For an existing environment, use its original Terraform state.

```sh
terraform -chdir=infra/site init
terraform -chdir=infra/site apply -target=aws_ecr_repository.application -var='image_tag=bootstrap'
./infra/site/deploy.sh
```

## Verify the live path

Open the Terraform `website_url`, switch to **Live runs**, and select **Run comparison**. Both runs should move through the queue and show completed results. To check the same path over HTTP, use `curl` and `jq`.

```sh
url=$(terraform -chdir=infra/site output -raw website_url)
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
