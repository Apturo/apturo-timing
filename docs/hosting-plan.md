# Plan: hosting the Apturo ledger on AWS, and CI/CD

Status: agreed (2026-12-21). **Phase 1 (the app changes) built 2026-12-21.** **Phase 2: the infrastructure (`infra/`) built, and staging deployed by hand 2026-12-21** at https://ledger-staging.apturo.app. It wakes from sleep in about 35 seconds. **The deploy workflow (merge → staging, `.github/workflows/deploy.yml`) built 2026-12-21**, with the GitHub environments `staging` (main only) and `production` (main and `ledger-v*` tags, a maintainer's approval). **Phase 3 (production) built 2026-12-21:** the release workflow (`ledger-v*` tag → production, `.github/workflows/release.yml`), nightly backups, alarms, the budget and the kill switch (see [infra/README.md](../infra/README.md)). Phase 4 isn't built yet. The RDS backup change below is done. **The slalom app is hosted beside the ledger** (2026-12-23, [below](#the-slalom-app-beside-it)).

## The idea

The hosted ledger at `ledger.apturo.app` is busy on race days and idle the rest of the week. So:

- **The website (the ledger console) is always there**, as static files on S3 behind CloudFront. It costs cents and loads instantly, even while the ledger is asleep.
- **The ledger itself sleeps.** It runs as one container on ECS Fargate that scales between 0 and 1. It takes a minute or two to wake, then stays up for as long as times keep arriving or people are using it, and goes back to sleep by itself.
- **The database is always on**, on Apturo's existing RDS Postgres server, as its own database with its own login. Waking the ledger then never waits for a database, and the ledger adds almost nothing to the bill.
- **Nothing is lost while it sleeps.** Uploaders already keep every impulse on disk until the ledger accepts it, so the first times of the morning wait on the laptop beside the Timy and arrive, exact, once the ledger is up.

```
                      ledger.apturo.app (CloudFront)
            ┌──────────────────┼────────────────────────┐
     /  (everything else)   /v1/*  /mcp  /health   /v1/wake
            │                      │                     │
      S3: console files     Load balancer           Lambda "waker"
                                   │               (sets the service to 1)
                         ECS Fargate: ledger  ◄── Lambda "sleeper", every 5 min
                         0 or 1 container         (sets it back to 0 when idle)
                                   │
                       Apturo's RDS Postgres 17 server
                       (database apturo_ledger, own login)
```

## Where

- **Account and region:** Apturo's AWS account, `us-west-2`, beside the rest of Apturo, so the ledger can reach the existing database server privately. Distance doesn't matter for timing: every time is the timer's own clock, not when it arrived.
- **What's there already** (checked 2026-12-21):
  - RDS `coachcam-production`: Postgres 17.9 on a `db.t4g.micro`, in the default VPC. Its security group only admits a few fixed addresses and two security groups.
  - Route 53 hosts `apturo.app`. Neither `ledger.apturo.app` nor `ledger-staging.apturo.app` is taken.
  - SES is out of the sandbox, and `apturo.app` is verified for sending.
  - CDK is bootstrapped in `us-west-2`, which also holds the `ApturoJobs` stack. There's no GitHub OIDC provider yet.
- **Network:** the default VPC, as Apturo's job workers already use. The ledger container runs in a public subnet with a public address but accepts connections only from the load balancer. That avoids a NAT gateway (about US$35 a month).

## The parts

| Part | What | Cost asleep (approx.) |
| --- | --- | --- |
| CloudFront | One address, `ledger.apturo.app`, for the console, API, MCP and `/v1/wake`. HTTPS with an ACM certificate. | cents |
| S3 | The console's built files (`apps/ledger-console`). | cents |
| Load balancer | A new one just for the ledger (`apturo-ledger`), shared by production and staging through host-name rules. Sends `/v1/*` (except `/v1/wake`), `/mcp` and `/health` to the container, and answers 503 while it's asleep. Made *internal* and reached through a CloudFront VPC origin, so it has no public address and only CloudFront can reach it. If that doesn't work out in the build, it's internet-facing and accepts only CloudFront's addresses and a secret header. | about US$18–22 a month |
| ECS Fargate | The ledger container (Arm, 0.5 vCPU, 1 GB). | nothing; about US$0.02 an hour awake |
| Postgres | Database `apturo_ledger` on `coachcam-production`. The ledger needs no extensions and no superuser, just its own database where it owns its three schemas. | nothing extra |
| Certificates | Apturo's existing `*.apturo.app` certificates: the `us-east-1` one for CloudFront, the `us-west-2` one for the load balancer. Both are issued by AWS and renew themselves. A wildcard covers one level only, which is why staging is `ledger-staging.apturo.app`. Their ARNs come from GitHub variables, not the code. | free |
| Lambda: waker | Behind `/v1/wake`. Sets the service to 1 if it's at 0. Safe to call any number of times. | free tier |
| Lambda: sleeper | Every 5 minutes. Reads the ledger's activity and sets the service to 0 when it's idle. | free tier |
| ECR, logs, secrets | The image, a month of logs, and the database password and email settings in SSM Parameter Store. | under US$2 |

**About US$20 a month asleep, almost all of it the load balancer, plus about 20 cents for a 10-hour race day.** For comparison, keeping it all running would be about US$40 a month for the container and load balancer alone. These are estimates to check against the AWS pricing calculator.

## Waking up

Anything that finds the ledger asleep asks it to wake:

- **The console.** If the ledger doesn't answer, it calls `/v1/wake` and shows "Starting the ledger. This takes about a minute." It retries quietly and carries on when the ledger answers.
- **Uploaders.** When they have impulses waiting and the ledger doesn't answer, they call `/v1/wake`, at most once a minute. They don't wake it just to check in, so a desktop app left running at home doesn't keep the ledger awake.
- **Deploys.** These wake it on purpose. See below.

Waking takes about a minute: Fargate starts the container, then the ledger starts and runs any new migrations. To have it ready before the first boat, the organiser opens the console before the race. A scheduled wake on the morning of each event is possible later.

## Going back to sleep

The ledger says how long it's been idle (a new `activity` section in `/v1/info`), and the sleeper decides. As a starting point:

- **Activity** is an impulse arriving, or a person doing something in the console or through an assistant. Uploader check-ins, health checks, live streams, the sleeper's own reads, and the console's own status refreshes (marked `X-Apturo-Background: 1`) don't count. A page left open therefore never keeps the ledger awake, and a race sheet open when it goes to sleep says so with a **Wake it** button instead of waking it.
- **Stay awake for 30 minutes after the last activity**, or **2 hours if any event has a live set**, which covers a long lunch break with the race sheet open.
- **Stay awake for at least 30 minutes after waking**, so a single click doesn't start and stop it.

If anything is unclear (the ledger doesn't answer, or the numbers are missing), the sleeper leaves it running. The worst case is paying for an hour too many, never cutting off a race.

Anyone could call `/v1/wake` over and over. That costs at most what an always-on ledger would (about US$15 a month for the container), and the sleeper still puts it back to sleep. A budget alarm catches it.

## The shared database

- The ledger gets its own database (`apturo_ledger`) and its own login, which owns that database and nothing else, with a connection limit. It can't see the Apturo app's data, and the app can't see the ledger's.
- The append-only rules (triggers on impulses and the audit log) live inside the ledger's database, so they work the same on a shared server.
- The ledger's container gets its own security group. The **only change to anything existing** is one inbound rule on the RDS security group, letting that group in on port 5432.
- **Backups:** the server's automatic backups are kept **7 days** (raised from 1 day on 2026-12-21). Separately, a nightly `pg_dump` of `apturo_ledger` goes to S3, kept 90 days, so one race can be checked or restored without restoring the whole server.
- **Postgres 17:** the ledger is built on 18, but its full test suite passes on Postgres 17 (checked 2026-12-21). CI gains a second test run on 17 so it stays that way.
- The server is small (`db.t4g.micro`: 1 GB of memory, burstable processor), and its free memory dipped to 66 MB in the two weeks to 2026-12-21 (CPU averaged 4% and connections peaked at 18). Each connection costs memory, so the hosted ledger uses at most 4 (`DATABASE_POOL_MAX`, two held for live updates), and its login allows 10 so a deploy's overlap fits. While it's asleep it uses none. Phase 3 adds an alarm on the server's free memory; if the ledger and coachcam together run it low, the fix is a `db.t4g.small` (2 GB, about US$12 a month more, with a few minutes' restart).
- The risk is sharing: heavy work on the Apturo server could slow the ledger on a race day, and maintenance on that server stops both. The ledger's load is tiny: a few rows a minute.

## Changes to the code

These stay cloud-neutral: a club running its own ledger never needs AWS.

1. **A Dockerfile** for the ledger (Node 24, Arm and x86). It runs migrations at start, as today.
2. **`/v1/info` gains `activity`**: seconds since the last impulse, since the last person's request, whether any set is live, and since when the ledger has been up.
3. **`/v1/wake`** on the ledger itself is a harmless no-op, so the same clients work everywhere. On AWS, CloudFront sends it to the waker instead.
4. **The console can be served separately** (`LEDGER_CONSOLE_DIR=none` on the ledger), and shows a "Starting the ledger" screen when the API is asleep. Its security headers (CSP and the rest) move to a CloudFront response-headers policy for the static files.
5. **Uploaders call `/v1/wake`** when they have impulses queued and the ledger is down.
6. **`/metrics`** isn't routed through CloudFront. It's reachable only from inside AWS.

## Infrastructure as code

- **AWS CDK in TypeScript**, in `infra/` in this repository, so anyone can read how the hosted ledger runs, and a club could deploy its own copy.
- The account number, domain and database host aren't written in the code. They come from GitHub environment variables, so the public repository holds no Apturo-specific settings.
- A kill switch script (`infra/scripts/kill-switch.sh`) sets the service to 0 and stops the waker, for emergencies.
- Alarms (by email): the ledger failing its health check while awake, waking or sleeping failing, no nightly dump for 30 hours, and the database server running low on memory; plus a monthly budget for everything tagged as the ledger.

## CI/CD

All in GitHub Actions. AWS is reached through **OpenID Connect**: GitHub proves which repository, branch and environment a job runs for, and AWS hands it short-lived credentials. No AWS keys are stored in GitHub.

| When | What runs | AWS access |
| --- | --- | --- |
| Every pull request | The existing checks, plus building the Docker image and the infra tests (which synthesise the stacks without AWS) | **None.** Pull requests, including ones from forks, can never reach AWS. |
| Merge to `main` | Build the image once (tagged with the commit), push it to ECR, deploy **staging** (`ledger-staging.apturo.app`), and run a smoke test there | The `staging` role, trusted only for `main` in the `staging` environment |
| A release (`ledger-v1.2.3` tag) | Deploy the **same image** to **production**, after you approve it in GitHub | The `production` role, trusted only for the `production` environment, which needs a maintainer's approval |

Each deploy:

1. **Checks that no race is running** (`infra/scripts/deploy-check.mjs wait-quiet`). A race is a live set used in the last 2 hours, the same rule the sleeper uses; a sleeping ledger has none. It checks every 5 minutes and gives up after 5 hours (run the workflow again later). A deploy never restarts the ledger mid-race.
2. Uploads the console files to S3 and updates the service (only the environment's stack: `ApturoLedgerShared` is deployed by hand). A sleeping ledger isn't left on the old version: the deploy wakes it, so new migrations run and the smoke test proves it works.
3. Runs the **smoke test** (`deploy-check.mjs smoke`): wakes it, waits until `/v1/info` reports the new release (`LEDGER_RELEASE`, the image's commit), then checks `/health`, that the console loads and that `/metrics` can't be reached.
4. Leaves it to the sleeper to put it back to sleep.

Apturo's account details (account, VPC, security group, zone and certificates) are environment secrets, so the public logs show them as `***`; the region, zone name, private subnets' ranges, the email sender and the privacy pages' contact are environment variables. The account's role for each environment is `apturo-ledger-deploy-<environment>`.

Staging uses its own database (`apturo_ledger_staging`) on the same server, and shares the load balancer with production through host-name rules.

**Later:** a release workflow that builds Apturo Uploader on macOS and Windows runners and attaches the installers to the GitHub release, with signing once that's set up.

## The slalom app, beside it

Added 2026-12-23 (step 8 of [the slalom plan](slalom-plan.md)). Apturo's hosted slalom app runs **exactly like the ledger, beside it**, at `slalom.apturo.app` (staging `slalom-staging.apturo.app`):

- **Its pages** (the run sheet, `apps/slalom-web`) are on S3 behind its own CloudFront, so they load while the app sleeps and say "Starting Apturo Slalom". `/v1/*`, `/auth/*` and `/health` go to the app, and `POST /v1/wake` to its own waker.
- **The app** is one Fargate container (0 or 1) in the same cluster, behind the same load balancer (its own host rule), with its own security group, image repository (`apturo-slalom`) and database (`apturo_slalom` on the same RDS server, its own login, at most 3 connections). It sleeps by the **same rules**: its `/v1/info` has the same `activity` (impulses its events use, people doing something, live sets), so the same sleeper and deploy checks read it. An open run sheet doesn't count as someone using it; when the app has gone to sleep under it, the sheet says so with **Wake it**, and anything a person does wakes it.
- **Its link to the ledger:** it reads every uploader with the ledger's `LEDGER_READ_TOKEN`, and the ledger's `READ_TOKEN_APP_URL` is the slalom app's address, so people **sign in with Apturo**. The token is made once per environment (`infra/scripts/create-database.sh <env> slalom`, into SSM); nobody configures anything. When the app finds the ledger asleep it wakes it.
- **Timing never waits on it.** Impulses go from uploaders to the ledger. If the slalom app is asleep, it catches up from its last impulse when it wakes, and every time goes on its boat in order.
- **Its own backup and alarms**, as the ledger's. **Releases are separate:** a `slalom-v*` tag deploys it to production; every merge deploys both apps to staging.
- **Known limit:** the ledger's longer stay-awake time while a set is live (2 hours) counts only the ledger console's own live sets. During a slalom race times keep the ledger awake, but after more than 30 minutes without a time (a long lunch) it sleeps, and the next time reaches the slalom app about a minute late while the uploader wakes it. Nothing is lost.

## Alternatives considered

- **Aurora Serverless v2** (pauses itself after 5 minutes idle, wakes in about 15 seconds). It would make the database pause too, but there's no need now that the ledger uses Apturo's existing server, and it adds a resume delay on every wake.
- **Lambda for the ledger.** Live streams, Postgres `LISTEN`, and the hourly clean-up all want a long-running process. On Lambda, streams would be cut every 15 minutes and every open console would hold a function running.
- **App Runner.** Closed to new customers since 30 April 2026, and it cuts requests after 120 seconds, which breaks live streams.
- **API Gateway in front instead of a load balancer.** It cuts requests after 30 seconds, which breaks live streams too.
- **Running the ledger on the Apturo API's server.** It would cost nothing extra, but tie race day to that server's deploys and load. A deploy of the Apturo app mid-race would stop timing.
- **No load balancer** (CloudFront straight to the container's address). It saves about US$20 a month but needs the container to fetch its own HTTPS certificate and update DNS each time it wakes. It's fragile, and not worth it now.

## Phases

1. **App changes:** the Dockerfile, `activity`, `/v1/wake`, the separate console with its "Starting" screen, and uploaders waking it. Tested locally with Docker.
2. **Infrastructure and staging:** CDK in `infra/`, the GitHub OIDC roles, the staging database, and the deploy-on-merge workflow with the smoke test.
3. **Production:** DNS for `ledger.apturo.app`, SES for invitation emails, the nightly dump, alarms and budget, the release workflow with approval, and the kill switch. Then the uploader app's default (`https://ledger.apturo.app`) starts working.
4. **Uploader installers on GitHub releases**, then signing.

## Decisions

- **Database:** RDS `coachcam-production`.
- **Load balancer:** a new one just for the ledger.
- **DNS:** Route 53 (`apturo.app`).
- **Certificates:** the existing `*.apturo.app` wildcards. Production is `ledger.apturo.app` and staging is `ledger-staging.apturo.app`.
- **Staging:** from the start.
- **Stay-awake times:** as above.
- **RDS backups:** kept 7 days.
