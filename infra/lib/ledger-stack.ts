import { existsSync } from 'node:fs';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwactions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as r53targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { type LedgerEnv, repoPath, type Settings } from './config.js';
import { CONSOLE_CSP } from './console-headers.js';
import type { SharedStack } from './shared-stack.js';

const LAMBDA_DIR = repoPath('infra', 'lambda');
const BACKUP_DIR = repoPath('infra', 'backup');
const CONSOLE_DIR = repoPath('apps', 'ledger-console', 'dist');

export interface LedgerStackProps extends StackProps {
  shared: SharedStack;
  ledger: LedgerEnv;
  settings: Settings;
  /** The image tag in the shared repository (the commit it was built from). */
  imageTag: string;
}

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
    const logGroup = new logs.LogGroup(this, 'Logs', {
      logGroupName: `/apturo-ledger/${e.name}`, retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY,
    });
    const task = new ecs.FargateTaskDefinition(this, 'Task', {
      family: `apturo-ledger-${e.name}`,
      cpu: 512,
      memoryLimitMiB: 1024,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    task.addContainer('ledger', {
      image: ecs.ContainerImage.fromEcrRepository(shared.repo, props.imageTag),
      portMappings: [{ containerPort: 3100 }],
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'ledger' }),
      stopTimeout: Duration.seconds(30),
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
        AWS_SES_REGION: s.region,
      },
      secrets: { DATABASE_URL: ecs.Secret.fromSsmParameter(databaseUrl) },
    });
    // SecureString parameters use the account's default SSM key.
    const ssmDecrypt = new iam.PolicyStatement({
      actions: ['kms:Decrypt'], resources: [`arn:aws:kms:${this.region}:${this.account}:key/*`],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${this.region}.amazonaws.com` } },
    });
    task.addToExecutionRolePolicy(ssmDecrypt);
    task.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['ses:SendEmail', 'ses:SendRawEmail'],
      // A sending identity can have a default configuration set (Apturo's apturo.app does), and
      // SES then checks permission on that too: without it, every email is refused.
      resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`, `arn:aws:ses:${this.region}:${this.account}:configuration-set/*`],
    }));

    // No desiredCount: deploys keep whatever it is now (the waker and sleeper set it).
    const service = new ecs.FargateService(this, 'Service', {
      cluster: shared.cluster,
      serviceName: `apturo-ledger-${e.name}`,
      taskDefinition: task,
      // Public subnets with a public address, to reach ECR, SSM and SES without a NAT gateway.
      // Nothing can connect in except the load balancer (see the security group).
      assignPublicIp: true,
      // Only in the load balancer's zones: a task elsewhere is never health-checked, so ECS
      // stops it after the grace period and tries again (slow wake-ups and deploys).
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC, availabilityZones: shared.zones },
      securityGroups: [shared.tasksSg],
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { rollback: true },
      healthCheckGracePeriod: Duration.seconds(120),
    });
    const targetGroup = new elbv2.ApplicationTargetGroup(this, 'Targets', {
      vpc: shared.vpc, port: 3100, protocol: elbv2.ApplicationProtocol.HTTP, targetType: elbv2.TargetType.IP,
      deregistrationDelay: Duration.seconds(15),
      healthCheck: { path: '/health', healthyHttpCodes: '200', interval: Duration.seconds(10), healthyThresholdCount: 2, timeout: Duration.seconds(5) },
    });
    service.attachToApplicationTargetGroup(targetGroup);
    new elbv2.ApplicationListenerRule(this, 'HostRule', {
      listener: shared.listener, priority: e.priority,
      conditions: [elbv2.ListenerCondition.hostHeaders([e.host])], action: elbv2.ListenerAction.forward([targetGroup]),
    });

    // ---------- waking and sleeping ----------
    const code = lambda.Code.fromAsset(LAMBDA_DIR, { exclude: ['*.d.mts'] });
    const ecsAccess = new iam.PolicyStatement({ actions: ['ecs:DescribeServices', 'ecs:UpdateService'], resources: [service.serviceArn] });
    const lambdaEnv = { CLUSTER: shared.cluster.clusterName, SERVICE: service.serviceName };
    const waker = new lambda.Function(this, 'Waker', {
      functionName: `apturo-ledger-${e.name}-waker`, description: 'POST /v1/wake: start the ledger if it is asleep',
      runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
      code, handler: 'waker.handler', timeout: Duration.seconds(15), environment: lambdaEnv,
      logGroup: new logs.LogGroup(this, 'WakerLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
    });
    waker.addToRolePolicy(ecsAccess);
    // Open to anyone, like the rest of the site: all it can do is start the ledger, and the sleeper stops it again.
    const wakerUrl = waker.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    const sleeper = new lambda.Function(this, 'Sleeper', {
      functionName: `apturo-ledger-${e.name}-sleeper`, description: 'Every 5 minutes: stop the ledger when it has been idle long enough',
      runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
      code, handler: 'sleeper.handler', timeout: Duration.seconds(30),
      environment: { ...lambdaEnv, INFO_URL: `https://${e.host}/v1/info` },
      logGroup: new logs.LogGroup(this, 'SleeperLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
    });
    sleeper.addToRolePolicy(ecsAccess);
    new events.Rule(this, 'EveryFiveMinutes', { schedule: events.Schedule.rate(Duration.minutes(5)), targets: [new targets.LambdaFunction(sleeper)] });

    // ---------- the nightly backup ----------
    // A pg_dump of this environment's database, on top of the server's own 7 days of backups,
    // so one race can be checked or restored without restoring the whole server.
    const backupDays = e.name === 'production' ? 90 : 14;
    const backups = new s3.Bucket(this, 'Backups', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(backupDays) }],
      // Kept if the stack is ever removed: it's the last copy of the times.
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const backupTask = new ecs.FargateTaskDefinition(this, 'BackupTask', {
      family: `apturo-ledger-${e.name}-backup`,
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    backupTask.addContainer('backup', {
      image: ecs.ContainerImage.fromAsset(BACKUP_DIR, { platform: Platform.LINUX_ARM64 }),
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'backup' }),
      environment: { BUCKET: backups.bucketName, ENV_NAME: e.name, AWS_DEFAULT_REGION: this.region },
      secrets: { DATABASE_URL: ecs.Secret.fromSsmParameter(databaseUrl) },
    });
    backupTask.addToExecutionRolePolicy(ssmDecrypt);
    backups.grantPut(backupTask.taskRole);
    backupTask.addToTaskRolePolicy(new iam.PolicyStatement({
      actions: ['cloudwatch:PutMetricData'], resources: ['*'],
      conditions: { StringEquals: { 'cloudwatch:namespace': 'ApturoLedger' } },
    }));
    new events.Rule(this, 'Nightly', {
      description: `Back up the ${e.name} ledger's database`,
      // 14:00 UTC: 2 or 3 in the morning in New Zealand. pg_dump reads a snapshot, so a race still running isn't disturbed.
      schedule: events.Schedule.cron({ minute: '0', hour: '14' }),
      targets: [new targets.EcsTask({
        cluster: shared.cluster, taskDefinition: backupTask,
        assignPublicIp: true, subnetSelection: { subnetType: ec2.SubnetType.PUBLIC }, securityGroups: [shared.tasksSg],
      })],
    });

    // ---------- alarms (by email, through the shared topic) ----------
    const alarm = (id: string, description: string, props: Omit<cloudwatch.AlarmProps, 'alarmName' | 'alarmDescription'>) => {
      const a = new cloudwatch.Alarm(this, id, { alarmName: `apturo-ledger-${e.name}-${id.replace(/[A-Z]/g, (c, i: number) => (i ? '-' : '') + c.toLowerCase())}`, alarmDescription: description, ...props });
      a.addAlarmAction(new cwactions.SnsAction(shared.alerts));
      a.addOkAction(new cwactions.SnsAction(shared.alerts));
      return a;
    };
    const atLeastOne = { threshold: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD };
    alarm('Unhealthy', `The ${e.name} ledger has been awake but failing its health check for 5 minutes (it can't reach its database, or won't start).`, {
      metric: targetGroup.metrics.unhealthyHostCount({ statistic: 'Maximum', period: Duration.minutes(1) }),
      ...atLeastOne, evaluationPeriods: 5, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    alarm('WakeFailing', `Waking the ${e.name} ledger failed: people and uploaders may be stuck on "Starting".`, {
      metric: waker.metricErrors({ statistic: 'Sum', period: Duration.minutes(5) }),
      ...atLeastOne, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    alarm('SleepFailing', `The ${e.name} ledger's sleeper has failed for 15 minutes, so it may never go back to sleep (and costs more).`, {
      metric: sleeper.metricErrors({ statistic: 'Sum', period: Duration.minutes(5) }),
      ...atLeastOne, evaluationPeriods: 3, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    // Missing counts as failing: no backup at all for 30 hours is what this is for.
    alarm('BackupMissing', `No backup of the ${e.name} ledger's database has worked for 30 hours. See the backup lines in the /apturo-ledger/${e.name} logs.`, {
      metric: new cloudwatch.Metric({ namespace: 'ApturoLedger', metricName: 'BackupSucceeded', dimensionsMap: { Environment: e.name }, statistic: 'Sum', period: Duration.hours(6) }),
      threshold: 1, comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 5, treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });

    // ---------- the console and the front door ----------
    const bucket = new s3.Bucket(this, 'Console', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true,
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'ConsoleHeaders', {
      comment: 'The same security headers the ledger sends with its own console',
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: CONSOLE_CSP, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
          { header: 'Cross-Origin-Resource-Policy', value: 'same-origin', override: true },
          { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()', override: true },
        ],
      },
    });
    const ledgerOrigin = origins.VpcOrigin.withVpcOrigin(shared.vpcOrigin, {
      // The load balancer's certificate is for this name; the Host header says which environment.
      domainName: e.host,
      readTimeout: Duration.seconds(60),
      keepaliveTimeout: Duration.seconds(60),
    });
    const toLedger: cloudfront.BehaviorOptions = {
      origin: ledgerOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
    };
    const distribution = new cloudfront.Distribution(this, 'Site', {
      comment: `Apturo ledger (${e.name})`,
      domainNames: [e.host],
      certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', s.certCloudFront),
      defaultRootObject: 'index.html',
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_ALL,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
      },
      additionalBehaviors: {
        '/v1/wake': {
          origin: new origins.FunctionUrlOrigin(wakerUrl),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
        '/v1/*': toLedger,
        '/mcp': toLedger,
        '/mcp/*': toLedger,
        '/health': toLedger,
        // Not /metrics: it stays inside AWS.
      },
    });
    new s3deploy.BucketDeployment(this, 'ConsoleFiles', {
      // site.json: settings the console reads even while the ledger sleeps. Apturo's
      // hosting carries a quiet link to Apturo (ledger-client's promotion.ts).
      sources: [s3deploy.Source.asset(CONSOLE_DIR), s3deploy.Source.jsonData('site.json', { promotion: 'apturo' })],
      destinationBucket: bucket,
      distribution,
      distributionPaths: ['/*'],
      // Small files: browsers check for a newer copy each time (cheap with ETags).
      cacheControl: [s3deploy.CacheControl.noCache()],
      memoryLimit: 512,
    });

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', { hostedZoneId: s.zoneId, zoneName: s.zoneName });
    const alias = route53.RecordTarget.fromAlias(new r53targets.CloudFrontTarget(distribution));
    new route53.ARecord(this, 'Address', { zone, recordName: e.host, target: alias });
    new route53.AaaaRecord(this, 'AddressV6', { zone, recordName: e.host, target: alias });

    new CfnOutput(this, 'Url', { value: `https://${e.host}` });
    new CfnOutput(this, 'Cluster', { value: shared.cluster.clusterName });
    new CfnOutput(this, 'ServiceName', { value: service.serviceName });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'BackupBucket', { value: backups.bucketName });
    new CfnOutput(this, 'BackupTaskFamily', { value: backupTask.family });
  }
}
