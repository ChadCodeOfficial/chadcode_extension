// Remote servers and Google Colab: parsing a server URL, the secret name a
// server's token is saved under, and what Colab officially supports.
//
// Tokens live only in Chad's secret store (secrets/*) and in memory: never
// in settings, messages, the Output panel or the log.
//
// Colab, from Google's own documentation:
// - https://research.google.com/colaboratory/local-runtimes.html: Colab's
//   web UI can use a Jupyter server on your computer ("local runtime"),
//   started with `--NotebookApp.allow_origin='https://colab.research.google.com'
//   --NotebookApp.allow_credentials=True --NotebookApp.port_retries=0`, or
//   Colab's runtime image in Docker; you paste the printed URL (with its
//   token) into Colab's "Connect to a local runtime".
// - https://research.google.com/colaboratory/faq.html: on managed runtimes
//   "connecting to remote proxies" is not allowed, and free ones also forbid
//   "bypassing the notebook UI to interact primarily via a web UI".
// - Google publishes no API for other editors to run code on hosted Colab
//   runtimes (its VS Code extension is the only editor integration). So this
//   plugin never talks to hosted Colab machines.

import { createHash } from 'node:crypto';

/** The base URL (no query, no /lab or /tree) and the token from a pasted server URL. */
export function parseServerUrl(input: string): { base: string; token: string } {
  const raw = input.trim();
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    // Never echo the input: it may hold a token.
    throw new Error('that is not a URL (expected something like https://host:8888/?token=…)');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('a Jupyter server URL starts with http:// or https://');
  const token = u.searchParams.get('token') ?? '';
  u.search = '';
  u.hash = '';
  u.username = '';
  u.password = '';
  const base = u.toString().replace(/\/(lab|tree|notebooks)(\/.*)?$/, '/').replace(/\/+$/, '');
  return { base, token };
}

/** The secret name a server's token is saved under: `token.<host>[_port][_path]`, at most 64 of A–Z a–z 0–9 _ . - */
export function tokenSecretName(base: string): string {
  const u = new URL(base);
  const where = `${u.hostname}${u.port ? `_${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}`;
  const clean = where.replace(/[^A-Za-z0-9_.-]/g, '_');
  const name = `token.${clean}`;
  if (name.length <= 64) return name;
  const hash = createHash('sha256').update(base).digest('hex').slice(0, 16);
  return `token.${clean.slice(0, 64 - 7 - 17)}.${hash}`;
}

/** The secret holding the list of servers with a saved token (URLs only, no tokens). */
export const SERVERS_SECRET = 'servers';

/** Server flags Colab's local-runtime page asks for, as jupyter_server options. */
export const COLAB_ORIGIN = 'https://colab.research.google.com';
export const COLAB_SERVER_ARGS = [`--ServerApp.allow_origin=${COLAB_ORIGIN}`, '--ServerApp.allow_credentials=True'];

/** Colab's runtime image, as its local-runtime page gives it. */
export const COLAB_DOCKER = 'docker run -p 127.0.0.1:9000:8080 us-docker.pkg.dev/colab-images/public/cpu-runtime';

export const COLAB_HOSTED_WHY =
  "Chad can't run code on Colab's hosted machines: Google publishes no API for other editors to use them (only its own VS Code extension), and Colab's FAQ restricts reaching managed runtimes outside its notebook UI. Use a local runtime, Colab's runtime image in Docker, or a Jupyter server you run.";
