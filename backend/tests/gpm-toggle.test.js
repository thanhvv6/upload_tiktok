import test from 'node:test';
import assert from 'node:assert/strict';

import { canEnableGpm } from '../gpm-core.js';

test('canEnableGpm allows the toggle when a core is installed', () => {
    const core = { name: 'ChromiumCore_v157', number: 157, version: '157.0.8103.39', exe: '/x' };
    assert.deepEqual(canEnableGpm(() => core), { ok: true });
});

test('canEnableGpm refuses with a message naming GPM Login when no core is installed', () => {
    const result = canEnableGpm(() => null);
    assert.equal(result.ok, false);
    assert.match(result.error, /GPM Login/);
});
