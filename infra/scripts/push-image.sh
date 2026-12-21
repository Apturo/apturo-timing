#!/usr/bin/env bash
# Builds the ledger's image for Arm and pushes it to the apturo-ledger repository in ECR.
#   infra/scripts/push-image.sh [tag]        (default: the current commit)
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ -f infra/apturo.env ]] && { set -a; . infra/apturo.env; set +a; }
export AWS_PROFILE=${AWS_PROFILE:-coachcam} AWS_REGION=${APTURO_REGION:?} AWS_PAGER=""
TAG=${1:-$(git rev-parse --short=12 HEAD)}
[[ -z $(git status --porcelain) ]] || echo "Note: there are uncommitted changes; the image includes them."
REGISTRY=$APTURO_ACCOUNT.dkr.ecr.$AWS_REGION.amazonaws.com
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
docker buildx build --platform linux/arm64 -f apps/ledger/Dockerfile -t "$REGISTRY/apturo-ledger:$TAG" --push .
echo "Pushed apturo-ledger:$TAG"
