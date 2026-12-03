#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [[ ${1:-} == --help && $# == 1 ]]; then
  printf 'Usage: %s\n' "$0"
  printf '%s\n' 'Build and deploy this checkout to the website in the existing Terraform state.'
  printf '%s\n' 'AWS_PROFILE selects AWS credentials. TERRAFORM_BIN selects the Terraform executable.'
  exit 0
fi
[[ $# == 0 ]] || fail "Usage: $0 [--help]"

repo_root=$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$repo_root"

tf_dir=infra/site
terraform_bin=${TERRAFORM_BIN:-terraform}
region=us-west-2
for tool in aws docker git node npm "$terraform_bin"; do
  command -v "$tool" >/dev/null || fail "Required executable is unavailable: $tool"
done

account=$(aws sts get-caller-identity --region "$region" --query Account --output text)
[[ $account =~ ^[0-9]{12}$ ]] || fail 'AWS STS did not return an account ID.'

"$terraform_bin" -chdir="$tf_dir" init -input=false
if ! repository=$("$terraform_bin" -chdir="$tf_dir" output -raw application_repository); then
  fail 'The selected Terraform state has no application registry output. See the first deployment steps in infra/site/README.md.'
fi
[[ $repository == */* ]] || fail 'The selected Terraform state has no application registry output. See the first deployment steps in infra/site/README.md.'
registry=${repository%%/*}
[[ $registry == "$account.dkr.ecr.$region.amazonaws.com" ]] ||
  fail "AWS credentials are for account $account, but Terraform uses registry $registry. Select the deployment's AWS profile."

revision=$(git rev-parse --short HEAD)
image_tag="site-$revision-$(date -u +%Y%m%dT%H%M%SZ)-$$"
base_image="net-analyzer-worker:$image_tag"
image="$repository:$image_tag"

printf 'Building website and application image %s\n' "$image_tag"
npm --prefix web ci
npm --prefix web run build
docker build --platform linux/amd64 -f worker/Dockerfile -t "$base_image" .
docker build --platform linux/amd64 --build-arg "WORKER_IMAGE=$base_image" -t "$image" "$tf_dir"

aws ecr get-login-password --region "$region" |
  docker login --username AWS --password-stdin "$registry"
docker push "$image"

"$terraform_bin" -chdir="$tf_dir" apply -var="image_tag=$image_tag"
url=$("$terraform_bin" -chdir="$tf_dir" output -raw website_url)
printf 'Website: %s\nImage tag: %s\n' "$url" "$image_tag"
