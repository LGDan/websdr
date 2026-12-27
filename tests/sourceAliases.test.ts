import { describe, expect, it } from 'vitest';
import {
  buildSourceAliasLookup,
  deleteSourceAlias,
  mergeSourceAliases,
  parseSourceAliasesImport,
  serializeSourceAliases,
  upsertSourceAlias,
  type SourceAlias,
} from '../src/sdr/sourceAliasesStore';

describe('Source Aliases Store', () => {
  it('upserts aliases and resolves protocol-specific overrides ahead of global aliases', () => {
    let list: SourceAlias[] = [];
    list = upsertSourceAlias(list, {
      sourceKey: 'RIC 1234567',
      protocol: 'all',
      alias: 'Generic Pager',
      color: 'slate',
    });
    list = upsertSourceAlias(list, {
      sourceKey: 'ric 1234567',
      protocol: 'pocsag',
      alias: 'Weather Alert Feed',
      notes: '153.000 MHz alert feed',
      color: 'emerald',
    });

    expect(list).toHaveLength(2);
    const lookup = buildSourceAliasLookup(list);

    expect(lookup.resolve('RIC 1234567', 'pocsag')?.alias).toBe('Weather Alert Feed');
    expect(lookup.resolve('  ric 1234567 ', 'flex')?.alias).toBe('Generic Pager');
    expect(lookup.resolve('UNKNOWN', 'pocsag')).toBeNull();
  });

  it('updates existing entry in place when upserting same (sourceKey, protocol)', () => {
    let list = upsertSourceAlias([], {
      sourceKey: 'G-EUUU',
      protocol: 'acars',
      alias: 'BA A320',
      color: 'cyan',
    });
    const origId = list[0].id;
    list = upsertSourceAlias(list, {
      sourceKey: 'g-euuu',
      protocol: 'acars',
      alias: 'British Airways A320',
      notes: 'Heathrow shuttle',
      color: 'amber',
    });

    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(origId);
    expect(list[0].alias).toBe('British Airways A320');
    expect(list[0].color).toBe('amber');

    list = deleteSourceAlias(list, origId);
    expect(list).toHaveLength(0);
  });

  it('round-trips JSON bundle export/import and accepts simple key-value maps', () => {
    const original = upsertSourceAlias(
      upsertSourceAlias([], {
        sourceKey: 'RIC 0421500',
        protocol: 'pocsag',
        alias: 'Weather Alert Feed',
        notes: 'Regional weather alerts',
        color: 'emerald',
      }),
      {
        sourceKey: '4CA123',
        protocol: 'adsb',
        alias: 'Local Air Ambulance',
        color: 'rose',
      },
    );

    const json = serializeSourceAliases(original);
    const parsed = parseSourceAliasesImport(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.aliases).toHaveLength(2);

    // Simple hand-written key/value map import
    const simpleMap = parseSourceAliasesImport(
      JSON.stringify({
        'RIC 0421500': 'Weather Feed',
        'RIC 0999111': 'Local Fire Station',
      }),
    );
    expect(simpleMap.ok).toBe(true);
    if (!simpleMap.ok) return;

    const merged = mergeSourceAliases(original, simpleMap.aliases, 'merge');
    expect(merged.added).toBe(2); // protocol 'all' is distinct from protocol 'pocsag'
    expect(merged.aliases).toHaveLength(4);

    // Invalid JSON fails cleanly
    expect(parseSourceAliasesImport('{bad json').ok).toBe(false);
    expect(parseSourceAliasesImport('{}').ok).toBe(false);
  });
});
