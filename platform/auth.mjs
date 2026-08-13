import { createPublicKey, timingSafeEqual, verify } from 'node:crypto';

const unauthorized = (message = 'Authentication required') => {
  const error = new Error(message);
  error.statusCode = 401;
  return error;
};

const unavailable = (message) => {
  const error = new Error(message);
  error.statusCode = 503;
  return error;
};

const header = (req, name) => {
  const value = req?.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : String(value ?? '');
};

export const assertTrustedProxyCsrf = (req, identity) => {
  if (identity?.mode !== 'trusted-proxy' || ['GET', 'HEAD', 'OPTIONS'].includes(String(req.method ?? 'GET').toUpperCase())) return;
  if (header(req, 'x-higsgen-csrf') !== '1') {
    const error = new Error('CSRF header is required for trusted-proxy writes');
    error.statusCode = 403;
    throw error;
  }
};

const sameSecret = (left, right) => {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
};

const decodePart = (part, label) => {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf-8'));
  } catch {
    throw unauthorized(`Invalid JWT ${label}`);
  }
};

const bearerToken = (req) => {
  const value = header(req, 'authorization');
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? '';
};

const jsonResponse = async (response, label) => {
  if (!response?.ok) throw unauthorized(`Unable to load OIDC ${label}`);
  try {
    return await response.json();
  } catch {
    throw unauthorized(`Invalid OIDC ${label}`);
  }
};

const audienceMatches = (claim, expected) => {
  const values = Array.isArray(claim) ? claim.map(String) : [String(claim ?? '')];
  return values.includes(expected);
};

const verifyJwtSignature = ({ algorithm, key, signingInput, signature }) => {
  const publicKey = createPublicKey({ key, format: 'jwk' });
  if (algorithm === 'RS256') return verify('RSA-SHA256', Buffer.from(signingInput), publicKey, signature);
  if (algorithm === 'ES256') {
    return verify('sha256', Buffer.from(signingInput), { key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
  }
  return false;
};

export const createRequestAuthenticator = ({
  mode = 'local',
  localUserId = 'local-user',
  proxySecret = '',
  issuer = '',
  audience = '',
  jwksUri = '',
  userClaim = 'sub',
  allowedAlgorithms = ['RS256', 'ES256'],
  serviceToken = '',
  serviceUserId = localUserId,
  fetchImpl = globalThis.fetch,
  clock = () => new Date(),
  clockToleranceSeconds = 30,
  fetchTimeoutMs = 5000,
  allowInsecureHttp = false,
} = {}) => {
  const normalizedMode = String(mode).toLowerCase();
  if (!['local', 'trusted-proxy', 'oidc'].includes(normalizedMode)) {
    throw new Error(`Unsupported HIGSGEN_AUTH_MODE: ${mode}`);
  }
  if (normalizedMode === 'trusted-proxy' && !proxySecret) {
    throw new Error('HIGSGEN_PROXY_SHARED_SECRET is required for trusted-proxy authentication');
  }
  if (normalizedMode === 'oidc' && (!issuer || !audience)) {
    throw new Error('HIGSGEN_OIDC_ISSUER and HIGSGEN_OIDC_AUDIENCE are required for OIDC authentication');
  }

  const validateOidcUrl = (value, label) => {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`${label} must be a valid URL`);
    }
    if (parsed.protocol !== 'https:' && !allowInsecureHttp) throw new Error(`${label} must use HTTPS`);
    return parsed.toString();
  };
  if (normalizedMode === 'oidc') {
    validateOidcUrl(issuer, 'HIGSGEN_OIDC_ISSUER');
    if (jwksUri) validateOidcUrl(jwksUri, 'HIGSGEN_OIDC_JWKS_URI');
  }

  let discoveredJwksUri = jwksUri;
  let keys = [];
  let keysExpireAt = 0;

  const fetchOidc = async (url) => {
    try {
      return await fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(Math.max(250, Number(fetchTimeoutMs) || 5000)),
      });
    } catch {
      throw unavailable('OIDC provider is unavailable');
    }
  };

  const loadKeys = async (force = false) => {
    const current = clock().getTime();
    if (!force && keys.length > 0 && keysExpireAt > current) return keys;
    if (!discoveredJwksUri) {
      const discoveryUrl = `${String(issuer).replace(/\/$/, '')}/.well-known/openid-configuration`;
      const discovery = await jsonResponse(await fetchOidc(discoveryUrl), 'discovery document');
      discoveredJwksUri = String(discovery.jwks_uri ?? '');
      if (!discoveredJwksUri) throw unauthorized('OIDC discovery did not provide jwks_uri');
      validateOidcUrl(discoveredJwksUri, 'OIDC jwks_uri');
    }
    const response = await fetchOidc(discoveredJwksUri);
    const document = await jsonResponse(response, 'JWKS');
    keys = Array.isArray(document.keys) ? document.keys : [];
    if (keys.length === 0) throw unauthorized('OIDC JWKS contains no keys');
    const maxAge = Number(String(response.headers?.get?.('cache-control') ?? '').match(/max-age=(\d+)/i)?.[1] ?? 300);
    keysExpireAt = current + Math.max(30, Math.min(maxAge, 3600)) * 1000;
    return keys;
  };

  const authenticateOidc = async (token) => {
    const parts = token.split('.');
    if (parts.length !== 3) throw unauthorized('Invalid JWT format');
    const jwtHeader = decodePart(parts[0], 'header');
    const claims = decodePart(parts[1], 'claims');
    const algorithm = String(jwtHeader.alg ?? '');
    if (!allowedAlgorithms.includes(algorithm)) throw unauthorized('JWT algorithm is not allowed');
    if (Array.isArray(jwtHeader.crit) && jwtHeader.crit.length > 0) throw unauthorized('JWT critical headers are not supported');
    if (!jwtHeader.kid) throw unauthorized('JWT kid is required');
    let candidates = await loadKeys();
    let key = candidates.find((item) => item.kid === jwtHeader.kid && (!item.alg || item.alg === algorithm) && (!item.use || item.use === 'sig'));
    if (!key) {
      candidates = await loadKeys(true);
      key = candidates.find((item) => item.kid === jwtHeader.kid && (!item.alg || item.alg === algorithm) && (!item.use || item.use === 'sig'));
    }
    if (!key) throw unauthorized('JWT signing key was not found');
    let valid = false;
    try {
      valid = verifyJwtSignature({
        algorithm,
        key,
        signingInput: `${parts[0]}.${parts[1]}`,
        signature: Buffer.from(parts[2], 'base64url'),
      });
    } catch {
      valid = false;
    }
    if (!valid) throw unauthorized('JWT signature verification failed');
    const nowSeconds = Math.floor(clock().getTime() / 1000);
    const tolerance = Math.max(0, Number(clockToleranceSeconds));
    if (claims.iss !== issuer) throw unauthorized('JWT issuer does not match');
    if (!audienceMatches(claims.aud, String(audience))) throw unauthorized('JWT audience does not match');
    if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) < nowSeconds - tolerance) throw unauthorized('JWT has expired');
    if (Number.isFinite(Number(claims.nbf)) && Number(claims.nbf) > nowSeconds + tolerance) throw unauthorized('JWT is not active yet');
    if (Number.isFinite(Number(claims.iat)) && Number(claims.iat) > nowSeconds + tolerance) throw unauthorized('JWT issued-at time is in the future');
    const userId = String(claims[userClaim] ?? '').trim();
    if (!userId) throw unauthorized(`JWT ${userClaim} claim is required`);
    return { userId, mode: 'oidc', claims };
  };

  return async (req) => {
    if (normalizedMode === 'local') return { userId: String(localUserId), mode: 'local', claims: null };
    const token = bearerToken(req);
    if (serviceToken && sameSecret(token, serviceToken)) {
      return { userId: String(serviceUserId), mode: 'service', claims: null };
    }
    if (normalizedMode === 'trusted-proxy') {
      if (!sameSecret(header(req, 'x-higsgen-proxy-secret'), proxySecret)) throw unauthorized();
      const userId = header(req, 'x-higsgen-user-id').trim();
      if (!userId) throw unauthorized('Trusted proxy user header is required');
      return { userId, mode: 'trusted-proxy', claims: null };
    }
    if (!token) throw unauthorized();
    return authenticateOidc(token);
  };
};

export const createAuthenticatorFromEnv = ({ env = process.env, fetchImpl = globalThis.fetch } = {}) => {
  const mode = env.HIGSGEN_AUTH_MODE || (env.NODE_ENV === 'production' ? 'oidc' : 'local');
  return createRequestAuthenticator({
    mode,
    localUserId: env.HIGSGEN_LOCAL_USER_ID || 'local-user',
    proxySecret: env.HIGSGEN_PROXY_SHARED_SECRET,
    issuer: env.HIGSGEN_OIDC_ISSUER,
    audience: env.HIGSGEN_OIDC_AUDIENCE,
    jwksUri: env.HIGSGEN_OIDC_JWKS_URI,
    userClaim: env.HIGSGEN_OIDC_USER_CLAIM || 'sub',
    serviceToken: env.HIGSGEN_SERVICE_TOKEN,
    serviceUserId: env.HIGSGEN_SERVICE_USER_ID || env.HIGSGEN_LOCAL_USER_ID || 'local-user',
    allowInsecureHttp: env.HIGSGEN_OIDC_ALLOW_HTTP === 'true',
    fetchImpl,
  });
};
