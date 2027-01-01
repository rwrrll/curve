import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describePermission,
  evaluatePopupRequest,
  normalizePermissionOrigin,
  PermissionPolicyStore,
  PROMPTABLE_PERMISSION_LABELS,
  tryConsumeExternalProtocolRateLimit,
  tryConsumePopupRateLimit,
  validateExternalProtocolUrl,
} from '../src/shared/permissions';

describe('PermissionPolicyStore', () => {
  it('default-denies unknown origins and permissions', () => {
    const store = new PermissionPolicyStore();
    assert.equal(store.check('https://example.com', 'media'), false);
    assert.equal(store.check('https://example.com', 'geolocation'), false);
    assert.equal(store.check('https://example.com', 'notifications'), false);
    assert.equal(store.check('https://example.com', 'popups'), false);
    assert.equal(store.check('file:///etc/passwd', 'media'), false);
    assert.equal(store.check('', 'fullscreen'), false);
  });

  it('auto-allows fullscreen for valid http(s) origins only', () => {
    const store = new PermissionPolicyStore();
    assert.equal(store.check('https://video.example.com', 'fullscreen'), true);
    assert.equal(store.check('file:///tmp/test.html', 'fullscreen'), false);
  });

  it('scopes allow/deny decisions strictly to origin, permission, and audio vs video mediaTypes', () => {
    const store = new PermissionPolicyStore();
    store.setDecision('https://meet.example.com', 'media', 'allow', ['audio']);

    // Audio-only consent must NOT grant camera or combined media
    assert.equal(store.check('https://meet.example.com', 'media', 'audio'), true);
    assert.equal(store.check('https://meet.example.com', 'media', 'video'), false);
    assert.equal(store.getDecision('https://meet.example.com', 'media', ['video']), null);
    assert.equal(store.getDecision('https://meet.example.com', 'media', ['audio', 'video']), null);
    assert.deepEqual(store.getPendingKeys('https://meet.example.com', 'media', ['audio', 'video']), ['media:video']);

    assert.equal(store.check('https://meet.example.com', 'geolocation'), false);
    assert.equal(store.check('https://evil.example.com', 'media', 'audio'), false);

    store.setDecision('https://meet.example.com', 'media', 'allow', ['video']);
    assert.equal(store.check('https://meet.example.com', 'media', 'video'), true);
    assert.equal(store.getDecision('https://meet.example.com', 'media', ['audio', 'video']), 'allow');

    store.setDecision('https://meet.example.com', 'media', 'deny', ['audio']);
    assert.equal(store.check('https://meet.example.com', 'media', 'audio'), false);
    assert.equal(store.check('https://meet.example.com', 'media', 'video'), true);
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

  it('does not treat openExternal as a sticky promptable permission and validates custom app schemes safely', () => {
    assert.equal('openExternal' in PROMPTABLE_PERMISSION_LABELS, false);
    assert.deepEqual(validateExternalProtocolUrl('mailto:user@example.com'), {
      url: 'mailto:user@example.com',
      scheme: 'mailto:',
      displayUrl: 'mailto:user@example.com',
    });
    assert.deepEqual(validateExternalProtocolUrl('tel:+1-555-0100'), {
      url: 'tel:+1-555-0100',
      scheme: 'tel:',
      displayUrl: 'tel:+1-555-0100',
    });

    // Desktop app deep links and OAuth callbacks (including dotted schemes & long JWT tokens)
    assert.deepEqual(validateExternalProtocolUrl('app.cradle://auth/callback?code=abc123'), {
      url: 'app.cradle://auth/callback?code=abc123',
      scheme: 'app.cradle:',
      displayUrl: 'app.cradle://auth/callback?code=abc123',
    });
    assert.deepEqual(validateExternalProtocolUrl('vscode://file/tmp/a'), {
      url: 'vscode://file/tmp/a',
      scheme: 'vscode:',
      displayUrl: 'vscode://file/tmp/a',
    });
    const longJwtCallback = `app.cradle://auth?token=${'a'.repeat(3000)}`;
    const validatedLong = validateExternalProtocolUrl(longJwtCallback);
    assert.ok(validatedLong);
    assert.equal(validatedLong.scheme, 'app.cradle:');
    assert.equal(validatedLong.url, longJwtCallback);
    assert.equal(validatedLong.displayUrl.length, 200);
    assert.ok(validatedLong.displayUrl.endsWith('…'));

    // Dangerous, web-internal, network-share, and exploit-prone schemes must stay blocked
    for (const blocked of [
      'http://example.com',
      'https://example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'blob:https://example.com/123',
      'curve://history',
      'chrome://settings',
      'smb://evil.example/share',
      'afp://evil.example/share',
      'ssh://user@evil.example',
      'applescript://com.apple.scripteditor',
      'ms-msdt:/id PCWDiagnostic',
      'search-ms:query=test',
      'mailto:a@b.com\nX-Inject: 1',
      'mailto:\u202eevil@example.com',
      `app.cradle://auth?token=${'x'.repeat(20_000)}`,
      undefined,
    ]) {
      assert.equal(validateExternalProtocolUrl(blocked), null, `expected blocked: ${String(blocked)}`);
    }
  });

  it('rate-limits external protocol prompts per origin', () => {
    const timestamps: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      assert.equal(tryConsumeExternalProtocolRateLimit(timestamps, 1_000 + i * 100, 10_000, 5), true);
    }
    assert.equal(tryConsumeExternalProtocolRateLimit(timestamps, 2_000, 10_000, 5), false);
    assert.equal(tryConsumeExternalProtocolRateLimit(timestamps, 12_000, 10_000, 5), true);
  });

  it('scopes popup activation and origin attribution per requesting frame', () => {
    const mainClick = { at: 10_000, frameOrigin: 'https://news.example', frameId: 1 };

    // Main-frame click + main-frame popup (with referrer or noreferrer) allowed
    assert.deepEqual(
      evaluatePopupRequest({
        now: 10_200,
        lastActivation: mainClick,
        referrerUrl: 'https://news.example/article',
        focusedFrameOrigin: 'https://news.example',
        focusedFrameId: 1,
        topLevelUrl: 'https://news.example/article',
      }),
      { requestingOrigin: 'https://news.example', hasMatchingFrameActivation: true },
    );
    assert.deepEqual(
      evaluatePopupRequest({
        now: 10_200,
        lastActivation: mainClick,
        referrerUrl: '',
        focusedFrameOrigin: 'https://news.example',
        focusedFrameId: 1,
        topLevelUrl: 'https://news.example/article',
      }),
      { requestingOrigin: 'https://news.example', hasMatchingFrameActivation: true },
    );

    // Cross-origin ad iframe cannot hijack main-frame click, and prompt is attributed to ad origin
    assert.deepEqual(
      evaluatePopupRequest({
        now: 10_150,
        lastActivation: mainClick,
        referrerUrl: 'https://ads.thirdparty.example/banner',
        focusedFrameOrigin: 'https://news.example',
        focusedFrameId: 1,
        topLevelUrl: 'https://news.example/article',
      }),
      { requestingOrigin: 'https://ads.thirdparty.example', hasMatchingFrameActivation: false },
    );

    // Focus switched to another frame before popup -> reject activation
    assert.deepEqual(
      evaluatePopupRequest({
        now: 10_150,
        lastActivation: mainClick,
        referrerUrl: '',
        focusedFrameOrigin: 'https://ads.thirdparty.example',
        focusedFrameId: 7,
        topLevelUrl: 'https://news.example/article',
      }),
      { requestingOrigin: 'https://ads.thirdparty.example', hasMatchingFrameActivation: false },
    );

    // Expired activation (> 1000ms) rejected
    assert.deepEqual(
      evaluatePopupRequest({
        now: 12_000,
        lastActivation: mainClick,
        referrerUrl: 'https://news.example/article',
        focusedFrameOrigin: 'https://news.example',
        focusedFrameId: 1,
        topLevelUrl: 'https://news.example/article',
      }),
      { requestingOrigin: 'https://news.example', hasMatchingFrameActivation: false },
    );
  });

  it('rate-limits bursts of popups per tab window', () => {
    const timestamps: number[] = [];
    assert.equal(tryConsumePopupRateLimit(timestamps, 1_000, 10_000, 3), true);
    assert.equal(tryConsumePopupRateLimit(timestamps, 2_000, 10_000, 3), true);
    assert.equal(tryConsumePopupRateLimit(timestamps, 3_000, 10_000, 3), true);
    assert.equal(tryConsumePopupRateLimit(timestamps, 4_000, 10_000, 3), false);
    // After window elapses, allowed again
    assert.equal(tryConsumePopupRateLimit(timestamps, 12_000, 10_000, 3), true);
  });

  it('lists, tags active capture permissions, and revokes individual or all grants per origin', () => {
    const store = new PermissionPolicyStore();
    store.setDecision('https://meet.example', 'media', 'allow', ['video']);
    store.setDecision('https://meet.example', 'notifications', 'deny');

    const entries = store.listOriginPermissions('https://meet.example/room');
    assert.deepEqual(entries, [
      { key: 'media:video', label: 'Camera', decision: 'allow', sensitiveCapture: true },
      { key: 'notifications', label: 'Notifications', decision: 'deny', sensitiveCapture: false },
    ]);

    assert.equal(store.revokePermissionKey('https://meet.example', 'media:video'), true);
    assert.equal(store.check('https://meet.example', 'media', 'video'), false);
    assert.equal(store.listOriginPermissions('https://meet.example').length, 1);

    assert.equal(store.clearOrigin('https://meet.example'), true);
    assert.equal(store.listOriginPermissions('https://meet.example').length, 0);
    assert.deepEqual(store.getAllPermissionsByOrigin(), {});
  });
});
