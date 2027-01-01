import { readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadSettings } from '../lib/config.js';
import { CONSOLE_CSP } from '../lib/console-headers.js';
import { LedgerStack } from '../lib/ledger-stack.js';
import { SharedStack } from '../lib/shared-stack.js';
import { SLALOM_CSP } from '../lib/slalom-headers.js';
import { SlalomStack } from '../lib/slalom-stack.js';
import { WebsiteStack } from '../lib/website-stack.js';

const env = {
  APTURO_ACCOUNT: '123456789012', APTURO_REGION: 'us-west-2', APTURO_VPC_ID: 'vpc-12345',
  APTURO_PRIVATE_CIDRS: '10.0.64.0/20,10.0.80.0/20', APTURO_DB_SECURITY_GROUP: 'sg-db',
  APTURO_ZONE_ID: 'Z1', APTURO_ZONE_NAME: 'example.org',
  APTURO_CERT_CLOUDFRONT: 'arn:aws:acm:us-east-1:123456789012:certificate/a', APTURO_CERT_REGIONAL: 'arn:aws:acm:us-west-2:123456789012:certificate/b',
  APTURO_MAIL_FROM: 'Timing <timing@example.org>', APTURO_GITHUB_REPO: 'Apturo@371644791/apturo-timing@1505019493',
  APTURO_ALERT_EMAIL: 'alerts@example.org', APTURO_DB_INSTANCE: 'db-1', APTURO_BUDGET_USD: '40',
};
const settings = loadSettings(env);

// Like the real VPC: public subnets in four zones (made-up IDs).
const ZONES = ['us-west-2a', 'us-west-2b', 'us-west-2c', 'us-west-2d'];
const vpcLookup = {
  vpcId: 'vpc-12345', vpcCidrBlock: '10.0.0.0/16', ownerAccountId: '123456789012', availabilityZones: [],
  subnetGroups: [{
    name: 'Public', type: 'Public',
    subnets: ZONES.map((availabilityZone, i) => ({ subnetId: `subnet-pub${i}`, cidr: `10.0.${i * 16}.0/20`, availabilityZone, routeTableId: 'rtb-1' })),
  }],
};

function synth(s = settings) {
  const app = new App({ context: {
    '@aws-cdk/aws-ecs:removeDefaultDesiredCount': true,
    'vpc-provider:account=123456789012:filter.vpc-id=vpc-12345:region=us-west-2:returnAsymmetricSubnets=true': vpcLookup,
  } });
  const shared = new SharedStack(app, 'Shared', s);
  const staging = new LedgerStack(app, 'Staging', { shared, ledger: s.envs[0]!, settings: s, imageTag: 'abc123' });
  const production = new LedgerStack(app, 'Production', { shared, ledger: s.envs[1]!, settings: s, imageTag: 'abc123' });
  const slalomStaging = new SlalomStack(app, 'SlalomStaging', { shared, environment: s.envs[0]!, settings: s, imageTag: 'abc123' });
  const slalomProduction = new SlalomStack(app, 'SlalomProduction', { shared, environment: s.envs[1]!, settings: s, imageTag: 'abc123' });
  const website = new WebsiteStack(app, 'WebsiteProduction', { environment: s.envs[1]!, settings: s, release: 'abc123' });
  return {
    website: Template.fromStack(website),
    shared: Template.fromStack(shared), staging: Template.fromStack(staging), production: Template.fromStack(production),
    slalomStaging: Template.fromStack(slalomStaging), slalomProduction: Template.fromStack(slalomProduction),
  };
}

describe('the hosted ledger', () => {
  const t = synth();

  it("runs the ledger only in the load balancer's zones, where it gets health checks", () => {
    const lb = Object.values(t.shared.findResources('AWS::ElasticLoadBalancingV2::LoadBalancer'))[0] as { Properties: { Subnets: { Ref: string }[] } };
    const lbZones = lb.Properties.Subnets.map((s) => (t.shared.toJSON().Resources[s.Ref].Properties as { AvailabilityZone: string }).AvailabilityZone);
    expect(lbZones.sort()).toEqual(['us-west-2a', 'us-west-2b']);
    const svc = Object.values(t.staging.findResources('AWS::ECS::Service'))[0] as { Properties: { NetworkConfiguration: { AwsvpcConfiguration: { Subnets: string[] } } } };
    expect(svc.Properties.NetworkConfiguration.AwsvpcConfiguration.Subnets.sort()).toEqual(['subnet-pub0', 'subnet-pub1']);
  });

  it("leaves the ledger's running count to the waker and sleeper", () => {
    const svc = Object.values(t.staging.findResources('AWS::ECS::Service'))[0] as { Properties: Record<string, unknown> };
    expect(svc.Properties.DesiredCount).toBeUndefined();
  });

  it('gives both apps the privacy contact, and leaves it out when there is none', () => {
    const contact = (x: Template) => Object.values(x.findResources('AWS::ECS::TaskDefinition'))
      .flatMap((d) => (d as { Properties: { ContainerDefinitions: { Environment?: { Name: string; Value: string }[] }[] } }).Properties.ContainerDefinitions)
      .flatMap((c) => c.Environment ?? []).filter((e) => e.Name === 'PRIVACY_CONTACT').map((e) => e.Value);
    const set = synth(loadSettings({ ...env, APTURO_PRIVACY_CONTACT: 'privacy@example.org' }));
    for (const x of [set.staging, set.production, set.slalomStaging, set.slalomProduction]) expect(contact(x)).toEqual(['privacy@example.org']);
    for (const x of [t.staging, t.slalomProduction]) expect(contact(x)).toEqual([]);
  });

  it('runs the ledger in network mode at its own address, with the console served separately', () => {
    t.staging.hasResourceProperties('AWS::ECS::TaskDefinition', {
      RuntimePlatform: { CpuArchitecture: 'ARM64' },
      ContainerDefinitions: [Match.objectLike({
        Image: Match.anyValue(),
        Environment: Match.arrayWith([
          { Name: 'LEDGER_MODE', Value: 'network' },
          { Name: 'PUBLIC_URL', Value: 'https://ledger-staging.example.org' },
          { Name: 'SIGNUP', Value: 'invite' },
          { Name: 'LEDGER_CONSOLE_DIR', Value: 'none' },
          { Name: 'DATABASE_POOL_MAX', Value: '4' },
          { Name: 'LEDGER_RELEASE', Value: 'abc123' },
          { Name: 'PROMOTION', Value: 'apturo' },
          { Name: 'READ_TOKEN_APP_URL', Value: 'https://slalom-staging.example.org' },
        ]),
        Secrets: [Match.objectLike({ Name: 'DATABASE_URL' }), Match.objectLike({ Name: 'LEDGER_READ_TOKEN' })],
      })],
    });
  });

  it('sends /v1/wake to the waker and the API to the ledger, but not /metrics', () => {
    const dist = Object.values(t.staging.findResources('AWS::CloudFront::Distribution'))[0] as { Properties: { DistributionConfig: { CacheBehaviors: { PathPattern: string }[] } } };
    const paths = dist.Properties.DistributionConfig.CacheBehaviors.map((b) => b.PathPattern);
    expect(paths.indexOf('/v1/wake')).toBeLessThan(paths.indexOf('/v1/*'));
    expect(paths).toEqual(expect.arrayContaining(['/v1/wake', '/v1/*', '/mcp', '/mcp/*', '/health']));
    expect(paths.some((p) => p.startsWith('/metrics'))).toBe(false);
  });

  it('keeps the load balancer internal, and lets only CloudFront in', () => {
    t.shared.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
    const ingress = Object.values(t.shared.findResources('AWS::EC2::SecurityGroupIngress')).map((r) => (r as { Properties: Record<string, unknown> }).Properties);
    expect(ingress.filter((i) => i.FromPort === 443)).toEqual([expect.objectContaining({ SourcePrefixListId: expect.anything() })]);
    expect(ingress.some((i) => i.CidrIp === '0.0.0.0/0')).toBe(false);
  });

  it('lets GitHub deploy only from the matching environment of this repository', () => {
    t.shared.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'apturo-ledger-deploy-production',
      AssumeRolePolicyDocument: { Statement: [Match.objectLike({
        Condition: { StringEquals: Match.objectLike({ 'token.actions.githubusercontent.com:sub': 'repo:Apturo@371644791/apturo-timing@1505019493:environment:production' }) },
      })] },
    });
  });

  it("sends the console the same Content Security Policy as the ledger's own", () => {
    const src = readFileSync(new URL('../../apps/ledger/src/common/security-headers.ts', import.meta.url), 'utf8');
    const ledgerCsp = [...src.matchAll(/^\s*"([^"]+)",?$/gm)].map((m) => m[1]).join('; ');
    expect(CONSOLE_CSP).toBe(ledgerCsp);
  });

  it('backs up each database nightly to its own bucket, kept 90 days in production', () => {
    for (const [tpl, days] of [[t.staging, 14], [t.production, 90]] as const) {
      tpl.hasResourceProperties('AWS::Events::Rule', {
        ScheduleExpression: 'cron(0 14 * * ? *)',
        Targets: [Match.objectLike({ EcsParameters: Match.objectLike({ LaunchType: 'FARGATE', NetworkConfiguration: { AwsVpcConfiguration: Match.objectLike({ AssignPublicIp: 'ENABLED' }) } }) })],
      });
      tpl.hasResource('AWS::S3::Bucket', {
        DeletionPolicy: 'Retain',
        Properties: Match.objectLike({ LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: days, Status: 'Enabled' })] } }),
      });
    }
    t.production.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Family: 'apturo-ledger-production-backup',
      ContainerDefinitions: [Match.objectLike({
        Environment: Match.arrayWith([{ Name: 'ENV_NAME', Value: 'production' }]),
        Secrets: [Match.objectLike({ Name: 'DATABASE_URL' })],
      })],
    });
  });

  it('emails an alarm when the ledger is unhealthy, waking or sleeping fails, or a backup is missing', () => {
    const topic = Object.keys(t.shared.findResources('AWS::SNS::Topic'))[0]!;
    t.shared.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'alerts@example.org', TopicArn: { Ref: topic } });
    const alarms = t.production.findResources('AWS::CloudWatch::Alarm');
    const names = Object.values(alarms).map((a) => (a as { Properties: { AlarmName: string } }).Properties.AlarmName).sort();
    expect(names).toEqual(['apturo-ledger-production-backup-missing', 'apturo-ledger-production-sleep-failing',
      'apturo-ledger-production-unhealthy', 'apturo-ledger-production-wake-failing']);
    for (const a of Object.values(alarms) as { Properties: { AlarmActions: unknown[]; OKActions: unknown[] } }[]) {
      expect(a.Properties.AlarmActions).toHaveLength(1);
      expect(a.Properties.OKActions).toHaveLength(1);
    }
    t.production.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'apturo-ledger-production-backup-missing', MetricName: 'BackupSucceeded', Namespace: 'ApturoLedger',
      Dimensions: [{ Name: 'Environment', Value: 'production' }], TreatMissingData: 'breaching',
    });
  });

  it("watches the database server's memory and keeps a monthly budget for what's tagged as the ledger", () => {
    t.shared.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'FreeableMemory', Dimensions: [{ Name: 'DBInstanceIdentifier', Value: 'db-1' }], Threshold: 50 * 1024 * 1024,
    });
    t.shared.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 40, Unit: 'USD' }, CostFilters: { TagKeyValue: ['user:Project$apturo-ledger'] } }),
    });
  });

  it('leaves out the email, memory alarm and budget when they are not set', () => {
    const bare = synth(loadSettings({ ...Object.fromEntries(Object.entries(env).filter(([k]) => !/ALERT|DB_INSTANCE|BUDGET/.test(k))) }));
    bare.shared.resourceCountIs('AWS::SNS::Topic', 1);
    bare.shared.resourceCountIs('AWS::SNS::Subscription', 0);
    bare.shared.resourceCountIs('AWS::Budgets::Budget', 0);
    bare.shared.resourceCountIs('AWS::CloudWatch::Alarm', 0);
  });

  it("may send email as the domain's identity, through its configuration set if it has one", () => {
    const policies = Object.values(t.production.findResources('AWS::IAM::Policy')) as { Properties: { PolicyDocument: { Statement: { Action: unknown; Resource: unknown }[] } } }[];
    const ses = policies.flatMap((p) => p.Properties.PolicyDocument.Statement).find((st) => JSON.stringify(st.Action).includes('ses:SendEmail'))!;
    const resources = JSON.stringify(ses.Resource);
    expect(resources).toContain(':identity/*');
    expect(resources).toContain(':configuration-set/*');
  });
});

describe('the hosted slalom app', () => {
  const t = synth();
  const containerEnv = (tpl: Template) => {
    const td = Object.values(tpl.findResources('AWS::ECS::TaskDefinition')).find((r) => !(r as { Properties: { Family: string } }).Properties.Family.endsWith('-backup')) as
      { Properties: { ContainerDefinitions: { Environment: { Name: string; Value: string }[]; Secrets: { Name: string; ValueFrom: unknown }[] }[] } };
    const c = td.Properties.ContainerDefinitions[0]!;
    return { env: Object.fromEntries(c.Environment.map((e) => [e.Name, e.Value])), secrets: c.Secrets };
  };

  it("runs in network mode at its own address, reading this environment's ledger with the shared read token", () => {
    const { env: e, secrets } = containerEnv(t.slalomStaging);
    expect(e).toMatchObject({
      SLALOM_MODE: 'network', SLALOM_PUBLIC_URL: 'https://slalom-staging.example.org', LEDGER_URL: 'https://ledger-staging.example.org',
      SLALOM_WEB_DIR: 'none', TRUST_PROXY: '2', SLALOM_RELEASE: 'abc123',
    });
    expect(containerEnv(t.slalomProduction).env).toMatchObject({ SLALOM_PUBLIC_URL: 'https://slalom.example.org', LEDGER_URL: 'https://ledger.example.org' });
    const token = (tpl: Template, name: string) => JSON.stringify(containerEnv(tpl).secrets.find((x) => x.Name === name)?.ValueFrom);
    expect(token(t.slalomStaging, 'LEDGER_KEY')).toContain('parameter/apturo-ledger/staging/read-token');
    expect(token(t.staging, 'LEDGER_READ_TOKEN')).toContain('parameter/apturo-ledger/staging/read-token');
    expect(token(t.slalomStaging, 'DATABASE_URL')).toContain('parameter/apturo-slalom/staging/database-url');
    expect(secrets.map((x) => x.Name).sort()).toEqual(['DATABASE_URL', 'LEDGER_KEY']);
  });

  it('emails paddlers through SES, with the quiet Apturo line', () => {
    expect(containerEnv(t.slalomProduction).env).toMatchObject({ MAIL_TRANSPORT: 'ses', PROMOTION: 'apturo', AWS_SES_REGION: expect.any(String), MAIL_FROM: expect.any(String) });
    const policies = Object.values(t.slalomProduction.findResources('AWS::IAM::Policy')) as { Properties: { PolicyDocument: { Statement: { Action: unknown; Resource: unknown }[] } } }[];
    const ses = policies.flatMap((p) => p.Properties.PolicyDocument.Statement).find((st) => JSON.stringify(st.Action).includes('ses:SendEmail'))!;
    expect(JSON.stringify(ses.Resource)).toContain(':configuration-set/*');
  });

  it('sleeps and wakes like the ledger, in its own service', () => {
    const svc = Object.values(t.slalomStaging.findResources('AWS::ECS::Service'))[0] as { Properties: Record<string, unknown> };
    expect(svc.Properties.ServiceName).toBe('apturo-slalom-staging');
    expect(svc.Properties.DesiredCount).toBeUndefined();
    t.slalomStaging.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'apturo-slalom-staging-sleeper', Environment: { Variables: Match.objectLike({ INFO_URL: 'https://slalom-staging.example.org/v1/info' }) },
    });
    t.slalomStaging.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'apturo-slalom-staging-waker' });
  });

  it("sends its API and sign-in to the app, /v1/wake to the waker, and the rest to the pages", () => {
    const dist = Object.values(t.slalomStaging.findResources('AWS::CloudFront::Distribution'))[0] as { Properties: { DistributionConfig: { Aliases: string[]; CacheBehaviors: { PathPattern: string }[] } } };
    const paths = dist.Properties.DistributionConfig.CacheBehaviors.map((b) => b.PathPattern);
    expect(paths.indexOf('/v1/wake')).toBeLessThan(paths.indexOf('/v1/*'));
    expect(paths.sort()).toEqual(['/auth/*', '/health', '/mcp', '/v1/*', '/v1/wake']);
    expect(dist.Properties.DistributionConfig.Aliases).toEqual(['slalom-staging.example.org']);
  });

  it('has its own rule on the shared load balancer, image repository and way into the database', () => {
    t.slalomStaging.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
      Priority: 30, Conditions: [Match.objectLike({ Field: 'host-header', HostHeaderConfig: { Values: ['slalom-staging.example.org'] } })],
    });
    t.slalomProduction.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', { Priority: 40 });
    t.shared.hasResourceProperties('AWS::ECR::Repository', { RepositoryName: 'apturo-slalom', ImageTagMutability: 'IMMUTABLE' });
    const ingress = Object.values(t.shared.findResources('AWS::EC2::SecurityGroupIngress')).map((r) => (r as { Properties: Record<string, unknown> }).Properties);
    expect(ingress.filter((i) => i.GroupId === 'sg-db').map((i) => i.Description).sort()).toEqual(['Apturo ledger', 'Apturo slalom app']);
  });

  it('backs up its database nightly, with its own alarms', () => {
    t.slalomProduction.hasResourceProperties('AWS::ECS::TaskDefinition', {
      Family: 'apturo-slalom-production-backup',
      ContainerDefinitions: [Match.objectLike({ Environment: Match.arrayWith([{ Name: 'APP', Value: 'slalom' }, { Name: 'METRIC_NAMESPACE', Value: 'ApturoSlalom' }]) })],
    });
    const names = Object.values(t.slalomProduction.findResources('AWS::CloudWatch::Alarm')).map((a) => (a as { Properties: { AlarmName: string } }).Properties.AlarmName).sort();
    expect(names).toEqual(['apturo-slalom-production-backup-missing', 'apturo-slalom-production-sleep-failing',
      'apturo-slalom-production-unhealthy', 'apturo-slalom-production-wake-failing']);
    t.slalomProduction.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmName: 'apturo-slalom-production-backup-missing', Namespace: 'ApturoSlalom' });
  });

  it("sends its pages the same Content Security Policy as the app's own", () => {
    const src = readFileSync(new URL('../../apps/slalom/src/common/security-headers.ts', import.meta.url), 'utf8');
    const appCsp = [...src.matchAll(/^\s*"([^"]+)",?$/gm)].map((m) => m[1]).join('; ');
    expect(SLALOM_CSP).toBe(appCsp);
  });
});

describe('the website', () => {
  const t = synth().website;

  it('is only files at timing.<zone>, with nothing to wake and a 404 for a page that is not there', () => {
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: ['timing.example.org'], CacheBehaviors: Match.absent(),
        CustomErrorResponses: [{ ErrorCode: 403, ResponseCode: 404, ResponsePagePath: '/index.html' }],
      }),
    });
    t.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'timing.example.org.', Type: 'A' });
    t.resourceCountIs('AWS::ECS::Service', 0);
  });
});
