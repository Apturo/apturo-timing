# infra: Apturo's hosted ledger on AWS

An AWS CDK app (TypeScript) for the hosted ledger described in [docs/hosting-plan.md](../docs/hosting-plan.md): the console on S3 and CloudFront, the ledger on Fargate (0 or 1 containers), a waker that starts it and a sleeper that stops it when idle. A club running its own ledger doesn't need any of this. Use [docs/deploy.md](../docs/deploy.md) instead.

```
ApturoLedgerShared       image repository, ECS cluster, internal load balancer (+ two private subnets),
                         security groups, the ledger's way into the database, GitHub deploy roles
ApturoLedgerStaging      ledger-staging.<zone>: CloudFront, S3 console, Fargate service, waker, sleeper
ApturoLedgerProduction   ledger.<zone>: the same
```

| File | What |
| --- | --- |
| `lib/config.ts` | Settings (from the environment or `apturo.env`) and the two environments |
| `lib/shared-stack.ts` | What staging and production share |
| `lib/ledger-stack.ts` | One environment |
| `lambda/waker.mjs` | `POST /v1/wake`: sets the service to 1 if it's at 0 |
| `lambda/sleeper.mjs`, `lambda/sleep-rules.mjs` | Every 5 minutes: sets it to 0 when the ledger has been idle long enough |
| `scripts/create-database.sh` | Makes an environment's database and login, and stores the connection string in SSM |
| `scripts/push-image.sh` | Builds the ledger image for Arm and pushes it to ECR |

## Settings

Nothing about Apturo's account is in the code. Copy `apturo.env.example` to `apturo.env` (ignored by git) and fill it in, or set the same names as GitHub environment variables for the deploy workflow.

## Deploying

**Staging deploys itself** on every merge to `main` that touches more than docs (`.github/workflows/deploy.yml`): it builds and pushes the image (tag = the commit), waits until no race is running, deploys `ApturoLedgerStaging`, then wakes it and checks the new release answers (`scripts/deploy-check.mjs`). It runs in the GitHub environment `staging`, which only `main` can use; Apturo's settings are that environment's secrets and variables. You can also start it from the Actions tab (**Deploy staging → Run workflow**).

`ApturoLedgerShared` changes rarely and affects production too, so it's always deployed by hand.

### By hand

```sh
pnpm --filter "@apturo-timing/ledger-console..." --filter @apturo-timing/infra build
cd infra
# The first time: the shared stack, the image, the database, then the environment.
pnpm exec cdk deploy ApturoLedgerShared
scripts/push-image.sh                                  # tag = the current commit
scripts/create-database.sh staging                     # once per environment, by someone with the master password
pnpm exec cdk deploy ApturoLedgerStaging -c imageTag=<tag>

# Changing the shared stack once the environments exist: give the tag they're running
# (from /v1/info's release) and deploy it alone.
pnpm exec cdk diff   ApturoLedgerShared --exclusively -c imageTag=<tag>
pnpm exec cdk deploy ApturoLedgerShared --exclusively -c imageTag=<tag>
```

Without `-c imageTag`, the app has only the shared stack, so CDK would drop the outputs the environments import; CloudFormation refuses and rolls back (nothing changes, but nothing is deployed either).

`APTURO_GITHUB_REPO` is the repository as GitHub's OIDC tokens name it. This repository uses immutable subjects, so it's `Apturo@371644791/apturo-timing@1505019493` (owner and repository with their ids), which a repository created later under the same name can't match.

Apturo's hosting turns on Apturo's quiet link (`PROMOTION=apturo` on the ledger, and `site.json` beside the console so the "Starting" screen has it while the ledger sleeps).

A deploy never changes how many containers are running: the waker and sleeper own that. A new task definition is used the next time the ledger starts. The deploy workflow wakes it to run new migrations straight away.

The first time an environment starts with no accounts, the ledger writes a one-time setup link to its log (`/apturo-ledger/<env>` in CloudWatch). Open it to create the first admin.

## Tests

`pnpm test` checks the sleep rules and the synthesised templates without touching AWS. For example, it checks that the service has no desired count, `/metrics` isn't routed, the load balancer is internal, GitHub can deploy only from its own environment, and the console gets the same Content Security Policy as the ledger's own.
