import crypto from 'crypto';

/** Canonical JSON stringify with recursively sorted object keys for deterministic hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Generate webhook signature header: t=<unixSeconds>,v1=<hex HMAC-SHA256(secret, t.rawBody)> */
export function generateWebhookSignature(
  secret: string,
  rawBody: string | Buffer,
  timestampSec: number = Math.floor(Date.now() / 1000)
): { header: string; timestamp: number; signature: string } {
  const payload = `${timestampSec}.${Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody}`;
  const signature = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return {
    header: `t=${timestampSec},v1=${signature}`,
    timestamp: timestampSec,
    signature,
  };
}

export interface ParsedSignature {
  timestamp: number;
  signatureHex: string;
}

export function parseSignatureHeader(headerValue: string | undefined): ParsedSignature | null {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }
  const parts = headerValue.split(',').map((p) => p.trim());
  let tPart: string | undefined;
  let v1Part: string | undefined;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') tPart = val;
    if (key === 'v1') v1Part = val;
  }

  if (!tPart || !v1Part) return null;
  if (!/^\d+$/.test(tPart)) return null;
  if (!/^[a-fA-F0-9]{64}$/.test(v1Part)) return null;

  const timestamp = Number(tPart);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;

  return { timestamp, signatureHex: v1Part.toLowerCase() };
}

export interface SignatureVerifyResult {
  valid: boolean;
  reason?: 'MISSING_HEADER' | 'MALFORMED_HEADER' | 'TIMESTAMP_OUT_OF_WINDOW' | 'SIGNATURE_MISMATCH' | 'MISSING_SECRET';
  timestamp?: number;
}

/**
 * Verifies X-Signature against the exact raw HTTP request body using timing-safe comparison
 * and enforces a configurable replay window around the current unix time.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  headerValue: string | undefined,
  secret: string,
  replayWindowSeconds: number,
  nowSec: number = Math.floor(Date.now() / 1000)
): SignatureVerifyResult {
  if (!secret) {
    return { valid: false, reason: 'MISSING_SECRET' };
  }
  if (!headerValue) {
    return { valid: false, reason: 'MISSING_HEADER' };
  }

  const parsed = parseSignatureHeader(headerValue);
  if (!parsed) {
    return { valid: false, reason: 'MALFORMED_HEADER' };
  }

  if (Math.abs(nowSec - parsed.timestamp) > replayWindowSeconds) {
    return { valid: false, reason: 'TIMESTAMP_OUT_OF_WINDOW', timestamp: parsed.timestamp };
  }

  const signedPayload = Buffer.concat([
    Buffer.from(`${parsed.timestamp}.`, 'utf8'),
    rawBody,
  ]);
  const expectedHex = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(parsed.signatureHex, 'hex');

  if (expectedBuf.length !== actualBuf.length) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH', timestamp: parsed.timestamp };
  }

  const match = crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!match) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH', timestamp: parsed.timestamp };
  }

  return { valid: true, timestamp: parsed.timestamp };
}
