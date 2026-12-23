import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeLinkPreviewBounds,
  estimatePreviewHeight,
  estimatePreviewWidth,
  formatLinkPreview,
  LINK_PREVIEW_HEIGHT,
} from '../src/shared/link-preview';

describe('link-preview', () => {
  it('splits http/https URLs into PSL subdomain, registrable host+port, and path', () => {
    assert.deepEqual(formatLinkPreview('https://github.com/rwrrll/curve?tab=readme#install'), {
      subdomain: '',
      host: 'github.com',
      rest: '/rwrrll/curve?tab=readme#install',
      full: 'https://github.com/rwrrll/curve?tab=readme#install',
    });

    assert.deepEqual(formatLinkPreview('https://example.com/'), {
      subdomain: '',
      host: 'example.com',
      rest: '',
      full: 'https://example.com/',
    });

    assert.deepEqual(
      formatLinkPreview(
        'https://accounts.google.com.security.signin.attacker.example:8443/login?next=1',
      ),
      {
        subdomain: 'accounts.google.com.security.signin.',
        host: 'attacker.example:8443',
        rest: '/login?next=1',
        full: 'https://accounts.google.com.security.signin.attacker.example:8443/login?next=1',
      },
    );

    assert.deepEqual(formatLinkPreview('https://accounts.google.com.attacker.github.io/login'), {
      subdomain: 'accounts.google.com.',
      host: 'attacker.github.io',
      rest: '/login',
      full: 'https://accounts.google.com.attacker.github.io/login',
    });

    assert.deepEqual(formatLinkPreview('https://login.google.com.attacker.com.ar:8443/'), {
      subdomain: 'login.google.com.',
      host: 'attacker.com.ar:8443',
      rest: '',
      full: 'https://login.google.com.attacker.com.ar:8443/',
    });
  });

  it('expands preview height when a long registrable domain needs to wrap', () => {
    const longHost = `https://sub.${'a'.repeat(55)}attacker.com.ar:8443/path`;
    const parts = formatLinkPreview(longHost)!;
    assert.ok(estimatePreviewHeight(parts, 440) > LINK_PREVIEW_HEIGHT);
    assert.equal(estimatePreviewHeight(formatLinkPreview('https://github.com/rwrrll/curve')!, 440), LINK_PREVIEW_HEIGHT);
  });

  it('handles non-http schemes and empty strings gracefully', () => {
    assert.equal(formatLinkPreview('   '), null);
    assert.deepEqual(formatLinkPreview('mailto:hello@example.com'), {
      subdomain: '',
      host: 'mailto:',
      rest: 'hello@example.com',
      full: 'mailto:hello@example.com',
    });
  });

  it('anchors bottom-left by default and flips to bottom-right when cursor is in the bottom-left zone', () => {
    const anchor = { x: 244, y: 8, width: 1000, height: 800 };
    const pillWidth = estimatePreviewWidth(formatLinkPreview('https://example.com/docs')!, anchor.width);

    const normal = computeLinkPreviewBounds(anchor, { x: 600, y: 300 }, pillWidth);
    assert.equal(normal.x, 252); // 244 + 8
    assert.equal(normal.y, 772); // 8 + 800 - 28 - 8

    const flipped = computeLinkPreviewBounds(anchor, { x: 280, y: 780 }, pillWidth);
    assert.equal(flipped.x, 244 + 1000 - pillWidth - 8);
    assert.equal(flipped.y, 772);
  });
});
