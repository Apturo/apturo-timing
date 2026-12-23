#!/usr/bin/env bash
# Builds an app's image for Arm and pushes it to its repository in ECR (apturo-ledger or apturo-slalom).
#   infra/scripts/push-image.sh [tag] [ledger|slalom]        (default: the current commit, the ledger)
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ -f infra/apturo.env ]] && { set -a; . infra/apturo.env; set +a; }
export AWS_PROFILE=${AWS_PROFILE:-coachcam} AWS_REGION=${APTURO_REGION:?} AWS_PAGER=""
TAG=${1:-$(git rev-parse --short=12 HEAD)}
APP=${2:-ledger}
[[ $APP == ledger || $APP == slalom ]] || { echo "Usage: $0 [tag] [ledger|slalom]"; exit 1; }
[[ -z $(git status --porcelain) ]] || echo "Note: there are uncommitted changes; the image includes them."
REGISTRY=$APTURO_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
docker buildx build --platform linux/arm64 -f "apps/$APP/Dockerfile" -t "$REGISTRY/apturo-$APP:$TAG" --push .
echo "Pushed apturo-$APP:$TAG"
