# infra: Apturo's hosted ledger and slalom app on AWS

An AWS CDK app (TypeScript) for the hosted ledger described in [docs/hosting-plan.md](../docs/hosting-plan.md): the console on S3 and CloudFront, the ledger on Fargate (0 or 1 containers), a waker that starts it and a sleeper that stops it when idle. **Apturo's slalom app** (`apps/slalom`) is hosted beside it the same way, at `slalom-staging.<zone>` and `slalom.<zone>`. A club running its own ledger doesn't need any of this. Use [docs/deploy.md](../docs/deploy.md) instead.

```
ApturoLedgerShared       image repository, ECS cluster, internal load balancer (+ two private subnets),
                         security groups, the ledger's way into the database, GitHub deploy roles,
                         the alerts topic, the database server's memory alarm, the monthly budget
ApturoLedgerStaging      ledger-staging.<zone>: CloudFront, S3 console, Fargate service, waker, sleeper,
                         nightly backup, alarms
ApturoLedgerProduction   ledger.<zone>: the same
ApturoSlalomStaging      slalom-staging.<zone>: CloudFront, S3 run sheet pages, Fargate service, waker,
                         sleeper, nightly backup, alarms; reads ledger-staging with the shared read token
ApturoSlalomProduction   slalom.<zone>: the same, reading ledger.<zone>
ApturoWebsiteStaging     timing-staging.<zone>: the public website (apps/website), only CloudFront and S3
ApturoWebsiteProduction  timing.<zone>: the same
```

The shared stack also holds the slalom app's image repository (`apturo-slalom`), its security group and its way into the database.

| File | What |
| --- | --- |
| `lib/config.ts` | Settings (from the environment or `apturo.env`) and the two environments |
| `lib/shared-stack.ts` | What staging and production share |
| `lib/ledger-stack.ts` | One environment of the ledger |
| `lib/slalom-stack.ts` | One environment of the slalom app |
| `lib/website-stack.ts` | One environment of the public website |
| `lib/parts.ts` | What both are made of: the service, waking and sleeping, the backup, alarms, the front door |
| `lambda/waker.mjs` | `POST /v1/wake`: sets the service to 1 if it's at 0 |
| `lambda/sleeper.mjs`, `lambda/sleep-rules.mjs` | Every 5 minutes: sets it to 0 when the ledger has been idle long enough |
| `scripts/create-database.sh` | Makes an environment's database and login (the ledger's, or the slalom app's with the shared read token), and stores them in SSM |
| `scripts/push-image.sh` | Builds an app's image for Arm and pushes it to ECR |
| `scripts/kill-switch.sh` | Emergency stop: stops an environment and stops anything waking it |
| `scripts/deploy-check.mjs` | The deploy workflow's "is a race running?" wait and its smoke test |
| `backup/` | The nightly backup's image: `pg_dump` to S3 |

## Settings

Nothing about Apturo's account is in the code. Copy `apturo.env.example` to `apturo.env` (ignored by git) and fill it in, or set the same names as GitHub environment variables for the deploy workflow.

`APTURO_ALERT_EMAIL`, `APTURO_DB_INSTANCE` and `APTURO_BUDGET_USD` are only used by `ApturoLedgerShared`, which is deployed by hand, so the workflows don't need them. Without them there's no alert email, memory alarm or budget.

## Deploying

**Staging deploys itself** on every merge to `main` that touches more than docs (`.github/workflows/deploy.yml`, which runs `deploy-app.yml` once for each app): it builds and pushes the image (tag = the commit), waits until no race is running, deploys `ApturoLedgerStaging` (or `ApturoSlalomStaging`), then wakes it and checks the new release answers (`scripts/deploy-check.mjs`; for the slalom app, also that it can read its ledger). It runs in the GitHub environment `staging`, which only `main` can use; Apturo's settings are that environment's secrets and variables. You can also start it from the Actions tab (**Deploy staging → Run workflow**).

**Production deploys on a release tag** (`.github/workflows/release.yml`), once a maintainer approves it in the run's page on GitHub:

```sh
git tag ledger-v0.1.0 <a commit on main>   # usually the one staging is running
git push origin ledger-v0.1.0
git tag slalom-v0.1.0 <a commit on main>   # the slalom app, released on its own
git push origin slalom-v0.1.0
git tag website-v0.1.0 <a commit on main>  # the website
git push origin website-v0.1.0
```

It's the same image staging ran, so it isn't built again. The tag must be on `main`, and the deploy waits for any race running on production to finish, as staging's does.

`ApturoLedgerShared` changes rarely and affects production too, so it's always deployed by hand.

### By hand

```sh
pnpm --filter "@apturo-timing/ledger-console..." --filter "@apturo-timing/website..." --filter @apturo-timing/infra build
cd infra
# The first time: the shared stack, the image, the database, then the environment.
pnpm exec cdk deploy ApturoLedgerShared
scripts/push-image.sh                                  # tag = the current commit
scripts/create-database.sh staging                     # once per environment, by someone with the master password
pnpm exec cdk deploy ApturoLedgerStaging -c imageTag=<tag>

# The slalom app, once the shared stack has its repository: the database and the read token
# it shares with the ledger first (the ledger's stack reads the token too), then both stacks.
scripts/create-database.sh staging slalom
scripts/push-image.sh <tag> slalom
pnpm exec cdk deploy ApturoLedgerStaging ApturoSlalomStaging --exclusively -c imageTag=<tag>

# Changing the shared stack once the environments exist: give the tag they're running
# (from /v1/info's release) and deploy it alone.
pnpm exec cdk diff   ApturoLedgerShared --exclusively -c imageTag=<tag>
pnpm exec cdk deploy ApturoLedgerShared --exclusively -c imageTag=<tag>
```

Without `-c imageTag`, the app has only the shared stack, so CDK would drop the outputs the environments import; CloudFormation refuses and rolls back (nothing changes, but nothing is deployed either).

`APTURO_GITHUB_REPO` is the repository as GitHub's OIDC tokens name it. This repository uses immutable subjects, so it's `Apturo@371644791/apturo-timing@1505019493` (owner and repository with their ids), which a repository created later under the same name can't match.

Apturo's hosting turns on Apturo's quiet link (`PROMOTION=apturo` on the ledger, and `site.json` beside the console so the "Starting" screen has it while the ledger sleeps).

**The read token.** The hosted slalom app reads every uploader with the ledger's `LEDGER_READ_TOKEN` (SSM `/apturo-ledger/<env>/read-token`, its `LEDGER_KEY`), and the ledger's `READ_TOKEN_APP_URL` is the slalom app's address, so people sign in to it with their Apturo accounts. Nobody configures anything. To change the token, put a new value in SSM and deploy both stacks (or let them pick it up at their next start).

A deploy never changes how many containers are running: the waker and sleeper own that. A new task definition is used the next time the ledger starts. The deploy workflow wakes it to run new migrations straight away.

## Alarms

Alarms email `APTURO_ALERT_EMAIL` through the SNS topic `apturo-ledger-alerts` (AWS first sends a confirmation link, which must be clicked), both when they go off and when they clear:

| Alarm | Goes off when |
| --- | --- |
| `apturo-ledger-<env>-unhealthy` | The ledger is awake but failing its health check for 5 minutes |
| `apturo-ledger-<env>-wake-failing` | The waker fails (people and uploaders stuck on "Starting") |
| `apturo-ledger-<env>-sleep-failing` | The sleeper fails for 15 minutes (the ledger may never sleep) |
| `apturo-ledger-<env>-backup-missing` | No backup has worked for 30 hours |
| `apturo-ledger-database-memory` | The database server has had under 50 MB free for 15 minutes |

The slalom app has the same four, named `apturo-slalom-<env>-…`, with its backups' metric in the namespace `ApturoSlalom`.

The **budget** `apturo-ledger` (`APTURO_BUDGET_USD`, US$50 a month by default) emails at 80% of actual spend and when the month's forecast passes it. It counts everything tagged `Project=apturo-ledger`, which needs turning on once in **Billing → Cost allocation tags** (the tag appears there about a day after the first deploy).

## Backups

Each night at 14:00 UTC a Fargate task (`apturo-ledger-<env>-backup`, and `apturo-slalom-<env>-backup` for the slalom app) runs `pg_dump` of the environment's database into its own S3 bucket (the stack's `BackupBucket` output), kept 90 days for production and 14 for staging. That's on top of the database server's own 7 days of automatic backups. The bucket is kept even if the stack is deleted.

To run one now, or to restore:

```sh
aws ecs run-task --cluster apturo-ledger --task-definition apturo-ledger-production-backup --launch-type FARGATE \
  --network-configuration 'awsvpcConfiguration={subnets=[<a public subnet>],securityGroups=[<the ledger security group>],assignPublicIp=ENABLED}'
aws s3 cp s3://<BackupBucket>/production/2026/12/apturo-ledger-production-2026-12-21T1400Z.dump .
createdb scratch && pg_restore --no-owner --dbname=scratch apturo-ledger-production-2026-12-21T1400Z.dump
```

Restore into a fresh database to look at one race, rather than over the live one.

## Kill switch

```sh
infra/scripts/kill-switch.sh production on       # stop it now, and nothing can wake it
infra/scripts/kill-switch.sh production off      # back to normal: the next visit wakes it
infra/scripts/kill-switch.sh production status
infra/scripts/kill-switch.sh production on slalom   # the same for the slalom app
```

While it's on, the console says "Starting the ledger" and uploaders keep every time on disk; they send them all once it's off and the ledger wakes.

## The first start

The first time an environment starts with no accounts, the ledger writes a one-time setup link to its log (`/apturo-ledger/<env>` in CloudWatch). Open it to create the first admin.

## Tests

`pnpm test` checks the sleep rules and the synthesised templates without touching AWS (the ledger's and the slalom app's). For example, it checks that the service has no desired count and runs only in the load balancer's zones, `/metrics` isn't routed, the load balancer is internal, GitHub can deploy only from its own environment, the console gets the same Content Security Policy as the ledger's own, and every environment has its nightly backup and alarms.
