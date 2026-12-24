#!/usr/bin/env bash
# Puts the site on AWS. Runbook: infra/aws/README.md
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat <<'TEXT'
Usage: scripts/deploy-aws.sh <command> [options]

  deploy               build, update the stack, upload, test
  rollback [release]   put the previous upload (or a named one) back
  releases             list the uploads
  certificate          request the certificate for the domain, and wait for it

  --dry-run            show what would happen; never contacts AWS
  --no-build           deploy: upload the export that is already in out/

Settings, from the environment or infra/aws/.env:
  EXPECTED_AWS_ACCOUNT_ID  required; any other account is refused
  AWS_PROFILE              which AWS sign-in to use
  ALERT_EMAIL              budget alerts; needed for the first deploy only
  DOMAIN_STAGE             on = answer for the domain, off = only the cloudfront.net
                           address; stays as it is when not given
  SYNC_ENTRY               sync handler to install (a file, or a folder with
                           lambda, index or handler). Default: server/sync.
                           keep = leave the installed one alone
  STACK_NAME               default: chess-trainer
TEXT
}

say() { printf '\n%s\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

COMMAND=${1:-}
[ $# -gt 0 ] && shift
DRY_RUN=0 BUILD=1 WANTED=
for arg in "$@"; do
  case $arg in
    --dry-run) DRY_RUN=1 ;;
    --no-build) BUILD=0 ;;
    -*) usage; die "unknown option $arg" ;;
    *) WANTED=$arg ;;
  esac
done

# Read as plain text rather than run as a script. What is already set wins.
ENV_FILE=${DEPLOY_ENV_FILE:-infra/aws/.env} # the tests name another one
if [ -f "$ENV_FILE" ]; then
  while IFS='=' read -r name value || [ -n "$name" ]; do
    value=${value%$'\r'} value=${value#\"} value=${value%\"}
    case $name in
      EXPECTED_AWS_ACCOUNT_ID|AWS_PROFILE|ALERT_EMAIL|DOMAIN_STAGE|SYNC_ENTRY|STACK_NAME)
        if [ -z "${!name:-}" ] && [ -n "$value" ]; then export "$name=$value"; fi ;;
    esac
  done < "$ENV_FILE"
fi

STACK=${STACK_NAME:-chess-trainer}
OUT=${OUT_DIR:-out}
DOMAIN=chesstacticstrainer.com
TEMPLATE=infra/aws/site.template.yaml
SYNC_ENTRY=${SYNC_ENTRY:-server/sync}
export AWS_REGION=us-east-2 AWS_DEFAULT_REGION=us-east-2 AWS_PAGER=
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# ── AWS, safely ──────────────────────────────────────────────────────────────

# The first thing every command does. Nothing else talks to AWS before it.
check_account() {
  [ $DRY_RUN = 1 ] && return
  command -v aws >/dev/null || die "the AWS command line (aws) is not installed."
  local expected=${EXPECTED_AWS_ACCOUNT_ID:-} actual
  [[ $expected =~ ^[0-9]{12}$ ]] || die "set EXPECTED_AWS_ACCOUNT_ID to the 12 digits of the account for this app."
  actual=$(aws sts get-caller-identity --query Account --output text) || die "not signed in to AWS. Try: aws login --profile ${AWS_PROFILE:-chess-trainer}"
  [ "$actual" = "$expected" ] || die "this sign-in belongs to a different AWS account than EXPECTED_AWS_ACCOUNT_ID. Nothing was touched."
}

# Anything that changes AWS goes through here, so a dry run cannot.
change() {
  if [ $DRY_RUN = 1 ]; then
    printf '  aws'
    local a
    for a in "$@"; do
      case $a in AlertEmail=*) a='AlertEmail=(hidden)' ;; esac
      printf ' %q' "$a"
    done
    printf '\n'
  else
    aws "$@" </dev/null
  fi
}

stack_exists() { aws cloudformation describe-stacks --stack-name "$STACK" >/dev/null 2>&1; }

output() {
  if [ $DRY_RUN = 1 ]; then echo "<$1>"; return; fi
  local value
  value=$(aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text)
  if [ -z "$value" ] || [ "$value" = None ]; then die "stack $STACK has no $1. Has it been deployed?"; fi
  echo "$value"
}

find_site() {
  BUCKET=$(output BucketName)
  DISTRIBUTION=$(output DistributionId)
  ADDRESS=$(output DistributionDomain)
}

# ── Releases ─────────────────────────────────────────────────────────────────
#
# Every upload goes to releases/<name>/ first and is then copied to live/. A
# rollback is the same copy from an older release, so it is proven on every deploy.

# releases/live.txt: the live release and the one before it. While files are being
# copied to live/ a second line names the release they come from, so that a copy
# that broke off is not mistaken for a finished one.
LIVE='' PREVIOUS='' UNFINISHED=''
read_live() {
  { read -r LIVE PREVIOUS; read -r UNFINISHED; } <<< "$(aws s3 cp "s3://$BUCKET/releases/live.txt" - 2>/dev/null || true)" || true
}
write_live() {
  printf '%s %s\n%s\n' "$1" "$2" "$3" > "$WORK/live.txt"
  change s3 cp "$WORK/live.txt" "s3://$BUCKET/releases/live.txt" --content-type text/plain --only-show-errors
}

upload_release() {
  local release=$1 pattern kind type cache filters
  say "Uploading $release"
  while IFS=$'\t' read -r pattern kind type cache; do
    if [ "$kind" = hashed ]; then filters=(--exclude '*' --include "_next/static/$pattern")
    else filters=(--exclude '*' --include "$pattern" --exclude '_next/static/*'); fi
    change s3 cp "$OUT/" "s3://$BUCKET/releases/$release/" --recursive "${filters[@]}" \
      --content-type "$type" --cache-control "$cache" --only-show-errors
  done < "$WORK/plan"
  if [ $DRY_RUN = 0 ]; then
    local expected actual
    expected=$(find "$OUT" -type f ! -name '.*' | wc -l | tr -d ' ')
    actual=$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "releases/$release/" --query 'Contents[].Key' --output text | tr '\t' '\n' | grep -c . || true)
    [ "$expected" = "$actual" ] || die "only $actual of $expected files arrived. The live site was not changed; run the deploy again."
  fi
  # Tells a rollback that nothing is missing. Next to the folder, or it would be copied to live/.
  echo "$release" > "$WORK/complete"
  change s3 cp "$WORK/complete" "s3://$BUCKET/releases/$release.complete" --content-type text/plain --only-show-errors
}

make_live() {
  local release=$1 from="s3://$BUCKET/releases/$1" to="s3://$BUCKET/live" previous
  say "Making $release live"
  if [ $DRY_RUN = 0 ]; then read_live; fi
  if [ "$LIVE" = "$release" ]; then previous=$PREVIOUS; else previous=$LIVE; fi
  # If this breaks off, the next rollback goes to the first name written here: the
  # version a deploy was replacing, or the one a rollback was putting back.
  if [ "$COMMAND" = rollback ]; then write_live "$release" "$previous" "$release"
  else write_live "$LIVE" "$PREVIOUS" "$release"; fi
  # Scripts first and never deleted: pages that are open now still ask for the old ones.
  change s3 cp "$from/_next/static/" "$to/_next/static/" --recursive --only-show-errors
  # cp, not sync: two builds of a page can have the same size, and sync would skip it.
  change s3 cp "$from/" "$to/" --recursive --exclude '_next/static/*' --only-show-errors
  # With sizes equal by now, this only removes pages the release does not have.
  change s3 sync "$from/" "$to/" --delete --size-only --exclude '_next/static/*' --only-show-errors
  write_live "$release" "$previous" ''
  if [ $DRY_RUN = 1 ]; then
    change cloudfront create-invalidation --distribution-id "$DISTRIBUTION" --paths '/*'
  else
    local id
    id=$(aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION" --paths '/*' --query Invalidation.Id --output text)
    aws cloudfront wait invalidation-completed --distribution-id "$DISTRIBUTION" --id "$id"
  fi
}

smoke_test() {
  local address=${SMOKE_ADDRESS:-https://$ADDRESS}
  say "Testing $address"
  if [ $DRY_RUN = 1 ]; then echo "  node infra/aws/smoke-test.mjs $address"; return; fi
  node infra/aws/smoke-test.mjs "$address" || die "the site is live but a test failed. To go back: scripts/deploy-aws.sh rollback"
}

# ── Stack ────────────────────────────────────────────────────────────────────

deploy_stack() {
  local params=() words=(cloudformation deploy --stack-name "$STACK" --template-file "$TEMPLATE"
    --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset --tags app=chess-trainer)
  # Whatever is not named here keeps its current value.
  if [ -n "${ALERT_EMAIL:-}" ]; then params+=("AlertEmail=$ALERT_EMAIL"); fi
  if [ "${DOMAIN_STAGE:-}" = off ]; then params+=("CertificateArn="); fi
  if [ "${DOMAIN_STAGE:-}" = on ]; then params+=("CertificateArn=$CERTIFICATE"); fi
  if [ -n "${SYNC_KEY:-}" ]; then params+=("SyncCodeKey=$SYNC_KEY"); fi
  if [ ${#params[@]} -gt 0 ]; then words+=(--parameter-overrides "${params[@]}"); fi
  change "${words[@]}"
}

# ── Certificate ──────────────────────────────────────────────────────────────
#
# The one thing outside the project's Region: CloudFront only takes certificates
# from us-east-1. AWS renews it by itself as long as its DNS records stay.

find_certificate() { # by status
  local arn
  arn=$(aws acm list-certificates --region us-east-1 --certificate-statuses "$1" --query "CertificateSummaryList[?DomainName=='$DOMAIN'].CertificateArn | [0]" --output text)
  if [ "$arn" != None ]; then echo "$arn"; fi
}

certificate() {
  check_account
  local request=(acm request-certificate --region us-east-1 --domain-name "$DOMAIN" --subject-alternative-names "www.$DOMAIN"
    --validation-method DNS --idempotency-token chesstrainer --tags Key=app,Value=chess-trainer)
  if [ $DRY_RUN = 1 ]; then change "${request[@]}"; return; fi

  local arn records=''
  if [ -n "$(find_certificate ISSUED)" ]; then say "The certificate is ready."; return; fi
  arn=$(find_certificate PENDING_VALIDATION)
  if [ -z "$arn" ]; then arn=$(change "${request[@]}" --query CertificateArn --output text); fi
  # The records appear a few seconds after the request.
  until [ "$(grep -c acm-validations <<< "$records")" -ge 2 ]; do
    if [ -n "$records" ]; then sleep 5; fi
    records=$(aws acm describe-certificate --region us-east-1 --certificate-arn "$arn" --query 'Certificate.DomainValidationOptions[].ResourceRecord.[Name,Type,Value]' --output text)
    records=${records:-none}
  done
  say "Add these two records at Namecheap (see the runbook for how to shorten the names):"
  printf '%s\n' "$records"
  say "Waiting until AWS has seen them. Ctrl-C is safe: run this again to look."
  aws acm wait certificate-validated --region us-east-1 --certificate-arn "$arn" || die "AWS has not seen the records yet. Check them and run this again."
  say "The certificate is ready."
}

# One file with everything in it, except the AWS SDK that Lambda provides.
package_sync() {
  local entry=$SYNC_ENTRY name
  if [ -d "$entry" ]; then
    for name in lambda.ts index.ts index.mjs index.js handler.ts handler.mjs handler.js; do
      if [ -f "$entry/$name" ]; then entry=$entry/$name; break; fi
    done
  fi
  [ -f "$entry" ] || die "SYNC_ENTRY=$SYNC_ENTRY is not a file, or a folder with lambda, index or handler in it."
  say "Packaging $entry"
  node infra/aws/bundle-sync.mjs "$entry" "$WORK/index.mjs" || die "the sync handler could not be packaged."
  SYNC_KEY=lambda/$(shasum -a 256 "$WORK/index.mjs" | cut -c1-16).zip
  # A fixed date, so the same code always gives the same zip.
  touch -t 202001010000 "$WORK/index.mjs"
  (cd "$WORK" && zip -qX sync.zip index.mjs)
}

# ── Commands ─────────────────────────────────────────────────────────────────

deploy() {
  case ${DOMAIN_STAGE:-off} in off|on) ;; *) die "DOMAIN_STAGE must be on or off." ;; esac
  check_account
  CERTIFICATE='<certificate>'
  if [ "${DOMAIN_STAGE:-}" = on ] && [ $DRY_RUN = 0 ]; then
    CERTIFICATE=$(find_certificate ISSUED)
    [ -n "$CERTIFICATE" ] || die "there is no certificate for $DOMAIN yet. First run: scripts/deploy-aws.sh certificate"
  fi
  local fresh=0
  if [ $DRY_RUN = 0 ] && ! stack_exists; then
    fresh=1
    [ -n "${ALERT_EMAIL:-}" ] || die "set ALERT_EMAIL for the first deploy, so the budget can warn you."
  fi

  if [ $BUILD = 1 ]; then
    say "Checking and building"
    npm test
    npx --no-install next build
    # Every page in a real browser, under the headers it is about to get.
    if [ -x "${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}" ]; then npm run check:site
    else echo "Chrome was not found, so the browser checks are skipped."; fi
  fi
  [ -f "$OUT/index.html" ] || die "there is no export in $OUT/. Run without --no-build."
  node infra/aws/upload-plan.mjs "$OUT" > "$WORK/plan" || die "see above."
  if [ "$SYNC_ENTRY" != keep ]; then package_sync; fi

  say "Updating the stack $STACK (the first time takes about ten minutes)"
  change cloudformation validate-template --template-body "file://$TEMPLATE" --query Description --output text
  local key=${SYNC_KEY:-}
  # The very first time there is no bucket yet to put the sync code in.
  if [ $fresh = 1 ]; then SYNC_KEY='' deploy_stack; fi
  if [ -n "$key" ]; then
    BUCKET=$(output BucketName)
    change s3 cp "$WORK/sync.zip" "s3://$BUCKET/$key" --only-show-errors
  fi
  if [ $fresh = 0 ] || [ -n "$key" ]; then deploy_stack; fi

  find_site
  local release
  release=$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)
  if [ -n "$(git status --porcelain)" ]; then release=$release-edited; fi
  upload_release "$release"
  make_live "$release"
  smoke_test

  say "Done. The site is at https://$ADDRESS"
  if [ "${DOMAIN_STAGE:-}" = on ]; then echo "DNS for $DOMAIN and www must point to $ADDRESS"; fi
}

rollback() {
  check_account
  find_site
  local release=$WANTED
  if [ -z "$release" ]; then
    if [ $DRY_RUN = 1 ]; then release='<previous>'; else
      read_live
      if [ -n "$UNFINISHED" ]; then release=$LIVE; else release=$PREVIOUS; fi
    fi
  fi
  [ -n "$release" ] || die "there is no earlier upload. See: scripts/deploy-aws.sh releases"
  if [ $DRY_RUN = 0 ]; then
    aws s3api head-object --bucket "$BUCKET" --key "releases/$release.complete" >/dev/null 2>&1 || die "there is no complete upload called $release."
  fi
  make_live "$release"
  smoke_test
  say "Done. $release is live at https://$ADDRESS"
}

releases() {
  [ $DRY_RUN = 0 ] || die "releases only reads; it has no dry run."
  check_account
  BUCKET=$(output BucketName)
  local list name note
  read_live
  list=$(aws s3 ls "s3://$BUCKET/releases/")
  awk '$1 == "PRE" { sub("/", "", $2); print $2 }' <<< "$list" | while read -r name; do
    note=''
    if [[ $list != *" $name.complete"* ]]; then note='  (incomplete upload)'
    elif [ -n "$UNFINISHED" ]; then
      if [ "$name" = "$UNFINISHED" ]; then note='  (only partly live)'
      elif [ "$name" = "$LIVE" ]; then note='  (last good one; rollback puts it back)'; fi
    elif [ "$name" = "$LIVE" ]; then note='  (live)'
    elif [ "$name" = "$PREVIOUS" ]; then note='  (previous)'; fi
    echo "$name$note"
  done
}

case $COMMAND in
  deploy) deploy ;;
  rollback) rollback ;;
  releases) releases ;;
  certificate) certificate ;;
  help|-h|--help|'') usage ;;
  *) usage; die "unknown command $COMMAND" ;;
esac
