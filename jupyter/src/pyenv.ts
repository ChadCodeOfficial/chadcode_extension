// The Python side: the Python plugin's `python-env` service (the
// interpreter the user picked), whether an interpreter has the modules a
// server or a kernel needs, and kernelspecs that start ipykernel with a
// given interpreter (so one jupyter_server runs kernels of any venv, as
// VS Code does with only ipykernel installed there).

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { PythonEnvEnv } from './python-env.ts';

// The service's types and client come from the Python plugin's schema
// (python/schema/python-env.json): `src/python-env.ts`, made with
// `chad plugin types ../python --service python-env --out src/python-env.ts`.
export { PYTHON_ENV_SERVICE as PYTHON_ENV, pythonEnv } from './python-env.ts';
export type { PythonEnvEnv as ActivePython, PythonEnvFound as Interpreter } from './python-env.ts';

/** "Python 3.12.1 (.venv)". */
export function pythonLabel(p: Pick<PythonEnvEnv, 'python' | 'venv'> & { version?: string }): string {
  const v = p.version ? `Python ${p.version}` : 'Python';
  return p.venv ? `${v} (${basename(p.venv)})` : `${v} (${p.python})`;
}

/**
 * The modules of `modules` that `python` can't import; null when `python`
 * doesn't run at all.
 */
export function missingModules(python: string, modules: string[], timeoutMs = 30_000): Promise<string[] | null> {
  const code = 'import importlib.util as u, sys\nprint(",".join(m for m in sys.argv[1:] if u.find_spec(m) is None))';
  return new Promise((resolve) => {
    execFile(python, ['-c', code, ...modules], { timeout: timeoutMs }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(
        String(stdout)
          .trim()
          .split(',')
          .filter((m) => m),
      );
    });
  });
}

/** Where this program keeps its kernelspecs (`JUPYTER_PATH` of the local server). */
export function defaultKernelDir(): string {
  return join(tmpdir(), `chad-jupyter-${process.pid}`);
}

/** The kernelspec name for an interpreter. */
export function interpreterSpecName(python: string): string {
  return `chad-${createHash('sha1').update(python).digest('hex').slice(0, 12)}`;
}

/**
 * Write a kernelspec under `dir/kernels/` that runs ipykernel with
 * `python`. jupyter_server reads kernelspecs on every request, so a server
 * started with `JUPYTER_PATH=dir` can start it at once.
 */
export function writeInterpreterSpec(dir: string, python: string, displayName: string): string {
  const name = interpreterSpecName(python);
  const at = join(dir, 'kernels', name);
  mkdirSync(at, { recursive: true });
  const spec = { argv: [python, '-m', 'ipykernel_launcher', '-f', '{connection_file}'], display_name: displayName, language: 'python', metadata: { debugger: true } };
  writeFileSync(join(at, 'kernel.json'), JSON.stringify(spec, null, 1));
  return name;
}
