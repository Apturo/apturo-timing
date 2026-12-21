// Behind POST /v1/wake: starts the ledger's service if it's stopped. Safe to call any number of times.
import { DescribeServicesCommand, ECSClient, UpdateServiceCommand } from '@aws-sdk/client-ecs';

const ecs = new ECSClient({});
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });

export async function handler(event) {
  if (event?.requestContext?.http?.method !== 'POST') return { ...json(405, { message: 'Use POST' }), headers: { allow: 'POST' } };
  const { CLUSTER, SERVICE } = process.env;
  const [svc] = (await ecs.send(new DescribeServicesCommand({ cluster: CLUSTER, services: [SERVICE] }))).services ?? [];
  if (!svc) return json(500, { message: 'The ledger service is missing' });
  if (svc.desiredCount === 0) {
    await ecs.send(new UpdateServiceCommand({ cluster: CLUSTER, service: SERVICE, desiredCount: 1 }));
    console.log(JSON.stringify({ woke: true }));
  }
  return json(202, { waking: svc.desiredCount === 0, running: svc.runningCount > 0 });
}
