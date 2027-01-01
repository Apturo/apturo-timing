import { existsSync } from 'node:fs';
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';
import { type LedgerEnv, repoPath, type Settings } from './config.js';
import { CONSOLE_CSP } from './console-headers.js';
import { frontDoor } from './parts.js';

const WEB_DIR = repoPath('apps', 'website', 'dist');

export interface WebsiteStackProps extends StackProps {
  environment: LedgerEnv;
  settings: Settings;
  /** The commit it was built from, served as /release.txt for the deploy workflow's check. */
  release: string;
}

/** The public website (apps/website): only files, on S3 behind CloudFront, so it never sleeps. */
export class WebsiteStack extends Stack {
  constructor(scope: Construct, id: string, props: WebsiteStackProps) {
    const { environment: e, settings: s } = props;
    super(scope, id, { ...props, env: { account: s.account, region: s.region } });
    if (!existsSync(`${WEB_DIR}/index.html`)) {
      throw new Error('Build the website first: pnpm --filter "@apturo-timing/website..." build');
    }
    const { distribution } = frontDoor(this, {
      settings: s, host: e.website.host, comment: `Apturo Timing website (${e.name})`, pagesDir: WEB_DIR, csp: CONSOLE_CSP,
      headersComment: 'The same security headers the ledger sends with its pages',
      extraFiles: [s3deploy.Source.data('release.txt', props.release)],
    });
    new CfnOutput(this, 'Url', { value: `https://${e.website.host}` });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
  }
}
