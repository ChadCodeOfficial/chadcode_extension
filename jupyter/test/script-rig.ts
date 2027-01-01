// The rig of the .py tests: a plugin on a fake jupyter_server with a
// `# %%` script open, and helpers to call the jupyter-kernel service and read
// the outputs set as Chad holds it.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Methods, Plugin, TestHost } from '../vendor/plugin-sdk/index.ts';
import { installJupyter } from '../src/jupyter.ts';
import type { Jupyter, JupyterOptions, StartedServer } from '../src/jupyter.ts';
import { fakeServer, until } from './fake.ts';
import type { FakeServer } from './fake.ts';

export const SCRIPT = ['import math', '', '# %% first', "print('one')", '', '# %% [markdown]', '# Notes', '', '#%% second', '1 + 2', '', ''].join('\n');

export interface Rig {
  host: TestHost;
  jupyter: Jupyter;
  server: FakeServer;
  path: string;
  dir: string;
  starts: string[];
}

export interface RigOptions {
  pyenv?: (method: string, params: any) => unknown;
  missing?: (python: string, modules: string[]) => Promise<string[] | null>;
  caps?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  open?: boolean;
  /** Start the local server another way (default: the fake server at once). */
  startLocal?: (python: string, server: FakeServer) => Promise<StartedServer>;
  options?: Partial<JupyterOptions>;
}

export async function rig(options: RigOptions = {}): Promise<Rig> {
  const server = fakeServer();
  const starts: string[] = [];
  const plugin = new Plugin({ name: 'jupyter', version: '0.0.0' });
  const dir = mkdtempSync(join(tmpdir(), 'chad-jupyter-py-'));
  const jupyter = installJupyter(plugin, {
    startLocal: async (python) => {
      starts.push(python);
      if (options.startLocal) return options.startLocal(python, server);
      return { connection: server.connection, stop: async () => {}, kill: () => {} };
    },
    ...(options.missing ? { missingModules: options.missing } : {}),
    kernelDir: join(dir, 'kernels'),
    debounceMs: 0,
    outputMs: 5,
    ...options.options,
  });
  const path = join(dir, 'analysis.py');
  writeFileSync(path, SCRIPT);
  const host = TestHost.inProcess(plugin, { projectRoot: dir });
  if (options.pyenv) host.provideService('python-env', options.pyenv);
  await host.initialize({ ...(options.settings ? { settings: options.settings } : {}), capabilities: { documents: true, views: true, decorationUpdates: true, ...options.caps } });
  if (options.open !== false) host.openDocument(path, SCRIPT, 'python');
  return { host, jupyter, server, path, dir, starts };
}

export const call = (host: TestHost, method: string, params: unknown) => host.request<any>(Methods.ServiceCall, { caller: 'python', service: 'jupyter-kernel', method, params, callerDir: '/x' });

/** The outputs set of `path` once `check` holds. */
export async function outputs(host: TestHost, path: string, check: (d: any[]) => boolean): Promise<any[]> {
  let seen: any;
  try {
    return await until(() => {
      seen = host.decorations(path, 'outputs');
      return seen && check(seen.decorations) ? seen.decorations : undefined;
    });
  } catch (e) {
    throw new Error(`${(e as Error).message}: ${JSON.stringify(seen?.decorations.map((d: any) => [d.line, d.lines?.map((l: any) => l.text)]))}`);
  }
}

export const rows = (d: any[]) => d.flatMap((b) => (b.lines ?? []).map((l: any) => l.text));
