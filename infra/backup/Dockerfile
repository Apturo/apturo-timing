# The nightly backup of a hosted app's database, the ledger's or the slalom app's (infra/lib/parts.ts):
# pg_dump to S3. The same major version as the server (Postgres 17).
FROM public.ecr.aws/docker/library/postgres:17-alpine
RUN apk add --no-cache aws-cli
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
ENTRYPOINT ["/bin/sh", "/usr/local/bin/backup.sh"]
