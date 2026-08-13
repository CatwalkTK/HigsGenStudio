import { createHash, createHmac } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const hmac = (key, value, encoding) => createHmac('sha256', key).update(value).digest(encoding);
const awsEncode = (value) => encodeURIComponent(String(value)).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
const encodeKey = (value) => value.split('/').map(awsEncode).join('/');

const validateKey = (value) => {
  const key = String(value ?? '');
  if (!key || key.length > 1024 || key.startsWith('/') || /[\u0000-\u001f\u007f]/.test(key) || key.split('/').includes('..')) {
    const error = new Error('Invalid S3 object key');
    error.statusCode = 422;
    throw error;
  }
  return key;
};

const amzDate = (date) => date.toISOString().replace(/[:-]|\.\d{3}/g, '');

export class DisabledObjectStorage {
  constructor() {
    this.provider = 'disabled';
    this.configured = false;
  }

  async presignUpload() {
    const error = new Error('S3-compatible object storage is not configured');
    error.statusCode = 503;
    throw error;
  }

  async presignDownload() {
    return this.presignUpload();
  }

  async verifyObject() {
    return this.presignUpload();
  }
}

export class S3CompatibleObjectStorage {
  constructor({ endpoint, region, bucket, accessKeyId, secretAccessKey, sessionToken = '', forcePathStyle = true, clock = () => new Date(), fetchImpl = globalThis.fetch }) {
    this.endpoint = new URL(endpoint);
    this.region = String(region);
    this.bucket = String(bucket);
    this.accessKeyId = String(accessKeyId);
    this.secretAccessKey = String(secretAccessKey);
    this.sessionToken = String(sessionToken || '');
    this.forcePathStyle = forcePathStyle !== false;
    this.clock = clock;
    this.fetchImpl = fetchImpl;
    this.provider = 's3';
    this.configured = true;
  }

  #target(key) {
    const target = new URL(this.endpoint);
    const prefix = target.pathname.replace(/\/$/, '');
    if (this.forcePathStyle) target.pathname = `${prefix}/${awsEncode(this.bucket)}/${encodeKey(key)}`;
    else {
      target.hostname = `${this.bucket}.${target.hostname}`;
      target.pathname = `${prefix}/${encodeKey(key)}`;
    }
    return target;
  }

  #sign(method, objectKey, { contentType = '', expiresIn = 900 } = {}) {
    const key = validateKey(objectKey);
    const seconds = Math.max(60, Math.min(Number(expiresIn) || 900, 604800));
    const date = this.clock();
    const stamp = amzDate(date);
    const shortDate = stamp.slice(0, 8);
    const scope = `${shortDate}/${this.region}/s3/aws4_request`;
    const target = this.#target(key);
    const signedHeaderNames = contentType ? 'content-type;host' : 'host';
    const query = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.accessKeyId}/${scope}`,
      'X-Amz-Date': stamp,
      'X-Amz-Expires': String(seconds),
      'X-Amz-SignedHeaders': signedHeaderNames,
    };
    if (this.sessionToken) query['X-Amz-Security-Token'] = this.sessionToken;
    const canonicalQuery = Object.entries(query)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `${awsEncode(name)}=${awsEncode(value)}`)
      .join('&');
    const canonicalHeaders = `${contentType ? `content-type:${contentType.trim()}\n` : ''}host:${target.host}\n`;
    const canonicalRequest = [method, target.pathname, canonicalQuery, canonicalHeaders, signedHeaderNames, 'UNSIGNED-PAYLOAD'].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, hash(canonicalRequest)].join('\n');
    const dateKey = hmac(`AWS4${this.secretAccessKey}`, shortDate);
    const regionKey = hmac(dateKey, this.region);
    const serviceKey = hmac(regionKey, 's3');
    const signingKey = hmac(serviceKey, 'aws4_request');
    query['X-Amz-Signature'] = hmac(signingKey, stringToSign, 'hex');
    target.search = Object.entries(query)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `${awsEncode(name)}=${awsEncode(value)}`)
      .join('&');
    return {
      method,
      url: target.toString(),
      headers: contentType ? { 'content-type': contentType } : {},
      expiresAt: new Date(date.getTime() + seconds * 1000).toISOString(),
    };
  }

  async presignUpload(objectKey, options = {}) {
    return this.#sign('PUT', objectKey, options);
  }

  async presignDownload(objectKey, options = {}) {
    return this.#sign('GET', objectKey, options);
  }

  async verifyObject(objectKey, { expectedSize = null } = {}) {
    const signed = this.#sign('HEAD', objectKey, { expiresIn: 60 });
    const response = await this.fetchImpl(signed.url, { method: 'HEAD' });
    if (!response.ok) {
      const error = new Error(`S3 object verification failed with HTTP ${response.status}`);
      error.statusCode = 422;
      throw error;
    }
    const size = Number(response.headers.get('content-length'));
    if (!Number.isFinite(size) || size < 0 || (expectedSize != null && Number(expectedSize) !== size)) {
      const error = new Error('S3 object size does not match the upload declaration');
      error.statusCode = 422;
      throw error;
    }
    return { size, etag: response.headers.get('etag')?.replace(/^"|"$/g, '') ?? null };
  }
}

export const createObjectStorage = ({ env = process.env, fetchImpl = globalThis.fetch } = {}) => {
  const values = {
    endpoint: env.HIGSGEN_S3_ENDPOINT,
    region: env.HIGSGEN_S3_REGION,
    bucket: env.HIGSGEN_S3_BUCKET,
    accessKeyId: env.HIGSGEN_S3_ACCESS_KEY_ID,
    secretAccessKey: env.HIGSGEN_S3_SECRET_ACCESS_KEY,
  };
  if (!Object.values(values).some(Boolean)) return new DisabledObjectStorage();
  if (!Object.values(values).every(Boolean)) throw new Error('S3-compatible object storage configuration is incomplete');
  return new S3CompatibleObjectStorage({
    ...values,
    sessionToken: env.HIGSGEN_S3_SESSION_TOKEN,
    forcePathStyle: env.HIGSGEN_S3_FORCE_PATH_STYLE !== 'false',
    fetchImpl,
  });
};
