# Net Analyzer website

This Terraform root deploys the website and live preset measurements in `us-west-2`.

```text
Browser -> CloudFront gate + WAF -> private S3 frontend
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

Set `budget_email` and `monthly_budget_usd` to enable the optional account-level budget notification. Set `live_runs_enabled=false` to pause new live admissions. The queue age and DLQ alarms and controller and worker log groups are in CloudWatch.

### First deployment

For a new environment, create the registry once and then run the script. For an existing environment, use its original Terraform state.

```sh
terraform -chdir=infra/site init
terraform -chdir=infra/site apply -target=aws_ecr_repository.application -var='image_tag=bootstrap'
./infra/site/deploy.sh
```

## Manage reviewer access

The entire site requires HTTPS and a reviewer code. Each code is valid until you revoke it. A new deployment starts with an empty token store. Issue a code before sharing the website URL.

```sh
python3 infra/site/demo_token.py create --label 'Reviewer A'
python3 infra/site/demo_token.py list
python3 infra/site/demo_token.py revoke "$token_id"
```

The CLI uses Python 3 and AWS CLI v2. It reads `demo_token_store_arn` from the deployment's Terraform state. In a separate checkout, pass `--store-arn` before the subcommand. Use the operator's AWS profile. The operator needs `DescribeKeyValueStore`, `ListKeys`, `PutKey`, and `DeleteKey` in the `cloudfront-keyvaluestore` service for this store.

`create` displays the plaintext code once. Share it with the HTTPS URL and username `reviewer`. Keep the code out of URLs, logs, and the repository. `list` shows IDs and labels. Set `token_id` to the ID you want to revoke. Revocation can take a short time to propagate to CloudFront edge locations.

## Verify the live path

1. Issue two test codes. Open `website_url` in a private browser window and confirm that it asks for a username and password.
2. Enter `reviewer` and the first code, then select **Run comparison**. Check that the results complete. Repeat with the second code in a separate browser session.
3. Revoke the first code. After the update reaches CloudFront, confirm that the first code fails and the second still works. Check the homepage, an asset requested by the page, and `/api/sources`.

For a single API check, set `url` to the HTTPS Terraform output and run `curl -fsS --user reviewer "$url/api/sources"`. Curl prompts for the code.
