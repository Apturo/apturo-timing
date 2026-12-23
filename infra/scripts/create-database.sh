#!/usr/bin/env bash
# Makes an app's own database and login on the existing Postgres server, and stores the
# connection string (as an SSM SecureString) where the app reads it.
#
#   infra/scripts/create-database.sh staging                (or production): the ledger's
#   infra/scripts/create-database.sh staging slalom         the slalom app's
#
# For the slalom app it also makes the read-only token the ledger and the slalom app share
# (the ledger's LEDGER_READ_TOKEN, the slalom app's LEDGER_KEY and sign-in secret), if
# there isn't one yet. Make it before deploying either app's stack: both read it.
#
# Run it yourself, in your own terminal: it asks for the server's master password, which
# stays in this terminal. The new password and token are made here, go straight into the
# database and SSM, and are never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV=${1:-}
APP=${2:-ledger}
[[ ($ENV == staging || $ENV == production) && ($APP == ledger || $APP == slalom) ]] || { echo "Usage: $0 staging|production [ledger|slalom]"; exit 1; }
[[ -f apturo.env ]] && { set -a; . ./apturo.env; set +a; }
export AWS_PROFILE=${AWS_PROFILE:-coachcam} AWS_REGION=${APTURO_REGION:?Set up infra/apturo.env first} AWS_PAGER=""
INSTANCE=${APTURO_DB_INSTANCE:-coachcam-production}
NAME=apturo_$APP$([[ $ENV == production ]] || echo _staging)
PARAM=/apturo-$APP/$ENV/database-url

# The read token: random, straight into SSM, never printed.
TOKEN_PARAM=/apturo-ledger/$ENV/read-token
if [[ $APP == slalom ]] && ! aws ssm get-parameter --name "$TOKEN_PARAM" >/dev/null 2>&1; then
  TMP=$(mktemp); chmod 600 "$TMP"
  printf 'rdt_%s' "$(openssl rand -hex 24)" > "$TMP"
  aws ssm put-parameter --name "$TOKEN_PARAM" --type SecureString --value "file://$TMP" \
    --description "Apturo ledger ($ENV): read-only token shared with the hosted slalom app" >/dev/null
  rm -f "$TMP"
  echo "Stored a new read token in SSM as $TOKEN_PARAM."
fi

if aws ssm get-parameter --name "$PARAM" >/dev/null 2>&1; then
  echo "$PARAM already exists, so the $ENV $APP database is set up already. Nothing more to do."
  exit 0
fi
read -r HOST MASTER < <(aws rds describe-db-instances --db-instance-identifier "$INSTANCE" \
  --query 'DBInstances[0].[Endpoint.Address,MasterUsername]' --output text)
echo "Database server: $INSTANCE ($HOST), master user $MASTER"
echo "Will create: database $NAME, owned by a new login $NAME (at most 10 connections)."

# Can this computer reach the server? If not, offer to let it in for the next few minutes.
if ! nc -z -w 5 "$HOST" 5432 2>/dev/null; then
  MYIP=$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')
  echo
  echo "This computer ($MYIP) isn't allowed to reach the database server."
  read -rp "Let it in on port 5432 until this script finishes? [y/N] " ok
  [[ $ok == y || $ok == Y ]] || { echo "Stopped. Run it from a network the server allows."; exit 1; }
  aws ec2 authorize-security-group-ingress --group-id "$APTURO_DB_SECURITY_GROUP" --ip-permissions \
    "IpProtocol=tcp,FromPort=5432,ToPort=5432,IpRanges=[{CidrIp=$MYIP/32,Description='Temporary: Apturo $APP database setup'}]" >/dev/null
  revoke() {
    aws ec2 revoke-security-group-ingress --group-id "$APTURO_DB_SECURITY_GROUP" --protocol tcp --port 5432 --cidr "$MYIP/32" >/dev/null \
      && echo "Removed the temporary rule for $MYIP." \
      || echo "WARNING: couldn't remove the temporary rule for $MYIP/32 on $APTURO_DB_SECURITY_GROUP. Remove it by hand."
  }
  trap revoke EXIT
  sleep 5
fi

read -rsp "Master password for $MASTER: " PGPASSWORD; echo
export PGPASSWORD
PW=$(openssl rand -hex 24)

# The password goes in on stdin, not the command line, so other processes can't see it.
psql "host=$HOST port=5432 dbname=postgres user=$MASTER sslmode=require connect_timeout=10" -v ON_ERROR_STOP=1 -q <<SQL
\set pw '$PW'
CREATE ROLE $NAME LOGIN PASSWORD :'pw' CONNECTION LIMIT 10;
-- To make it the owner of a database, the master user must be able to act as it.
GRANT $NAME TO $MASTER WITH SET TRUE;
CREATE DATABASE $NAME OWNER $NAME;
REVOKE ALL ON DATABASE $NAME FROM PUBLIC;
REVOKE $NAME FROM $MASTER;
SQL
unset PGPASSWORD
echo "Created database $NAME and its login."

TMP=$(mktemp); chmod 600 "$TMP"; trap 'rm -f "$TMP"; type revoke >/dev/null 2>&1 && revoke' EXIT
# The connection is encrypted; checking the server's certificate needs AWS's RDS certificate bundle (to do).
printf '%s' "postgres://$NAME:$PW@$HOST:5432/$NAME?sslmode=no-verify" > "$TMP"
aws ssm put-parameter --name "$PARAM" --type SecureString --value "file://$TMP" \
  --description "Apturo $APP ($ENV): database connection string" >/dev/null
echo "Stored the connection string in SSM as $PARAM. All done."
