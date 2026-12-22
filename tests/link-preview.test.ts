import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeLinkPreviewBounds,
  estimatePreviewWidth,
  formatLinkPreview,
} from '../src/shared/link-preview';

describe('link-preview', () => {
  it('splits http/https URLs into host and path/query/hash', () => {
    assert.deepEqual(formatLinkPreview('https://github.com/rwrrll/curve?tab=readme#install'), {
      host: 'github.com',
      rest: '/rwrrll/curve?tab=readme#install',
      full: 'https://github.com/rwrrll/curve?tab=readme#install',
    });

    assert.deepEqual(formatLinkPreview('https://example.com/'), {
      host: 'example.com',
      rest: '',
      full: 'https://example.com/',
    });
  });

  it('handles non-http schemes and empty strings gracefully', () => {
    assert.equal(formatLinkPreview('   '), null);
    assert.deepEqual(formatLinkPreview('mailto:hello@example.com'), {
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
