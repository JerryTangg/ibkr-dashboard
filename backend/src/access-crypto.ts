import {scrypt, timingSafeEqual} from 'node:crypto';

// OWASP's 32 MiB scrypt profile. Native workerd implementation, no WASM/JIT.
const N = 32768, r = 8, p = 3;
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export function randomSecret() {return hex(crypto.getRandomValues(new Uint8Array(32)));}
export async function digest(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
}
export function equal(a: string, b: string) {
  const left = new TextEncoder().encode(a), right = new TextEncoder().encode(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
async function derive(value: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => scrypt(value, salt, 32, {N, r, p, maxmem: 64 * 1024 * 1024}, (error, key) => {
    if (error) reject(error); else resolve(key.toString('hex'));
  }));
}
export async function hashSecret(value: string) {
  const salt = randomSecret();
  return `scrypt$${N}$${r}$${p}$${salt}$${await derive(value, salt)}`;
}
export async function verifySecret(value: string, stored: string) {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== `scrypt$${N}$${r}$${p}` || !/^[a-f0-9]{64}$/.test(parts[4]) || !/^[a-f0-9]{64}$/.test(parts[5])) throw Error('INVALID_ACCESS_HASH');
  return equal(await derive(value, parts[4]), parts[5]);
}
