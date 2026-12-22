import { loadConfig } from '../config.js';
import { runMigrations } from './migrate.js';

const config = loadConfig();
await runMigrations(config.DATABASE_URL);
console.log('Slalom app migrations applied.');
