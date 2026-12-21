import { App, Tags } from 'aws-cdk-lib';
import { loadSettings } from '../lib/config.js';
import { LedgerStack } from '../lib/ledger-stack.js';
import { SharedStack } from '../lib/shared-stack.js';

const app = new App();
const settings = loadSettings();
Tags.of(app).add('Project', 'apturo-ledger');

const shared = new SharedStack(app, 'ApturoLedgerShared', settings);
// The environments need an image: -c imageTag=<commit> (built and pushed by the deploy workflow).
const imageTag = (app.node.tryGetContext('imageTag') as string | undefined) ?? process.env.APTURO_IMAGE_TAG;
if (imageTag) {
  for (const env of settings.envs) {
    const id = env.name === 'staging' ? 'ApturoLedgerStaging' : 'ApturoLedgerProduction';
    new LedgerStack(app, id, { shared, ledger: env, settings, imageTag });
  }
} else {
  console.error('No imageTag: only ApturoLedgerShared. Add -c imageTag=<tag> for the environments.');
}
