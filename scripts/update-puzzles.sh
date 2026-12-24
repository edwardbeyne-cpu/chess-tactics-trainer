#!/usr/bin/env bash
# Refreshes the drill puzzles in public/drills/ from the Lichess puzzle database.
# All the work happens on AWS; the database stays there, in the site bucket.
#
#   scripts/update-puzzles.sh            pick again from the database already on AWS
#   scripts/update-puzzles.sh --fetch    first get the newest database from Lichess (over 300 MB)
#
# Afterwards look at `git diff --stat`, run the tests and deploy.
set -euo pipefail
cd "$(dirname "$0")/.."

die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
setting() { sed -n "s/^$1=//p" "${DEPLOY_ENV_FILE:-infra/aws/.env}" 2>/dev/null | tr -d '"\r'; }

[ $# -eq 0 ] || [ "$*" = --fetch ] || die "the only option is --fetch."
EXPECTED=${EXPECTED_AWS_ACCOUNT_ID:-$(setting EXPECTED_AWS_ACCOUNT_ID)}
export AWS_PROFILE=${AWS_PROFILE:-$(setting AWS_PROFILE)} AWS_REGION=us-east-2 AWS_DEFAULT_REGION=us-east-2 AWS_PAGER=
SITE_STACK=${STACK_NAME:-chess-trainer}
STACK=$SITE_STACK-puzzles
[[ $EXPECTED =~ ^[0-9]{12}$ ]] || die "set EXPECTED_AWS_ACCOUNT_ID in infra/aws/.env first (see infra/aws/README.md)."
[ "$(aws sts get-caller-identity --query Account --output text)" = "$EXPECTED" ] || die "this sign-in belongs to a different AWS account."

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
BUCKET=$(aws cloudformation describe-stacks --stack-name "$SITE_STACK" --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue | [0]" --output text)

cp infra/aws/puzzles/*.mjs "$WORK/"
KEY=lambda/puzzles-$(cat "$WORK"/*.mjs | shasum -a 256 | cut -c1-16).zip
(cd "$WORK" && zip -qX puzzles.zip ./*.mjs)
aws s3 cp "$WORK/puzzles.zip" "s3://$BUCKET/$KEY" --only-show-errors
aws cloudformation deploy --stack-name "$STACK" --template-file infra/aws/puzzles.template.yaml --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset --tags app=chess-trainer --parameter-overrides "BucketName=$BUCKET" "CodeKey=$KEY"

run() { # one step, which may take minutes
  echo "Step: $1"
  local failed
  # One attempt: a retry would start a second download next to the first.
  failed=$(AWS_MAX_ATTEMPTS=1 aws lambda invoke --function-name "$STACK" --cli-binary-format raw-in-base64-out --cli-read-timeout 900 \
    --payload "{\"step\":\"$1\"}" --query FunctionError --output text "$WORK/answer.json")
  cat "$WORK/answer.json"; echo
  [ "$failed" = None ] || die "step $1 failed."
}
if [ "${1:-}" = --fetch ]; then
  # Lichess sends it slowly: this can take half an hour. Ctrl-C is safe, the next run goes on from there.
  run fetch
  while grep -q '"more":true' "$WORK/answer.json"; do run fetch; done
fi
run select

mkdir -p public/drills
aws s3 sync "s3://$BUCKET/puzzles/drills/" public/drills/ --delete --exact-timestamps --only-show-errors
echo "Done: $(find public/drills -name '*.json' | wc -l | tr -d ' ') files in public/drills/"
