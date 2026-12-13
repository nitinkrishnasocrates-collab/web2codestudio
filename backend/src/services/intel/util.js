// Small helpers shared by the intelligence modules.
import { createHash } from 'node:crypto';

/** Count occurrences of each key; returns [[key,count],...] sorted by count desc. */
export const tally = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by);
export const top = (map, n = 50) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);
export const sha256 = buf => createHash('sha256').update(buf).digest('hex');
export const host = u => { try { return new URL(u).host; } catch { return null; } };
export const abs = (href, base) => { try { return new URL(href, base).href; } catch { return null; } };
export const clip = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
export const text = body => (Buffer.isBuffer(body) ? body.toString('utf8') : String(body ?? ''));
export const uniq = a => [...new Set(a)];
