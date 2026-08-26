import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createAuthenticatorFromEnv, createRequestAuthenticator } from '../platform/auth.mjs';

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

const jwt = ({ privateKey, kid = 'key-1', claims = {}, algorithm = 'RS256' }) => {
  const header = encoded({ alg: algorithm, kid, typ: 'JWT' });
  const payload = encoded({
    iss: 'https://identity.example.test',
    aud: 'higsgen-enterprise',
    sub: 'user-42',
    iat: Math.floor(Date.now() / 1000) - 5,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  });
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
};

test('local authentication never trusts an identity header', async () => {
  const authenticate = createRequestAuthenticator({ mode: 'local', localUserId: 'local-owner' });
  const identity = await authenticate({ headers: { 'x-higsgen-user-id': 'attacker' } });
  assert.deepEqual(identity, { userId: 'local-owner', mode: 'local', claims: null });
});

test('trusted proxy authentication requires the configured shared secret', async () => {
  const authenticate = createRequestAuthenticator({ mode: 'trusted-proxy', proxySecret: 'proxy-secret' });
  await assert.rejects(
    authenticate({ headers: { 'x-higsgen-user-id': 'director' } }),
    (error) => error.statusCode === 401,
  );
  const identity = await authenticate({
    headers: { 'x-higsgen-user-id': 'director', 'x-higsgen-proxy-secret': 'proxy-secret' },
  });
  assert.equal(identity.userId, 'director');
  assert.equal(identity.mode, 'trusted-proxy');
});

test('OIDC authentication verifies signature, issuer, audience and expiry', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/.well-known/openid-configuration')) {
      return new Response(JSON.stringify({ jwks_uri: 'https://identity.example.test/keys' }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'key-1', alg: 'RS256', use: 'sig' }] }), {
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' },
    });
  };
  const authenticate = createRequestAuthenticator({
    mode: 'oidc',
    issuer: 'https://identity.example.test',
    audience: 'higsgen-enterprise',
    fetchImpl,
  });
  const valid = jwt({ privateKey });
  const identity = await authenticate({ headers: { authorization: `Bearer ${valid}` } });
  assert.equal(identity.userId, 'user-42');
  assert.equal(identity.claims.aud, 'higsgen-enterprise');

  const wrongAudience = jwt({ privateKey, claims: { aud: 'another-service' } });
  await assert.rejects(
    authenticate({ headers: { authorization: `Bearer ${wrongAudience}` } }),
    /audience/,
  );
  const expired = jwt({ privateKey, claims: { exp: Math.floor(Date.now() / 1000) - 60 } });
  await assert.rejects(
    authenticate({ headers: { authorization: `Bearer ${expired}` } }),
    /expired/,
  );
});

test('service bearer token is constant-time authenticated without entering OIDC validation', async () => {
  const authenticate = createRequestAuthenticator({
    mode: 'oidc',
    issuer: 'https://identity.example.test',
    audience: 'higsgen-enterprise',
    serviceToken: 'worker-token',
    serviceUserId: 'higsgen-worker',
    fetchImpl: async () => { throw new Error('OIDC discovery must not run for a service token'); },
  });
  const identity = await authenticate({ headers: { authorization: 'Bearer worker-token' } });
  assert.deepEqual(identity, { userId: 'higsgen-worker', mode: 'service', claims: null });
});

test('production authentication fails closed when OIDC settings are missing', () => {
  assert.throws(
    () => createAuthenticatorFromEnv({ env: { NODE_ENV: 'production' } }),
    /HIGSGEN_OIDC_ISSUER/,
  );
});
