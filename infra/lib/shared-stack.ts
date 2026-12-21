import { Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import type { Settings } from './config.js';

/**
 * What staging and production share: the image repository, the ECS cluster, the
 * load balancer (reached only through CloudFront), the ledger's security group
 * and its way into the database, and the roles GitHub deploys with.
 */
export class SharedStack extends Stack {
  readonly vpc: ec2.IVpc;
  readonly repo: ecr.Repository;
  readonly cluster: ecs.Cluster;
  readonly listener: elbv2.ApplicationListener;
  readonly tasksSg: ec2.SecurityGroup;
  readonly vpcOrigin: cloudfront.VpcOrigin;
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
    }
  }
}
