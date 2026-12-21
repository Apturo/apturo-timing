import { Controller, HttpCode, Post } from '@nestjs/common';

/**
 * Asks a sleeping ledger to start. A running ledger is already awake, so here it
 * does nothing. Hosting that stops idle ledgers (see docs/hosting-plan.md) routes
 * this path to something that can start one; clients call it when the ledger
 * doesn't answer, so they work the same everywhere.
 */
@Controller('v1/wake')
export class WakeController {
  @Post()
  @HttpCode(200)
  wake() {
    return { awake: true };
  }
}
