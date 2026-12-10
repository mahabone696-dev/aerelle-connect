import { describe, it, expect } from 'vitest';

import {
  MAX_SYNC_BATCH,
  normalizeSyncContact,
  parseSyncBody,
} from './contact-sync';

describe('normalizeSyncContact', () => {
  it('accepts a full item and trims whitespace', () => {
    const res = normalizeSyncContact({
      external_id: '  member-1 ',
      phone: ' +14155550123 ',
      name: ' Jo ',
      email: ' jo@x.y ',
      company: ' Studio ',
      extra: 'ignored',
    });
    expect(res).toEqual({
      ok: true,
      value: {
        externalId: 'member-1',
        phone: '+14155550123',
        name: 'Jo',
        email: 'jo@x.y',
        company: 'Studio',
      },
    });
  });

  it('requires external_id and phone', () => {
    expect(normalizeSyncContact({ phone: '+1415' })).toEqual({
      ok: false,
      error: "'external_id' is required",
    });
    expect(normalizeSyncContact({ external_id: 'm1' })).toEqual({
      ok: false,
      error: "'phone' is required",
    });
    expect(normalizeSyncContact({ external_id: '  ', phone: '+1' })).toEqual({
      ok: false,
      error: "'external_id' is required",
    });
  });

  it('defaults optional fields to null and drops empties', () => {
    const res = normalizeSyncContact({ external_id: 'm1', phone: '+1415', name: '  ' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.name).toBeNull();
      expect(res.value.email).toBeNull();
      expect(res.value.company).toBeNull();
    }
  });

  it('rejects non-objects', () => {
    expect(normalizeSyncContact(null).ok).toBe(false);
    expect(normalizeSyncContact('x').ok).toBe(false);
    expect(normalizeSyncContact(42).ok).toBe(false);
  });

  it('caps over-long external_id', () => {
    const res = normalizeSyncContact({ external_id: 'a'.repeat(500), phone: '+1' });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.externalId.length).toBe(128);
  });
});

describe('parseSyncBody', () => {
  it('parses a valid batch', () => {
    const res = parseSyncBody({
      contacts: [
        { external_id: 'm1', phone: '+14155550001' },
        { external_id: 'm2', phone: '+14155550002', name: 'Al' },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.items).toHaveLength(2);
  });

  it('rejects a non-object body and a missing/!array contacts', () => {
    expect(parseSyncBody(null).ok).toBe(false);
    expect(parseSyncBody({}).ok).toBe(false);
    expect(parseSyncBody({ contacts: 'nope' }).ok).toBe(false);
  });

  it('rejects empty and oversized batches', () => {
    expect(parseSyncBody({ contacts: [] })).toEqual({
      ok: false,
      error: "'contacts' must not be empty",
    });
    const tooMany = Array.from({ length: MAX_SYNC_BATCH + 1 }, (_, i) => ({
      external_id: `m${i}`,
      phone: '+1415',
    }));
    const res = parseSyncBody({ contacts: tooMany });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain(`${MAX_SYNC_BATCH}`);
  });

  it('reports the index of the first bad item', () => {
    const res = parseSyncBody({
      contacts: [
        { external_id: 'm1', phone: '+1415' },
        { external_id: 'm2' }, // missing phone
      ],
    });
    expect(res).toEqual({ ok: false, error: "contacts[1]: 'phone' is required" });
  });

  it('accepts exactly MAX_SYNC_BATCH items', () => {
    const max = Array.from({ length: MAX_SYNC_BATCH }, (_, i) => ({
      external_id: `m${i}`,
      phone: '+1415',
    }));
    expect(parseSyncBody({ contacts: max }).ok).toBe(true);
  });
});
