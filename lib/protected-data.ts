import { localKey } from './local-key.ts';

interface Sealed {
  iv: string;
  data: string;
}

function encode(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
}

function decode(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function params(field: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(field) };
}

export async function seal(field: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const data = await crypto.subtle.encrypt(params(field, iv), await localKey(), bytes);
  return { iv: encode(iv), data: encode(new Uint8Array(data)) };
}

export async function unseal<T>(field: string, value: Sealed): Promise<T> {
  const bytes = await crypto.subtle.decrypt(params(field, decode(value.iv)), await localKey(), decode(value.data));
  return JSON.parse(new TextDecoder().decode(bytes));
}
