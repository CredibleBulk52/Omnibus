import { describe, it, expect } from 'vitest';
import { blankRules, withKeys, rulesForServer, hasValue } from './RuleBuilder';

describe('rule shelf rules (2026-12-01)', () => {
  it('a new shelf starts with one empty rule, which says nothing yet', () => {
    const r = blankRules();
    expect(r.rules).toHaveLength(1);
    expect(hasValue(r)).toBe(false);
  });
  it('keys are added for the list and taken off for the server, groups included', () => {
    const from = { op: 'or', rules: [{ field: 'tag', operator: 'is', value: 'Space Opera' }, { op: 'and', rules: [{ field: 'year', operator: 'after', value: '1990' }] }] };
    const keyed = withKeys(from);
    expect(keyed.rules[0]._k).toBeTruthy();
    expect(keyed.rules[1].rules[0]._k).toBeTruthy();
    expect(rulesForServer(keyed)).toEqual(from);
    expect(hasValue(keyed)).toBe(true);
    expect(hasValue({ op: 'and', rules: [{ op: 'or', rules: [{ field: 'tag', value: ' ' }] }] })).toBe(false);
  });
});
