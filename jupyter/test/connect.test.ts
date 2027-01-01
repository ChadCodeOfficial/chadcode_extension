// Server URLs, token secret names and log redaction.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COLAB_SERVER_ARGS, parseServerUrl, tokenSecretName } from '../src/connect.ts';
import { redactTokens } from '../src/server.ts';
import { SECRET_NAME } from '../vendor/plugin-sdk/index.ts';

test('a pasted server URL gives the base and the token; bad input never echoes it', () => {
  assert.deepEqual(parseServerUrl(' https://hub.example.org/user/ann/lab/tree/x.ipynb?token=abc#x '), { base: 'https://hub.example.org/user/ann', token: 'abc' });
  assert.deepEqual(parseServerUrl('http://127.0.0.1:9000/?token=t0'), { base: 'http://127.0.0.1:9000', token: 't0' });
  assert.deepEqual(parseServerUrl('http://host:8888'), { base: 'http://host:8888', token: '' });
  assert.throws(() => parseServerUrl('not a url token=secret'), (e: Error) => !e.message.includes('secret'));
  assert.throws(() => parseServerUrl('ftp://host/'), /http/);
});

test('token secret names: per server, in the allowed characters, at most 64', () => {
  assert.equal(tokenSecretName('http://fake:8888'), 'token.fake_8888');
  assert.equal(tokenSecretName('https://hub.example.org/user/ann'), 'token.hub.example.org_user_ann');
  assert.notEqual(tokenSecretName('https://hub.example.org/user/ann'), tokenSecretName('https://hub.example.org/user/bob'));
  const long = tokenSecretName(`https://${'a'.repeat(80)}.example.org/x`);
  assert.ok(long.length <= 64 && SECRET_NAME.test(long), long);
  assert.notEqual(long, tokenSecretName(`https://${'a'.repeat(80)}.example.org/y`));
});

test('tokens are redacted from log lines', () => {
  assert.equal(redactTokens('    http://127.0.0.1:8888/tree?token=0123abcd&x=1'), '    http://127.0.0.1:8888/tree?token=…&x=1');
  assert.equal(redactTokens('Authorization: token 0123abcd'), 'Authorization: token …');
  assert.equal(redactTokens('the token was refused'), 'the token was refused');
});

test("the Colab local runtime allows Colab's origin with credentials", () => {
  assert.deepEqual(COLAB_SERVER_ARGS, ['--ServerApp.allow_origin=https://colab.research.google.com', '--ServerApp.allow_credentials=True']);
});
