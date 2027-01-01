import { Duration, RemovalPolicy, type Stack } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwactions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type * as ecr from 'aws-cdk-lib/aws-ecr';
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
import type * as ssm from 'aws-cdk-lib/aws-ssm';
import { repoPath, type Settings } from './config.js';
import type { SharedStack } from './shared-stack.js';

/*
 * The pieces every hosted app here is made of (the ledger and the slalom app): a container on
 * Fargate behind the shared load balancer, a waker and a sleeper, a nightly backup, alarms, and
 * CloudFront in front of its pages on S3 and the app. Each makes its constructs directly in the
 * stack with fixed ids, so the ledger's resources keep the names they were first deployed with.
 */

const LAMBDA_DIR = repoPath('infra', 'lambda');
const BACKUP_DIR = repoPath('infra', 'backup');

/** SecureString parameters use the account's default SSM key. */
export function ssmDecrypt(stack: Stack): iam.PolicyStatement {
  return new iam.PolicyStatement({
    actions: ['kms:Decrypt'], resources: [`arn:aws:kms:${stack.region}:${stack.account}:key/*`],
    conditions: { StringEquals: { 'kms:ViaService': `ssm.${stack.region}.amazonaws.com` } },
  });
}

export interface AppServiceProps {
  shared: SharedStack;
  /** e.g. apturo-ledger-staging: names the task family, service and log group. */
  prefix: string;
  logGroupName: string;
  container: string;
  port: number;
  repo: ecr.IRepository;
  imageTag: string;
  securityGroup: ec2.ISecurityGroup;
  environment: Record<string, string>;
  secrets: Record<string, ecs.Secret>;
  host: string;
  priority: number;
}

/** The app's container (0 or 1 of them), and the load balancer rule for its host name. */
export function appService(stack: Stack, p: AppServiceProps) {
  const { shared } = p;
  const logGroup = new logs.LogGroup(stack, 'Logs', {
    logGroupName: p.logGroupName, retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY,
  });
  const task = new ecs.FargateTaskDefinition(stack, 'Task', {
    family: p.prefix,
    cpu: 512,
    memoryLimitMiB: 1024,
    runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
  });
  task.addContainer(p.container, {
    image: ecs.ContainerImage.fromEcrRepository(p.repo, p.imageTag),
    portMappings: [{ containerPort: p.port }],
    logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: p.container }),
    stopTimeout: Duration.seconds(30),
    environment: p.environment,
    secrets: p.secrets,
  });
  task.addToExecutionRolePolicy(ssmDecrypt(stack));

  // No desiredCount: deploys keep whatever it is now (the waker and sleeper set it).
  const service = new ecs.FargateService(stack, 'Service', {
    cluster: shared.cluster,
    serviceName: p.prefix,
    taskDefinition: task,
    // Public subnets with a public address, to reach ECR, SSM and SES without a NAT gateway.
    // Nothing can connect in except the load balancer (see the security group).
    assignPublicIp: true,
    // Only in the load balancer's zones: a task elsewhere is never health-checked, so ECS
    // stops it after the grace period and tries again (slow wake-ups and deploys).
    vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC, availabilityZones: shared.zones },
    securityGroups: [p.securityGroup],
    minHealthyPercent: 100,
    maxHealthyPercent: 200,
    circuitBreaker: { rollback: true },
    healthCheckGracePeriod: Duration.seconds(120),
  });
  const targetGroup = new elbv2.ApplicationTargetGroup(stack, 'Targets', {
    vpc: shared.vpc, port: p.port, protocol: elbv2.ApplicationProtocol.HTTP, targetType: elbv2.TargetType.IP,
    deregistrationDelay: Duration.seconds(15),
    healthCheck: { path: '/health', healthyHttpCodes: '200', interval: Duration.seconds(10), healthyThresholdCount: 2, timeout: Duration.seconds(5) },
  });
  service.attachToApplicationTargetGroup(targetGroup);
  new elbv2.ApplicationListenerRule(stack, 'HostRule', {
    listener: shared.listener, priority: p.priority,
    conditions: [elbv2.ListenerCondition.hostHeaders([p.host])], action: elbv2.ListenerAction.forward([targetGroup]),
  });
  return { logGroup, task, service, targetGroup };
}

/** POST /v1/wake starts the app; every 5 minutes the sleeper stops it once it's been idle long enough. */
export function wakeAndSleep(stack: Stack, p: { shared: SharedStack; prefix: string; service: ecs.FargateService; host: string; what: string }) {
  const code = lambda.Code.fromAsset(LAMBDA_DIR, { exclude: ['*.d.mts'] });
  const ecsAccess = new iam.PolicyStatement({ actions: ['ecs:DescribeServices', 'ecs:UpdateService'], resources: [p.service.serviceArn] });
  const lambdaEnv = { CLUSTER: p.shared.cluster.clusterName, SERVICE: p.service.serviceName };
  const waker = new lambda.Function(stack, 'Waker', {
    functionName: `${p.prefix}-waker`, description: `POST /v1/wake: start the ${p.what} if it is asleep`,
    runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
    code, handler: 'waker.handler', timeout: Duration.seconds(15), environment: lambdaEnv,
    logGroup: new logs.LogGroup(stack, 'WakerLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
  });
  waker.addToRolePolicy(ecsAccess);
  // Open to anyone, like the rest of the site: all it can do is start the app, and the sleeper stops it again.
  const wakerUrl = waker.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

  const sleeper = new lambda.Function(stack, 'Sleeper', {
    functionName: `${p.prefix}-sleeper`, description: `Every 5 minutes: stop the ${p.what} when it has been idle long enough`,
    runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64, memorySize: 256,
    code, handler: 'sleeper.handler', timeout: Duration.seconds(30),
    environment: { ...lambdaEnv, INFO_URL: `https://${p.host}/v1/info` },
    logGroup: new logs.LogGroup(stack, 'SleeperLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
  });
  sleeper.addToRolePolicy(ecsAccess);
  new events.Rule(stack, 'EveryFiveMinutes', { schedule: events.Schedule.rate(Duration.minutes(5)), targets: [new targets.LambdaFunction(sleeper)] });
  return { waker, wakerUrl, sleeper };
}

/**
 * A pg_dump of the app's database each night, on top of the server's own 7 days of backups,
 * so one race can be checked or restored without restoring the whole server.
 */
export function nightlyBackup(stack: Stack, p: {
  shared: SharedStack; prefix: string; envName: string; app: string; namespace: string; what: string;
  databaseUrl: ssm.IStringParameter; logGroup: logs.ILogGroup; securityGroup: ec2.ISecurityGroup;
}) {
  const backups = new s3.Bucket(stack, 'Backups', {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
    lifecycleRules: [{ expiration: Duration.days(p.envName === 'production' ? 90 : 14) }],
    // Kept if the stack is ever removed: it's the last copy of the times.
    removalPolicy: RemovalPolicy.RETAIN,
  });
  const task = new ecs.FargateTaskDefinition(stack, 'BackupTask', {
    family: `${p.prefix}-backup`,
    cpu: 256,
    memoryLimitMiB: 512,
    runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
  });
  // The ledger's backups were the first, and keep their names and metrics as they were.
  const extra: Record<string, string> = p.app === 'ledger' ? {} : { APP: p.app, METRIC_NAMESPACE: p.namespace };
  task.addContainer('backup', {
    image: ecs.ContainerImage.fromAsset(BACKUP_DIR, { platform: Platform.LINUX_ARM64 }),
    logging: ecs.LogDrivers.awsLogs({ logGroup: p.logGroup, streamPrefix: 'backup' }),
    environment: { BUCKET: backups.bucketName, ENV_NAME: p.envName, AWS_DEFAULT_REGION: stack.region, ...extra },
    secrets: { DATABASE_URL: ecs.Secret.fromSsmParameter(p.databaseUrl) },
  });
  task.addToExecutionRolePolicy(ssmDecrypt(stack));
  backups.grantPut(task.taskRole);
  task.addToTaskRolePolicy(new iam.PolicyStatement({
    actions: ['cloudwatch:PutMetricData'], resources: ['*'],
    conditions: { StringEquals: { 'cloudwatch:namespace': p.namespace } },
  }));
  new events.Rule(stack, 'Nightly', {
    description: `Back up the ${p.envName} ${p.what}'s database`,
    // 14:00 UTC: 2 or 3 in the morning in New Zealand. pg_dump reads a snapshot, so a race still running isn't disturbed.
    schedule: events.Schedule.cron({ minute: '0', hour: '14' }),
    targets: [new targets.EcsTask({
      cluster: p.shared.cluster, taskDefinition: task,
      assignPublicIp: true, subnetSelection: { subnetType: ec2.SubnetType.PUBLIC }, securityGroups: [p.securityGroup],
    })],
  });
  return { backups, task };
}

/** Alarms by email, through the shared topic. */
export function alarms(stack: Stack, p: {
  shared: SharedStack; prefix: string; envName: string; what: string; namespace: string; logGroupName: string;
  targetGroup: elbv2.ApplicationTargetGroup; waker: lambda.Function; sleeper: lambda.Function;
}) {
  const alarm = (id: string, description: string, props: Omit<cloudwatch.AlarmProps, 'alarmName' | 'alarmDescription'>) => {
    const a = new cloudwatch.Alarm(stack, id, { alarmName: `${p.prefix}-${id.replace(/[A-Z]/g, (c, i: number) => (i ? '-' : '') + c.toLowerCase())}`, alarmDescription: description, ...props });
    a.addAlarmAction(new cwactions.SnsAction(p.shared.alerts));
    a.addOkAction(new cwactions.SnsAction(p.shared.alerts));
    return a;
  };
  const atLeastOne = { threshold: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD };
  const The = `The ${p.envName} ${p.what}`;
  alarm('Unhealthy', `${The} has been awake but failing its health check for 5 minutes (it can't reach its database, or won't start).`, {
    metric: p.targetGroup.metrics.unhealthyHostCount({ statistic: 'Maximum', period: Duration.minutes(1) }),
    ...atLeastOne, evaluationPeriods: 5, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  });
  alarm('WakeFailing', `Waking the ${p.envName} ${p.what} failed: people${p.what === 'ledger' ? ' and uploaders' : ''} may be stuck on "Starting".`, {
    metric: p.waker.metricErrors({ statistic: 'Sum', period: Duration.minutes(5) }),
    ...atLeastOne, evaluationPeriods: 1, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  });
  alarm('SleepFailing', `${The}'s sleeper has failed for 15 minutes, so it may never go back to sleep (and costs more).`, {
    metric: p.sleeper.metricErrors({ statistic: 'Sum', period: Duration.minutes(5) }),
    ...atLeastOne, evaluationPeriods: 3, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  });
  // Missing counts as failing: no backup at all for 30 hours is what this is for.
  alarm('BackupMissing', `No backup of the ${p.envName} ${p.what}'s database has worked for 30 hours. See the backup lines in the ${p.logGroupName} logs.`, {
    metric: new cloudwatch.Metric({ namespace: p.namespace, metricName: 'BackupSucceeded', dimensionsMap: { Environment: p.envName }, statistic: 'Sum', period: Duration.hours(6) }),
    threshold: 1, comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
    evaluationPeriods: 5, treatMissingData: cloudwatch.TreatMissingData.BREACHING,
  });
}

/**
 * The app's address: CloudFront with its pages from S3 (so they load, and can say "Starting",
 * while the app sleeps), POST /v1/wake to the waker, and the app's own paths to the load balancer.
 * Without an app (the website) it's only the pages, and an address that isn't one gets the first
 * page with a 404.
 */
export function frontDoor(stack: Stack, p: {
  settings: Settings; host: string; comment: string; pagesDir: string; csp: string;
  app?: { shared: SharedStack; wakerUrl: lambda.FunctionUrl; paths: string[] }; extraFiles?: s3deploy.ISource[]; headersComment: string;
}) {
  const bucket = new s3.Bucket(stack, 'Console', {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
    removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true,
  });
  const headers = new cloudfront.ResponseHeadersPolicy(stack, 'ConsoleHeaders', {
    comment: p.headersComment,
    securityHeadersBehavior: {
      contentSecurityPolicy: { contentSecurityPolicy: p.csp, override: true },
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
  const appBehaviors = (app: NonNullable<typeof p.app>): Record<string, cloudfront.BehaviorOptions> => {
    const appOrigin = origins.VpcOrigin.withVpcOrigin(app.shared.vpcOrigin, {
      // The load balancer's certificate is for this name; the Host header says which app and environment.
      domainName: p.host,
      readTimeout: Duration.seconds(60),
      keepaliveTimeout: Duration.seconds(60),
    });
    const toApp: cloudfront.BehaviorOptions = {
      origin: appOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
    };
    return {
      '/v1/wake': {
        origin: new origins.FunctionUrlOrigin(app.wakerUrl),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      },
      ...Object.fromEntries(app.paths.map((path) => [path, toApp])),
    };
  };
  const distribution = new cloudfront.Distribution(stack, 'Site', {
    comment: p.comment,
    domainNames: [p.host],
    certificate: acm.Certificate.fromCertificateArn(stack, 'Certificate', p.settings.certCloudFront),
    defaultRootObject: 'index.html',
    httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
    priceClass: cloudfront.PriceClass.PRICE_CLASS_ALL,
    defaultBehavior: {
      origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: headers,
    },
    ...(p.app ? { additionalBehaviors: appBehaviors(p.app) } : {
      // S3 answers 403 for a file that isn't there.
      errorResponses: [{ httpStatus: 403, responseHttpStatus: 404, responsePagePath: '/index.html' }],
    }),
  });
  new s3deploy.BucketDeployment(stack, 'ConsoleFiles', {
    sources: [s3deploy.Source.asset(p.pagesDir), ...(p.extraFiles ?? [])],
    destinationBucket: bucket,
    distribution,
    distributionPaths: ['/*'],
    // Small files: browsers check for a newer copy each time (cheap with ETags).
    cacheControl: [s3deploy.CacheControl.noCache()],
    memoryLimit: 512,
  });

  const zone = route53.HostedZone.fromHostedZoneAttributes(stack, 'Zone', { hostedZoneId: p.settings.zoneId, zoneName: p.settings.zoneName });
  const alias = route53.RecordTarget.fromAlias(new r53targets.CloudFrontTarget(distribution));
  new route53.ARecord(stack, 'Address', { zone, recordName: p.host, target: alias });
  new route53.AaaaRecord(stack, 'AddressV6', { zone, recordName: p.host, target: alias });
  return { distribution };
}
