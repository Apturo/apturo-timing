#!/usr/bin/env bash
# Emergency stop for a hosted ledger (or slalom app): stops it now and stops anything waking it again.
#
#   infra/scripts/kill-switch.sh production on       stop it, and keep it stopped
#   infra/scripts/kill-switch.sh production off      let it wake again (the next visit wakes it)
#   infra/scripts/kill-switch.sh production status
#   infra/scripts/kill-switch.sh production on slalom    the same for the slalom app
#
# While it's on, the console shows "Starting the ledger" forever and uploaders keep every
# time on disk, so nothing is lost: they send them all once it's off and the ledger wakes.
# A deploy while it's on fails at the smoke test (it can't wake the ledger), which is right.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV=${1:-}; ACTION=${2:-status}; APP=${3:-ledger}
[[ $ENV == staging || $ENV == production ]] && [[ $ACTION == on || $ACTION == off || $ACTION == status ]] && [[ $APP == ledger || $APP == slalom ]] \
  || { echo "Usage: $0 staging|production on|off|status [ledger|slalom]"; exit 1; }
[[ -f apturo.env ]] && { set -a; . ./apturo.env; set +a; }
export AWS_PROFILE=${AWS_PROFILE:-coachcam} AWS_REGION=${APTURO_REGION:?Set up infra/apturo.env first} AWS_PAGER=""
CLUSTER=apturo-ledger SERVICE=apturo-$APP-$ENV WAKER=apturo-$APP-$ENV-waker

status() {
  local count limit
  count=$(aws ecs describe-services --cluster $CLUSTER --services "$SERVICE" --query 'services[0].[desiredCount,runningCount]' --output text)
  limit=$(aws lambda get-function-concurrency --function-name "$WAKER" --query ReservedConcurrentExecutions --output text)
  echo "$APP $ENV: containers wanted/running $(tr '\t' '/' <<<"$count"); waker $([[ $limit == 0 ]] && echo 'OFF (kill switch on)' || echo on)"
}

case $ACTION in
  on)
    # No concurrency means every call to /v1/wake is refused, so nothing can start it.
    aws lambda put-function-concurrency --function-name "$WAKER" --reserved-concurrent-executions 0 >/dev/null
    aws ecs update-service --cluster $CLUSTER --service "$SERVICE" --desired-count 0 >/dev/null
    echo "Kill switch ON for the $APP ($ENV): stopping it, and nothing can wake it." ;;
  off)
    aws lambda delete-function-concurrency --function-name "$WAKER"
    echo "Kill switch OFF for the $APP ($ENV): the next visit wakes it." ;;
esac
status
