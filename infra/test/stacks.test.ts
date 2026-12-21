import { readFileSync } from 'node:fs';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { loadSettings } from '../lib/config.js';
import { CONSOLE_CSP } from '../lib/console-headers.js';
import { LedgerStack } from '../lib/ledger-stack.js';
import { SharedStack } from '../lib/shared-stack.js';

const settings = loadSettings({
  APTURO_ACCOUNT: '123456789012', APTURO_REGION: 'us-west-2', APTURO_VPC_ID: 'vpc-12345',
  APTURO_PRIVATE_CIDRS: '10.0.64.0/20,10.0.80.0/20', APTURO_DB_SECURITY_GROUP: 'sg-db',
  APTURO_ZONE_ID: 'Z1', APTURO_ZONE_NAME: 'example.org',
  APTURO_CERT_CLOUDFRONT: 'arn:aws:acm:us-east-1:123456789012:certificate/a', APTURO_CERT_REGIONAL: 'arn:aws:acm:us-west-2:123456789012:certificate/b',
  APTURO_MAIL_FROM: 'Timing <timing@example.org>', APTURO_GITHUB_REPO: 'Apturo@371644791/apturo-timing@1505019493',
});

// Like the real VPC: public subnets in four zones (made-up IDs).
const ZONES = ['us-west-2a', 'us-west-2b', 'us-west-2c', 'us-west-2d'];
const vpcLookup = {
  vpcId: 'vpc-12345', vpcCidrBlock: '10.0.0.0/16', ownerAccountId: '123456789012', availabilityZones: [],
  subnetGroups: [{
    name: 'Public', type: 'Public',
    subnets: ZONES.map((availabilityZone, i) => ({ subnetId: `subnet-pub${i}`, cidr: `10.0.${i * 16}.0/20`, availabilityZone, routeTableId: 'rtb-1' })),
  }],
};

function synth() {
  const app = new App({ context: {
    '@aws-cdk/aws-ecs:removeDefaultDesiredCount': true,
    'vpc-provider:account=123456789012:filter.vpc-id=vpc-12345:region=us-west-2:returnAsymmetricSubnets=true': vpcLookup,
  } });
  const shared = new SharedStack(app, 'Shared', settings);
  const staging = new LedgerStack(app, 'Staging', { shared, ledger: settings.envs[0]!, settings, imageTag: 'abc123' });
  return { shared: Template.fromStack(shared), staging: Template.fromStack(staging) };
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
        ]),
        Secrets: [Match.objectLike({ Name: 'DATABASE_URL' })],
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
});
