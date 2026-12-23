#!/bin/sh
# Dumps an app's database (the ledger's, or the slalom app's with APP=slalom) to S3, then
# records that it worked (the alarm fires when it hasn't for 30 hours). DATABASE_URL comes
# from SSM, the rest from the task definition.
set -eu
: "${DATABASE_URL:?}" "${BUCKET:?}" "${ENV_NAME:?}"
APP=${APP:-ledger}
NAMESPACE=${METRIC_NAMESPACE:-ApturoLedger}

# The apps' driver understands sslmode=no-verify; pg_dump wants require (still encrypted).
url=$(printf '%s' "$DATABASE_URL" | sed 's/sslmode=no-verify/sslmode=require/')
key="$ENV_NAME/$(date -u +%Y/%m)/apturo-$APP-$ENV_NAME-$(date -u +%Y-%m-%dT%H%MZ).dump"
file=/tmp/$APP.dump

pg_dump --format=custom --no-owner --no-privileges --dbname="$url" --file="$file"
bytes=$(stat -c %s "$file")
aws s3 cp "$file" "s3://$BUCKET/$key" --only-show-errors
dim="{\"Name\":\"Environment\",\"Value\":\"$ENV_NAME\"}"
aws cloudwatch put-metric-data --namespace "$NAMESPACE" --metric-data \
  "[{\"MetricName\":\"BackupSucceeded\",\"Value\":1,\"Unit\":\"Count\",\"Dimensions\":[$dim]},
    {\"MetricName\":\"BackupBytes\",\"Value\":$bytes,\"Unit\":\"Bytes\",\"Dimensions\":[$dim]}]"
echo "Saved s3://$BUCKET/$key ($bytes bytes)."
echo "Restore with: pg_restore --no-owner --dbname=<an empty database> <the file>"
