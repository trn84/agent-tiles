#!/usr/bin/env node
// Starts the dashboard for the demo (npm run demo:server): Codex, pi and Antigravity sessions are read from session files
// that test/simulate.js writes into the demo dir, and opencode's data dir points there too, so the demo
// neither shows nor touches your real ~/.codex, ~/.pi, ~/.gemini or opencode data.
'use strict';
const path = require('path'), os = require('os');
const DEMO = path.join(os.tmpdir(), 'agent-tiles-demo');
process.env.CODEX_HOME = path.join(DEMO, 'codex-home');
process.env.PI_CODING_AGENT_DIR = path.join(DEMO, 'pi-agent');
process.env.ANTIGRAVITY_HOME = path.join(DEMO, 'antigravity-home');
process.env.XDG_DATA_HOME = path.join(DEMO, 'xdg-data');
require('../server.js');
