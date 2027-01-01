import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** A path in the repository, from wherever this runs (source in tests, compiled for cdk). */
export function repoPath(...parts: string[]): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const up = dirname(dir);
    if (up === dir) throw new Error("Can't find the repository root");
    dir = up;
  }
  return join(dir, ...parts);
}

/** One environment (staging or production): the ledger's address and how it behaves, and the slalom app's address. */
export interface LedgerEnv {
  /** staging or production. */
  name: 'staging' | 'production';
  /** The host name people use, e.g. ledger.example.org. */
  host: string;
  /** Load balancer rule priority (unique per environment). */
  priority: number;
  /** Shown on sign-in and passkeys. */
  siteName: string;
  /** Apturo's hosted slalom app in this environment, which reads this ledger and signs people in with it. */
  slalom: { host: string; priority: number };
  /** The public website, which is only files. */
  website: { host: string };
}

export interface Settings {
  account: string;
  region: string;
  vpcId: string;
  privateCidrs: [string, string];
  dbSecurityGroup: string;
  zoneId: string;
  zoneName: string;
  certCloudFront: string;
  certRegional: string;
  mailFrom: string;
  /** An email or web address for privacy questions, shown on both apps' privacy pages. */
  privacyContact?: string;
  githubRepo: string;
  /**
   * Who gets alarm emails, the database server (for its memory alarm) and the monthly budget.
   * Only ApturoLedgerShared uses them, and it's deployed by hand from infra/apturo.env, so the
   * deploy workflows don't need them.
   */
  alertEmail?: string;
  dbInstance?: string;
  budgetUsd: number;
  envs: LedgerEnv[];
}

/**
 * Settings come from the environment (GitHub environment variables in the deploy
 * workflow), or from infra/apturo.env when deploying by hand. Nothing about
 * Apturo's account is written in the code.
 */
export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const file = repoPath('infra', 'apturo.env');
  if (env === process.env && existsSync(file)) process.loadEnvFile(file);
  const need = (k: string): string => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`${k} isn't set. See infra/apturo.env.example.`);
    return v;
  };
  const zoneName = need('APTURO_ZONE_NAME');
  const cidrs = need('APTURO_PRIVATE_CIDRS').split(',').map((s) => s.trim());
  if (cidrs.length !== 2) throw new Error('APTURO_PRIVATE_CIDRS needs two ranges, comma-separated');
  return {
    account: need('APTURO_ACCOUNT'),
    region: need('APTURO_REGION'),
    vpcId: need('APTURO_VPC_ID'),
    privateCidrs: [cidrs[0]!, cidrs[1]!],
    dbSecurityGroup: need('APTURO_DB_SECURITY_GROUP'),
    zoneId: need('APTURO_ZONE_ID'),
    zoneName,
    certCloudFront: need('APTURO_CERT_CLOUDFRONT'),
    certRegional: need('APTURO_CERT_REGIONAL'),
    mailFrom: need('APTURO_MAIL_FROM'),
    privacyContact: env.APTURO_PRIVACY_CONTACT?.trim() || undefined,
    githubRepo: need('APTURO_GITHUB_REPO'),
    ...(env.APTURO_ALERT_EMAIL?.trim() ? { alertEmail: env.APTURO_ALERT_EMAIL.trim() } : {}),
    ...(env.APTURO_DB_INSTANCE?.trim() ? { dbInstance: env.APTURO_DB_INSTANCE.trim() } : {}),
    budgetUsd: Number(env.APTURO_BUDGET_USD?.trim() || 50),
    envs: [
      // A wildcard certificate covers one level, hence ledger-staging rather than staging.ledger.
      { name: 'staging', host: `ledger-staging.${zoneName}`, priority: 10, siteName: 'Apturo Timing (staging)', slalom: { host: `slalom-staging.${zoneName}`, priority: 30 }, website: { host: `timing-staging.${zoneName}` } },
      { name: 'production', host: `ledger.${zoneName}`, priority: 20, siteName: 'Apturo Timing', slalom: { host: `slalom.${zoneName}`, priority: 40 }, website: { host: `timing.${zoneName}` } },
    ],
  };
}
