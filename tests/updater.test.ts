import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, selectLinuxReleaseAssets } from '../src/main/updater';

describe('compareSemver', () => {
  it('compares major, minor, and patch versions with or without leading v', () => {
    assert.equal(compareSemver('v0.1.7', '0.1.6'), 1);
    assert.equal(compareSemver('0.1.6', 'v0.1.6'), 0);
    assert.equal(compareSemver('0.1.5', 'v0.1.6'), -1);
    assert.equal(compareSemver('v0.2.0', '0.1.99'), 1);
    assert.equal(compareSemver('1.0.0', '0.9.9'), 1);
  });

  it('returns 0 for unparseable versions', () => {
    assert.equal(compareSemver('latest', '0.1.6'), 0);
  });
});

describe('selectLinuxReleaseAssets', () => {
  const assets = [
    { name: 'Curve-0.1.7-linux-x64.tar.gz', browser_download_url: 'https://example.com/x64.tar.gz' },
    { name: 'Curve-0.1.7-linux-x64.tar.gz.sha256', browser_download_url: 'https://example.com/x64.sha256' },
    { name: 'Curve-0.1.7-linux-arm64.tar.gz', browser_download_url: 'https://example.com/arm64.tar.gz' },
    { name: 'curve-bin.PKGBUILD', browser_download_url: 'https://example.com/PKGBUILD' },
  ];

  it('matches architecture tarball and its sha256 checksum', () => {
    assert.deepEqual(selectLinuxReleaseAssets(assets, 'x64'), {
      tarballUrl: 'https://example.com/x64.tar.gz',
      sha256Url: 'https://example.com/x64.sha256',
    });
    assert.deepEqual(selectLinuxReleaseAssets(assets, 'arm64'), {
      tarballUrl: 'https://example.com/arm64.tar.gz',
    });
  });

  it('returns null when no matching architecture tarball exists', () => {
    assert.equal(selectLinuxReleaseAssets(assets, 'ia32'), null);
  });
});
