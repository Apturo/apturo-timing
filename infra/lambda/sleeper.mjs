// Runs every 5 minutes: stops the app's service (the ledger's or the slalom app's) when it says it has been idle long enough.
import { DescribeServicesCommand, ECSClient, UpdateServiceCommand } from '@aws-sdk/client-ecs';
import { rulesFrom, shouldSleep } from './sleep-rules.mjs';

const ecs = new ECSClient({});

export async function handler() {
  const { CLUSTER, SERVICE, INFO_URL } = process.env;
  const [svc] = (await ecs.send(new DescribeServicesCommand({ cluster: CLUSTER, services: [SERVICE] }))).services ?? [];
  if (!svc || svc.desiredCount === 0) return { asleep: true };
  let activity = null;
  try {
    // Marked as background, like the console's own refreshes: reading it doesn't count as using it.
    const r = await fetch(INFO_URL, { signal: AbortSignal.timeout(10_000), headers: { 'x-apturo-background': '1' } });
    if (r.ok) activity = (await r.json()).activity ?? null;
  } catch { /* not answering: keep it running */ }
  const decision = shouldSleep(activity, rulesFrom(process.env));
  console.log(JSON.stringify({ ...decision, activity, running: svc.runningCount }));
  if (decision.sleep) await ecs.send(new UpdateServiceCommand({ cluster: CLUSTER, service: SERVICE, desiredCount: 0 }));
  return decision;
}
