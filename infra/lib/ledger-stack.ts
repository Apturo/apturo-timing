import { existsSync } from 'node:fs';
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { type LedgerEnv, repoPath, type Settings } from './config.js';
import { CONSOLE_CSP } from './console-headers.js';
import { alarms, appService, frontDoor, nightlyBackup, wakeAndSleep } from './parts.js';
import type { SharedStack } from './shared-stack.js';

const CONSOLE_DIR = repoPath('apps', 'ledger-console', 'dist');

export interface LedgerStackProps extends StackProps {
  shared: SharedStack;
  ledger: LedgerEnv;
  settings: Settings;
  /** The image tag in the shared repository (the commit it was built from). */
  imageTag: string;
}

/**
 * The read-only token the ledger and Apturo's hosted slalom app share (the ledger's
 * LEDGER_READ_TOKEN, the slalom app's LEDGER_KEY), also the slalom app's secret for
 * signing people in. Made by infra/scripts/create-database.sh <env> slalom.
 */
export const readTokenParameter = (env: string) => `/apturo-ledger/${env}/read-token`;

/**
 * One environment of the hosted ledger (docs/hosting-plan.md): the console on S3, the
 * ledger on Fargate (0 or 1 containers), CloudFront in front of both, and the
 * waker and sleeper that start and stop it, a nightly backup, and alarms.
 */
export class LedgerStack extends Stack {
  constructor(scope: Construct, id: string, props: LedgerStackProps) {
    const { shared, ledger: e, settings: s } = props;
    super(scope, id, { ...props, env: { account: s.account, region: s.region } });
    if (!existsSync(`${CONSOLE_DIR}/index.html`)) {
      throw new Error('Build the console first: pnpm --filter "@apturo-timing/ledger-console..." build');
    }

    // ---------- the ledger ----------
    // The database address, login and password: stored by infra/scripts/create-database.sh.
    const databaseUrl = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'DatabaseUrl', {
      parameterName: `/apturo-ledger/${e.name}/database-url`,
    });
    const readToken = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'ReadToken', {
      parameterName: readTokenParameter(e.name),
    });
    const prefix = `apturo-ledger-${e.name}`;
    const logGroupName = `/apturo-ledger/${e.name}`;
    const { logGroup, task, service, targetGroup } = appService(this, {
      shared, prefix, logGroupName, container: 'ledger', port: 3100,
      repo: shared.repo, imageTag: props.imageTag, securityGroup: shared.tasksSg, host: e.host, priority: e.priority,
      environment: {
        LEDGER_MODE: 'network',
        PUBLIC_URL: `https://${e.host}`,
        SITE_NAME: e.siteName,
        SIGNUP: e.name === 'production' ? 'open' : 'invite',
        // The console's files are on S3, behind the same address.
        LEDGER_CONSOLE_DIR: 'none',
        // Viewer → CloudFront → load balancer → ledger: believe the two hops in front.
        TRUST_PROXY: '2',
        // The database server is small and shared with other Apturo apps: at most 4 connections
        // (2 held for live updates). Its login allows 10, so a deploy's overlap still fits.
        DATABASE_POOL_MAX: '4',
        // The deploy workflow checks /v1/info reports this before calling a deploy done.
        LEDGER_RELEASE: props.imageTag,
        // A quiet link to Apturo in emails and on the sign-in and events pages.
        PROMOTION: 'apturo',
        MAIL_TRANSPORT: 'ses',
        MAIL_FROM: s.mailFrom,
        ...(s.privacyContact ? { PRIVACY_CONTACT: s.privacyContact } : {}),
        AWS_SES_REGION: s.region,
        // Apturo's hosted slalom app reads every uploader with the read token, and signs people in here.
        READ_TOKEN_APP_URL: `https://${e.slalom.host}`,
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSsmParameter(databaseUrl),
        LEDGER_READ_TOKEN: ecs.Secret.fromSsmParameter(readToken),
      },
    });
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['ses:SendEmail', 'ses:SendRawEmail'],
      // A sending identity can have a default configuration set (Apturo's apturo.app does), and
      // SES then checks permission on that too: without it, every email is refused.
      resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`, `arn:aws:ses:${this.region}:${this.account}:configuration-set/*`],
    }));

    const { waker, wakerUrl, sleeper } = wakeAndSleep(this, { shared, prefix, service, host: e.host, what: 'ledger' });
    const { backups, task: backupTask } = nightlyBackup(this, {
      shared, prefix, envName: e.name, app: 'ledger', namespace: 'ApturoLedger', what: 'ledger', databaseUrl, logGroup, securityGroup: shared.tasksSg,
    });
    alarms(this, { shared, prefix, envName: e.name, what: 'ledger', namespace: 'ApturoLedger', logGroupName, targetGroup, waker, sleeper });

    // ---------- the console and the front door ----------
    const { distribution } = frontDoor(this, {
      shared, settings: s, host: e.host, comment: `Apturo ledger (${e.name})`, pagesDir: CONSOLE_DIR, csp: CONSOLE_CSP,
      headersComment: 'The same security headers the ledger sends with its own console',
      wakerUrl,
      // Not /metrics: it stays inside AWS.
      appPaths: ['/v1/*', '/mcp', '/mcp/*', '/health'],
      // site.json: settings the console reads even while the ledger sleeps. Apturo's
      // hosting carries a quiet link to Apturo (ledger-client's promotion.ts).
      extraFiles: [s3deploy.Source.jsonData('site.json', { promotion: 'apturo' })],
    });

    new CfnOutput(this, 'Url', { value: `https://${e.host}` });
    new CfnOutput(this, 'Cluster', { value: shared.cluster.clusterName });
    new CfnOutput(this, 'ServiceName', { value: service.serviceName });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'BackupBucket', { value: backups.bucketName });
    new CfnOutput(this, 'BackupTaskFamily', { value: backupTask.family });
  }
}
