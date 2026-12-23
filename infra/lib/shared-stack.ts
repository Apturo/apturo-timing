import { Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwactions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import type { Construct } from 'constructs';
import type { Settings } from './config.js';

/**
 * What staging and production share: the image repositories, the ECS cluster, the
 * load balancer (reached only through CloudFront), the ledger's and the slalom app's
 * security groups and their ways into the database, the roles GitHub deploys with, and the alerts
 * (an email topic, the database server's memory alarm and a monthly budget).
 */
export class SharedStack extends Stack {
  readonly vpc: ec2.IVpc;
  readonly repo: ecr.Repository;
  /** Apturo's hosted slalom app: its images and its containers' security group. */
  readonly slalomRepo: ecr.Repository;
  readonly slalomSg: ec2.SecurityGroup;
  readonly cluster: ecs.Cluster;
  readonly listener: elbv2.ApplicationListener;
  readonly tasksSg: ec2.SecurityGroup;
  readonly vpcOrigin: cloudfront.VpcOrigin;
  /** Alarms from every environment go here (and on to the alert email). */
  readonly alerts: sns.Topic;
  /** The load balancer's Availability Zones: the ledger must run in these, or it never gets traffic or health checks. */
  readonly zones: string[];

  constructor(scope: Construct, id: string, s: Settings, props: StackProps = {}) {
    super(scope, id, { ...props, env: { account: s.account, region: s.region } });
    // Looked up, never owned: removing these stacks can't touch the VPC.
    this.vpc = ec2.Vpc.fromLookup(this, 'Vpc', { vpcId: s.vpcId });

    // CloudFront reaches an internal load balancer through a VPC origin, which needs private subnets.
    // Two small ones, with no route to the internet; nothing else uses them.
    const azs = this.vpc.publicSubnets.map((sn) => sn.availabilityZone).sort().slice(0, 2);
    this.zones = azs;
    const privateSubnets = s.privateCidrs.map((cidrBlock, i) =>
      new ec2.PrivateSubnet(this, `LoadBalancerSubnet${i + 1}`, { vpcId: this.vpc.vpcId, availabilityZone: azs[i]!, cidrBlock, mapPublicIpOnLaunch: false }));

    const albSg = new ec2.SecurityGroup(this, 'LoadBalancerSg', {
      vpc: this.vpc, allowAllOutbound: false, description: 'Apturo ledger load balancer: HTTPS from CloudFront only',
    });
    const cloudFront = ec2.PrefixList.fromLookup(this, 'CloudFrontPrefixList', { prefixListName: 'com.amazonaws.global.cloudfront.origin-facing' });
    albSg.addIngressRule(ec2.Peer.prefixList(cloudFront.prefixListId), ec2.Port.tcp(443), 'CloudFront');

    this.tasksSg = new ec2.SecurityGroup(this, 'LedgerSg', { vpc: this.vpc, description: 'Apturo ledger containers' });
    this.tasksSg.addIngressRule(albSg, ec2.Port.tcp(3100), 'From the load balancer');
    albSg.addEgressRule(this.tasksSg, ec2.Port.tcp(3100), 'To the ledger');
    // The only change to anything that already exists: let the ledger into the database server.
    new ec2.CfnSecurityGroupIngress(this, 'DatabaseFromLedger', {
      groupId: s.dbSecurityGroup, ipProtocol: 'tcp', fromPort: 5432, toPort: 5432,
      sourceSecurityGroupId: this.tasksSg.securityGroupId, description: 'Apturo ledger',
    });
    // The slalom app, beside it: its own security group, through the same load balancer to its own database.
    this.slalomSg = new ec2.SecurityGroup(this, 'SlalomSg', { vpc: this.vpc, description: 'Apturo slalom app containers' });
    this.slalomSg.addIngressRule(albSg, ec2.Port.tcp(3200), 'From the load balancer');
    albSg.addEgressRule(this.slalomSg, ec2.Port.tcp(3200), 'To the slalom app');
    new ec2.CfnSecurityGroupIngress(this, 'DatabaseFromSlalom', {
      groupId: s.dbSecurityGroup, ipProtocol: 'tcp', fromPort: 5432, toPort: 5432,
      sourceSecurityGroupId: this.slalomSg.securityGroupId, description: 'Apturo slalom app',
    });

    const alb = new elbv2.ApplicationLoadBalancer(this, 'LoadBalancer', {
      vpc: this.vpc, internetFacing: false, vpcSubnets: { subnets: privateSubnets }, securityGroup: albSg,
      loadBalancerName: 'apturo-ledger',
      // Live streams send a ping every 25 seconds.
      idleTimeout: Duration.seconds(120),
    });
    this.listener = alb.addListener('Https', {
      port: 443,
      certificates: [elbv2.ListenerCertificate.fromArn(s.certRegional)],
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      // Each environment adds a rule for its host name.
      defaultAction: elbv2.ListenerAction.fixedResponse(404, { contentType: 'text/plain', messageBody: 'Not found' }),
      open: false,
    });
    this.vpcOrigin = new cloudfront.VpcOrigin(this, 'LoadBalancerOrigin', {
      endpoint: cloudfront.VpcOriginEndpoint.applicationLoadBalancer(alb),
      vpcOriginName: 'apturo-ledger',
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
    });

    this.cluster = new ecs.Cluster(this, 'Cluster', { vpc: this.vpc, clusterName: 'apturo-ledger' });
    this.repo = new ecr.Repository(this, 'Images', {
      repositoryName: 'apturo-ledger',
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      lifecycleRules: [{ maxImageCount: 50, description: 'Keep the last 50 builds' }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.slalomRepo = new ecr.Repository(this, 'SlalomImages', {
      repositoryName: 'apturo-slalom',
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      lifecycleRules: [{ maxImageCount: 50, description: 'Keep the last 50 builds' }],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ---------- alerts ----------
    this.alerts = new sns.Topic(this, 'Alerts', { topicName: 'apturo-ledger-alerts', displayName: 'Apturo ledger' });
    if (s.alertEmail) this.alerts.addSubscription(new subs.EmailSubscription(s.alertEmail));
    if (s.dbInstance) {
      // The server is small and shared; the ledger adds a few connections (docs/hosting-plan.md).
      const memory = new cloudwatch.Alarm(this, 'DatabaseMemory', {
        alarmName: 'apturo-ledger-database-memory',
        alarmDescription: `The database server ${s.dbInstance} has had under 50 MB free for 15 minutes. If it keeps happening, move it to a db.t4g.small.`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/RDS', metricName: 'FreeableMemory', dimensionsMap: { DBInstanceIdentifier: s.dbInstance },
          statistic: 'Minimum', period: Duration.minutes(5),
        }),
        threshold: 50 * 1024 * 1024, comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        evaluationPeriods: 3, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      memory.addAlarmAction(new cwactions.SnsAction(this.alerts));
      memory.addOkAction(new cwactions.SnsAction(this.alerts));
    }
    if (s.alertEmail) {
      // Everything here is tagged Project=apturo-ledger (bin/app.ts). The tag must be turned on
      // once in Billing → Cost allocation tags before the budget sees any costs.
      const to = [{ subscriptionType: 'EMAIL', address: s.alertEmail }];
      new budgets.CfnBudget(this, 'Budget', {
        budget: {
          budgetName: 'apturo-ledger', budgetType: 'COST', timeUnit: 'MONTHLY',
          budgetLimit: { amount: s.budgetUsd, unit: 'USD' },
          costFilters: { TagKeyValue: ['user:Project$apturo-ledger'] },
        },
        notificationsWithSubscribers: [
          { notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' }, subscribers: to },
          { notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' }, subscribers: to },
        ],
      });
    }

    // GitHub Actions deploys with short-lived credentials (OpenID Connect): one role per
    // environment, trusted only for jobs in that GitHub environment of this repository.
    // githubRepo is as the tokens name it: with immutable subjects, owner@id/repo@id, so a
    // repository later created under the same name can't deploy.
    const github = new iam.OpenIdConnectProvider(this, 'GitHub', {
      url: 'https://token.actions.githubusercontent.com', clientIds: ['sts.amazonaws.com'],
    });
    for (const e of s.envs) {
      const role = new iam.Role(this, `Deploy${e.name === 'staging' ? 'Staging' : 'Production'}`, {
        roleName: `apturo-ledger-deploy-${e.name}`,
        description: `GitHub Actions deploys the ledger to ${e.name}`,
        maxSessionDuration: Duration.hours(1),
        assumedBy: new iam.WebIdentityPrincipal(github.openIdConnectProviderArn, {
          StringEquals: {
            'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
            'token.actions.githubusercontent.com:sub': `repo:${s.githubRepo}:environment:${e.name}`,
          },
        }),
      });
      // cdk deploy works through the roles CDK's bootstrap made.
      role.addToPolicy(new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [`arn:aws:iam::${this.account}:role/cdk-hnb659fds-*-${this.account}-${this.region}`],
      }));
      this.repo.grantPullPush(role);
      this.slalomRepo.grantPullPush(role);
    }
  }
}
