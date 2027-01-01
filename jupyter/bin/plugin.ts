#!/usr/bin/env node
// Chad's Jupyter plugin program: `node bin/plugin.ts` (Node 22.18+ runs
// TypeScript as is). Talks JSON-RPC with Chad over stdin/stdout; logs go
// to stderr (the plugin's Output channel).
import { createPlugin } from '../vendor/plugin-sdk/index.ts';
import { installJupyter } from '../src/jupyter.ts';
import pkg from '../package.json' with { type: 'json' };

const plugin = createPlugin({ name: 'jupyter', version: pkg.version, listen: false });
installJupyter(plugin);
plugin.listen();
