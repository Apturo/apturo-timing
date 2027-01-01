import { App, Tags } from 'aws-cdk-lib';
import { loadSettings } from '../lib/config.js';
import { LedgerStack } from '../lib/ledger-stack.js';
import { SharedStack } from '../lib/shared-stack.js';
import { SlalomStack } from '../lib/slalom-stack.js';
import { WebsiteStack } from '../lib/website-stack.js';

const app = new App();
const settings = loadSettings();
// The budget covers everything with this tag: the ledger and the slalom app.
Tags.of(app).add('Project', 'apturo-ledger');

const shared = new SharedStack(app, 'ApturoLedgerShared', settings);
// The environments need an image: -c imageTag=<commit> (built and pushed by the deploy workflow).
// The ledger's and the slalom app's images are both tagged with the commit they were built from.
const imageTag = (app.node.tryGetContext('imageTag') as string | undefined) ?? process.env.APTURO_IMAGE_TAG;
if (imageTag) {
  for (const env of settings.envs) {
    const Env = env.name === 'staging' ? 'Staging' : 'Production';
    new LedgerStack(app, `ApturoLedger${Env}`, { shared, ledger: env, settings, imageTag });
    new SlalomStack(app, `ApturoSlalom${Env}`, { shared, environment: env, settings, imageTag });
    new WebsiteStack(app, `ApturoWebsite${Env}`, { environment: env, settings, release: imageTag });
  }
} else {
  console.error('No imageTag: only ApturoLedgerShared. Add -c imageTag=<tag> for the environments.');
}
