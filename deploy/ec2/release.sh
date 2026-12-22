#!/usr/bin/env bash
set -euo pipefail
: "${GITHUB_SHA:?}" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}" "${EC2_INSTANCE:?}" "${ECR_URI:?}" "${SSM_DOCUMENT:?}"
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
[[ $ECR_URI =~ ^[0-9]{12}\.dkr\.ecr\.ap-south-1\.amazonaws\.com/[a-z0-9_-]+$ ]]
registry=${ECR_URI%%/*}
tag=$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
docker build --pull -t "$ECR_URI:$tag" server
docker push "$ECR_URI:$tag"
digest=$(aws ecr describe-images --repository-name "${ECR_URI#*/}" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
# Do not let an older run overtake a newer main commit.
head=$(gh api repos/rajatrsrivastav/polyops/commits/main --jq .sha)
if [[ $head != "$GITHUB_SHA" ]]; then
  echo 'Superseded by a newer main commit'
  exit 0
fi
command_id=$(aws ssm send-command --document-name "$SSM_DOCUMENT" --instance-ids "$EC2_INSTANCE" \
  --parameters "digest=$digest,revision=$GITHUB_SHA" --timeout-seconds 180 \
  --query Command.CommandId --output text)
for _ in {1..120}; do
  sleep 5
  state=$(aws ssm get-command-invocation --command-id "$command_id" --instance-id "$EC2_INSTANCE" \
    --query Status --output text 2>&1) || {
      if [[ $state == *InvocationDoesNotExist* ]]; then continue; fi
      echo "Unable to check SSM command $command_id" >&2
      exit 1
    }
  case "$state" in
    Success) break ;;
    Pending|InProgress|Delayed) continue ;;
    *) echo "SSM release $command_id ended in $state" >&2; exit 1 ;;
  esac
done
[[ $state == Success ]]
url=https://polyops-api.rajatsrivastav.dev
for endpoint in health ready; do
  curl -fsS --max-time 10 --retry 8 --retry-all-errors --retry-delay 5 "$url/$endpoint" | jq -e '.ok == true' >/dev/null
done
echo "Verified $url" >> "$GITHUB_STEP_SUMMARY"
