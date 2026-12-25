// Pump.fun 6H paper bot: second-wave flow confirmation (see strategy.ts).
// Paper money only; deterministic, offline, no network calls.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
