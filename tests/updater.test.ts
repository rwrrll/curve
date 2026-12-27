import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTaggedLinuxInstallCommand,
  compareSemver,
  isTrustedReleaseAssetUrl,
  selectLinuxReleaseAssets,
} from '../src/main/updater';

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
  const base = 'https://github.com/rwrrll/curve/releases/download/v0.1.7';
  const assets = [
    { name: 'Curve-0.1.7-linux-x64.tar.gz', browser_download_url: `${base}/Curve-0.1.7-linux-x64.tar.gz` },
    { name: 'Curve-0.1.7-linux-x64.tar.gz.sha256', browser_download_url: `${base}/Curve-0.1.7-linux-x64.tar.gz.sha256` },
    { name: 'Curve-0.1.7-linux-arm64.tar.gz', browser_download_url: `${base}/Curve-0.1.7-linux-arm64.tar.gz` },
    { name: 'curve-bin.PKGBUILD', browser_download_url: `${base}/curve-bin.PKGBUILD` },
  ];

  it('matches architecture tarball and its sha256 checksum from trusted release URLs', () => {
    assert.deepEqual(selectLinuxReleaseAssets(assets, 'x64'), {
      tarballName: 'Curve-0.1.7-linux-x64.tar.gz',
      tarballUrl: `${base}/Curve-0.1.7-linux-x64.tar.gz`,
      sha256Url: `${base}/Curve-0.1.7-linux-x64.tar.gz.sha256`,
    });
    assert.deepEqual(selectLinuxReleaseAssets(assets, 'arm64'), {
      tarballName: 'Curve-0.1.7-linux-arm64.tar.gz',
      tarballUrl: `${base}/Curve-0.1.7-linux-arm64.tar.gz`,
    });
  });

  it('returns null when no matching architecture tarball exists or URL is untrusted', () => {
    assert.equal(selectLinuxReleaseAssets(assets, 'ia32'), null);
    assert.equal(
      selectLinuxReleaseAssets(
        [{ name: 'Curve-0.1.7-linux-x64.tar.gz', browser_download_url: 'https://evil.example/x64.tar.gz' }],
        'x64',
      ),
      null,
    );
    assert.equal(
      selectLinuxReleaseAssets(
        [{ name: 'Curve-0.1.7-linux-x64.tar.gz', browser_download_url: 'http://github.com/rwrrll/curve/releases/download/v0.1.7/x64.tar.gz' }],
        'x64',
      ),
      null,
    );
  });
});

describe('isTrustedReleaseAssetUrl & buildTaggedLinuxInstallCommand', () => {
  it('accepts only HTTPS GitHub release download URLs for this repo', () => {
    assert.equal(
      isTrustedReleaseAssetUrl('https://github.com/rwrrll/curve/releases/download/v0.1.15/Curve.tar.gz'),
      true,
    );
    assert.equal(
      isTrustedReleaseAssetUrl('http://github.com/rwrrll/curve/releases/download/v0.1.15/Curve.tar.gz'),
      false,
    );
    assert.equal(
      isTrustedReleaseAssetUrl('https://github.com/attacker/curve/releases/download/v0.1.15/Curve.tar.gz'),
      false,
    );
    assert.equal(isTrustedReleaseAssetUrl('not-a-url'), false);
  });

  it('pins Linux install command to validated release tag and rejects malformed tags', () => {
    assert.equal(
      buildTaggedLinuxInstallCommand('v0.1.15'),
      'curl -fsSL https://raw.githubusercontent.com/rwrrll/curve/v0.1.15/scripts/install-linux.sh | bash -s -- --version 0.1.15',
    );
    assert.equal(buildTaggedLinuxInstallCommand('main'), null);
    assert.equal(buildTaggedLinuxInstallCommand('v0.1.15$(id)'), null);
    assert.equal(buildTaggedLinuxInstallCommand('0.1.15'), null);
  });
});
