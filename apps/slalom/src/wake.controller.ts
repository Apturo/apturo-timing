import { Controller, HttpCode, Post } from '@nestjs/common';
import { Public } from './auth/access.js';

/**
 * Asks a sleeping app to start. A running app is already awake, so here it only says so;
 * hosting that stops the app when idle (Apturo's) answers this address itself, starting it.
 */
@Controller('v1/wake')
export class WakeController {
  @Post()
  @Public()
  @HttpCode(200)
  wake() {
    return { awake: true };
  }
}
