import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describePermission,
  normalizePermissionOrigin,
  PermissionPolicyStore,
} from '../src/shared/permissions';

describe('PermissionPolicyStore', () => {
  it('default-denies unknown origins and permissions', () => {
    const store = new PermissionPolicyStore();
    assert.equal(store.check('https://example.com', 'media'), false);
    assert.equal(store.check('https://example.com', 'geolocation'), false);
    assert.equal(store.check('https://example.com', 'notifications'), false);
    assert.equal(store.check('file:///etc/passwd', 'media'), false);
    assert.equal(store.check('', 'fullscreen'), false);
  });

  it('auto-allows fullscreen for valid http(s) origins only', () => {
    const store = new PermissionPolicyStore();
    assert.equal(store.check('https://video.example.com', 'fullscreen'), true);
    assert.equal(store.check('file:///tmp/test.html', 'fullscreen'), false);
  });

  it('scopes allow/deny decisions strictly to origin and permission', () => {
    const store = new PermissionPolicyStore();
    store.setDecision('https://meet.example.com', 'media', 'allow');
    assert.equal(store.check('https://meet.example.com', 'media'), true);
    assert.equal(store.check('https://meet.example.com', 'geolocation'), false);
    assert.equal(store.check('https://evil.example.com', 'media'), false);

    store.setDecision('https://meet.example.com', 'media', 'deny');
    assert.equal(store.check('https://meet.example.com', 'media'), false);
  });

  it('normalizes origins and rejects non-http(s) schemes', () => {
    assert.equal(normalizePermissionOrigin('https://example.com/path?x=1'), 'https://example.com');
    assert.equal(normalizePermissionOrigin('http://localhost:3000/app'), 'http://localhost:3000');
    assert.equal(normalizePermissionOrigin('file:///Users/test/a.html'), null);
    assert.equal(normalizePermissionOrigin('data:text/html,hi'), null);
    assert.equal(normalizePermissionOrigin(undefined), null);
  });

  it('describes mediaTypes accurately', () => {
    assert.equal(describePermission('media', ['video']), 'use your camera');
    assert.equal(describePermission('media', ['audio']), 'use your microphone');
    assert.equal(describePermission('media', ['audio', 'video']), 'use your camera and microphone');
  });
});
