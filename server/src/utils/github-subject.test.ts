import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { githubSubject } from './github-subject';

it('preserves the existing private-media identity format and legacy decimal spelling', async () => {
    const expected = createHash('sha256').update('github-user:v1:7:42').digest('hex');
    expect(await githubSubject(7, '42')).toBe(expected);
    expect(await githubSubject(7, '42.0')).toBe(expected);
    expect(await githubSubject(8, '42')).not.toBe(expected);
    expect(await githubSubject(7, '43')).not.toBe(expected);
});

it('does not derive a GitHub subject for guest, merged, ambiguous or malformed identities', async () => {
    for (const openid of [undefined, '', 'guest:fixture', 'merged:42', '0', '01', '42.00', '1e2', '+42', ' 42', '42 ', '42\n', '42.0\r\n']) {
        expect(await githubSubject(7, openid)).toBeUndefined();
    }
    for (const uid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        expect(await githubSubject(uid, '42')).toBeUndefined();
    }
});
