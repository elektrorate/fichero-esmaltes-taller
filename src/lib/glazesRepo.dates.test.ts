import { describe, expect, it, vi } from 'vitest';

vi.mock('./firebase', () => ({ auth: { currentUser: null }, db: {}, getGlazeStorage: async () => null }));

import { serverTimestamp, Timestamp } from 'firebase/firestore';
import { createdAtForWrite, formatDate, sanitizeFirestore, toMillis } from './glazesRepo';

describe('sanitizeFirestore', () => {
  it('quita undefined en objetos y arrays planos', () => {
    expect(sanitizeFirestore({ a: 1, b: undefined, c: [{ d: undefined, e: 2 }] })).toEqual({ a: 1, c: [{ e: 2 }] });
  });

  it('no convierte serverTimestamp, Timestamp ni Date en mapas planos', () => {
    const sentinel = serverTimestamp();
    const ts = Timestamp.fromMillis(1_700_000_000_000);
    const date = new Date(1_700_000_000_000);
    const out = sanitizeFirestore({ createdAt: sentinel, updatedAt: ts, copies: [{ createdAt: date }] });
    expect(out.createdAt).toBe(sentinel);
    expect(out.updatedAt).toBe(ts);
    expect(out.copies[0].createdAt).toBe(date);
  });
});

describe('fechas antiguas guardadas como mapa', () => {
  it('toMillis y formatDate leen {seconds, nanoseconds}', () => {
    const legacy = { seconds: 1_788_546_472, nanoseconds: 49_000_000 };
    expect(toMillis(legacy)).toBe(1_788_546_472_000);
    expect(formatDate(legacy, 'Reciente')).not.toBe('Reciente');
  });

  it('el mapa basura de serverTimestamp no es una fecha', () => {
    expect(toMillis({ _methodName: 'serverTimestamp' })).toBe(0);
    expect(formatDate({ _methodName: 'serverTimestamp' }, 'Reciente')).toBe('Reciente');
  });

  it('createdAtForWrite repara o conserva', () => {
    const ts = Timestamp.fromMillis(1_700_000_000_000);
    expect(createdAtForWrite(ts)).toBe(ts);
    expect((createdAtForWrite({ seconds: 1_700_000_000, nanoseconds: 0 }) as Timestamp).toMillis()).toBe(1_700_000_000_000);
    expect(createdAtForWrite({ _methodName: 'serverTimestamp' })).not.toBeInstanceOf(Timestamp);
  });
});
