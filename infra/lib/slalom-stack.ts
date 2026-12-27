import { existsSync } from 'node:fs';
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { type LedgerEnv, repoPath, type Settings } from './config.js';
import { readTokenParameter } from './ledger-stack.js';
import { alarms, appService, frontDoor, nightlyBackup, wakeAndSleep } from './parts.js';
import { SLALOM_CSP } from './slalom-headers.js';
import type { SharedStack } from './shared-stack.js';

const WEB_DIR = repoPath('apps', 'slalom-web', 'dist');

export interface SlalomStackProps extends StackProps {
  shared: SharedStack;
  environment: LedgerEnv;
  settings: Settings;
  /** The image tag in the apturo-slalom repository (the commit it was built from). */
  imageTag: string;
}

/**
 * One environment of Apturo's hosted slalom app (docs/hosting-plan.md), beside the ledger and
 * made the same way: its run sheet page on S3, the app on Fargate (0 or 1 containers, woken
 * and put to sleep like the ledger), CloudFront in front of both, a nightly backup and alarms.
 * It reads this environment's ledger with the shared read token, and signs people in with it.
 */
export class SlalomStack extends Stack {
  constructor(scope: Construct, id: string, props: SlalomStackProps) {
    const { shared, environment: e, settings: s } = props;
    super(scope, id, { ...props, env: { account: s.account, region: s.region } });
    if (!existsSync(`${WEB_DIR}/index.html`)) {
      throw new Error('Build the run sheet page first: pnpm --filter "@apturo-timing/slalom-web..." build');
    }
    const host = e.slalom.host;

    // Stored by infra/scripts/create-database.sh <env> slalom.
    const databaseUrl = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'DatabaseUrl', {
      parameterName: `/apturo-slalom/${e.name}/database-url`,
    });
    const readToken = ssm.StringParameter.fromSecureStringParameterAttributes(this, 'ReadToken', {
      parameterName: readTokenParameter(e.name),
    });
    const prefix = `apturo-slalom-${e.name}`;
    const logGroupName = `/apturo-slalom/${e.name}`;
    const { logGroup, task, service, targetGroup } = appService(this, {
      shared, prefix, logGroupName, container: 'slalom', port: 3200,
      repo: shared.slalomRepo, imageTag: props.imageTag, securityGroup: shared.slalomSg, host, priority: e.slalom.priority,
      environment: {
        SLALOM_MODE: 'network',
        SLALOM_PUBLIC_URL: `https://${host}`,
        LEDGER_URL: `https://${e.host}`,
        // The run sheet page is on S3, behind the same address.
        SLALOM_WEB_DIR: 'none',
        // Viewer → CloudFront → load balancer → app: believe the two hops in front.
        TRUST_PROXY: '2',
        // The database server is small and shared: at most 3 connections. Its login allows 10.
        DATABASE_POOL_MAX: '3',
        // The deploy workflow checks /v1/info reports this before calling a deploy done.
        SLALOM_RELEASE: props.imageTag,
        // Emails to paddlers (entered, changed by the organisers), with a quiet link to Apturo.
        PROMOTION: 'apturo',
        MAIL_TRANSPORT: 'ses',
        MAIL_FROM: s.mailFrom,
        ...(s.privacyContact ? { PRIVACY_CONTACT: s.privacyContact } : {}),
        AWS_SES_REGION: s.region,
      },
      secrets: {
        DATABASE_URL: ecs.Secret.fromSsmParameter(databaseUrl),
        LEDGER_KEY: ecs.Secret.fromSsmParameter(readToken),
      },
    });

    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['ses:SendEmail', 'ses:SendRawEmail'],
      // As the ledger's: SES also checks the sending identity's default configuration set.
      resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`, `arn:aws:ses:${this.region}:${this.account}:configuration-set/*`],
    }));

    const { waker, wakerUrl, sleeper } = wakeAndSleep(this, { shared, prefix, service, host, what: 'slalom app' });
    const { backups, task: backupTask } = nightlyBackup(this, {
      shared, prefix, envName: e.name, app: 'slalom', namespace: 'ApturoSlalom', what: 'slalom app', databaseUrl, logGroup,
      securityGroup: shared.slalomSg,
    });
    alarms(this, { shared, prefix, envName: e.name, what: 'slalom app', namespace: 'ApturoSlalom', logGroupName, targetGroup, waker, sleeper });

    const { distribution } = frontDoor(this, {
      shared, settings: s, host, comment: `Apturo slalom (${e.name})`, pagesDir: WEB_DIR, csp: SLALOM_CSP,
      headersComment: 'The same security headers the slalom app sends with its own pages',
      wakerUrl,
      appPaths: ['/v1/*', '/auth/*', '/mcp', '/health'],
    });

    new CfnOutput(this, 'Url', { value: `https://${host}` });
    new CfnOutput(this, 'Cluster', { value: shared.cluster.clusterName });
    new CfnOutput(this, 'ServiceName', { value: service.serviceName });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'BackupBucket', { value: backups.bucketName });
    new CfnOutput(this, 'BackupTaskFamily', { value: backupTask.family });
  }
}
