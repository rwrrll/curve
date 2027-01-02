import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SEARCH_ENGINE,
  extractExternalUrlsFromArgv,
  formatDisplayUrl,
  formatLoadFailureToast,
  formatWindowTitle,
  getConnectionSecurityState,
  getDisplayHost,
  isAllowedTabUrl,
  isLocalNetworkUrl,
  getMonogram,
  getMonogramColor,
  resolveNavigationInput,
  splitDisplayUrlParts,
} from '../src/shared/url-utils';

describe('resolveNavigationInput', () => {
  it('handles empty and whitespace-only input', () => {
    assert.deepEqual(resolveNavigationInput(''), {
      url: 'about:blank',
      kind: 'url',
      displayLabel: 'about:blank',
    });
    assert.deepEqual(resolveNavigationInput('   \t\n  '), {
      url: 'about:blank',
      kind: 'url',
      displayLabel: 'about:blank',
    });
  });

  it('preserves explicit URI schemes case-insensitively', () => {
    assert.deepEqual(resolveNavigationInput('https://www.github.com/org/repo'), {
      url: 'https://www.github.com/org/repo',
      kind: 'url',
      displayLabel: 'github.com',
    });
    assert.deepEqual(resolveNavigationInput('http://localhost:3000/api'), {
      url: 'http://localhost:3000/api',
      kind: 'url',
      displayLabel: 'localhost:3000',
    });
    assert.deepEqual(resolveNavigationInput('HTTPS://EXAMPLE.COM/path'), {
      url: 'HTTPS://EXAMPLE.COM/path',
      kind: 'url',
      displayLabel: 'example.com',
    });
    assert.deepEqual(resolveNavigationInput('about:blank'), {
      url: 'about:blank',
      kind: 'url',
      displayLabel: 'about:blank',
    });
    assert.deepEqual(resolveNavigationInput('file:///Users/test/index.html'), {
      url: 'file:///Users/test/index.html',
      kind: 'url',
      displayLabel: 'file:///Users/test/index.html',
    });
    assert.deepEqual(resolveNavigationInput('chrome://settings'), {
      url: 'chrome://settings',
      kind: 'url',
      displayLabel: 'settings',
    });
    assert.deepEqual(resolveNavigationInput('mailto:hello@example.com'), {
      url: 'mailto:hello@example.com',
      kind: 'url',
      displayLabel: 'mailto:hello@example.com',
    });
  });

  it('resolves bare domains with https', () => {
    assert.deepEqual(resolveNavigationInput('github.com'), {
      url: 'https://github.com',
      kind: 'url',
      displayLabel: 'github.com',
    });
    assert.deepEqual(resolveNavigationInput('mail.google.com/mail/u/0/#inbox'), {
      url: 'https://mail.google.com/mail/u/0/#inbox',
      kind: 'url',
      displayLabel: 'mail.google.com',
    });
    assert.deepEqual(resolveNavigationInput('docs.rs'), {
      url: 'https://docs.rs',
      kind: 'url',
      displayLabel: 'docs.rs',
    });
    assert.deepEqual(resolveNavigationInput('sub.domain.co.uk/a?b=1'), {
      url: 'https://sub.domain.co.uk/a?b=1',
      kind: 'url',
      displayLabel: 'sub.domain.co.uk',
    });
    assert.deepEqual(resolveNavigationInput('foo.local'), {
      url: 'https://foo.local',
      kind: 'url',
      displayLabel: 'foo.local',
    });
  });

  it('resolves localhost, IPv4, and Tailscale/LAN host:port with http', () => {
    assert.deepEqual(resolveNavigationInput('localhost'), {
      url: 'http://localhost',
      kind: 'url',
      displayLabel: 'localhost',
    });
    assert.deepEqual(resolveNavigationInput('localhost:3000'), {
      url: 'http://localhost:3000',
      kind: 'url',
      displayLabel: 'localhost:3000',
    });
    assert.deepEqual(resolveNavigationInput('100.64.0.42:9090'), {
      url: 'http://100.64.0.42:9090',
      kind: 'url',
      displayLabel: '100.64.0.42:9090',
    });
    assert.deepEqual(resolveNavigationInput('192.168.1.1/admin'), {
      url: 'http://192.168.1.1/admin',
      kind: 'url',
      displayLabel: '192.168.1.1',
    });
    assert.deepEqual(resolveNavigationInput('devbox:8765'), {
      url: 'http://devbox:8765',
      kind: 'url',
      displayLabel: 'devbox:8765',
    });
    assert.deepEqual(resolveNavigationInput('devbox:8765/review'), {
      url: 'http://devbox:8765/review',
      kind: 'url',
      displayLabel: 'devbox:8765',
    });
    assert.deepEqual(resolveNavigationInput('my-nas:3000/clips?sort=new'), {
      url: 'http://my-nas:3000/clips?sort=new',
      kind: 'url',
      displayLabel: 'my-nas:3000',
    });
  });

  it('treats search queries and invalid host inputs as searches', () => {
    assert.deepEqual(resolveNavigationInput('how to build a browser'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', encodeURIComponent('how to build a browser')),
      kind: 'search',
      displayLabel: 'how to build a browser',
    });
    assert.deepEqual(resolveNavigationInput('singleword'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', 'singleword'),
      kind: 'search',
      displayLabel: 'singleword',
    });
    assert.deepEqual(resolveNavigationInput('999.999.999.999'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', '999.999.999.999'),
      kind: 'search',
      displayLabel: '999.999.999.999',
    });
    assert.deepEqual(resolveNavigationInput('.example.com'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', encodeURIComponent('.example.com')),
      kind: 'search',
      displayLabel: '.example.com',
    });
    assert.deepEqual(resolveNavigationInput('example.com.'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', encodeURIComponent('example.com.')),
      kind: 'search',
      displayLabel: 'example.com.',
    });
    assert.deepEqual(resolveNavigationInput('devbox:99999'), {
      url: DEFAULT_SEARCH_ENGINE.replace('%s', encodeURIComponent('devbox:99999')),
      kind: 'search',
      displayLabel: 'devbox:99999',
    });
  });

  it('uses custom searchEngineUrl when provided', () => {
    const res = resolveNavigationInput('electron tabs', 'https://duckduckgo.com/?q=%s');
    assert.deepEqual(res, {
      url: 'https://duckduckgo.com/?q=electron%20tabs',
      kind: 'search',
      displayLabel: 'electron tabs',
    });
  });
});

describe('getDisplayHost', () => {
  it('strips leading www. and preserves non-default ports', () => {
    assert.equal(getDisplayHost('https://www.github.com/org/repo'), 'github.com');
    assert.equal(getDisplayHost('http://devbox:8765/review'), 'devbox:8765');
    assert.equal(getDisplayHost('http://100.64.0.42:9090/metrics'), '100.64.0.42:9090');
    assert.equal(getDisplayHost('https://example.com:443/path'), 'example.com');
  });

  it('falls back gracefully for hostless or unparseable URLs', () => {
    assert.equal(getDisplayHost('about:blank'), 'about:blank');
    assert.equal(getDisplayHost('not a valid url'), 'not a valid url');
  });
});

describe('getMonogram', () => {
  it('picks the first alphanumeric character from title, then host, then fallback bullet', () => {
    assert.equal(getMonogram('GitHub', 'https://github.com'), 'G');
    assert.equal(getMonogram('  ✨ linear issues', 'https://linear.app'), 'L');
    assert.equal(getMonogram('   ', 'https://www.notion.so/page'), 'N');
    assert.equal(getMonogram('---', 'http://100.64.0.42:9090'), '1');
    assert.equal(getMonogram('!!!', '///'), '•');
  });
});

describe('getMonogramColor', () => {
  it('returns deterministic valid hex colors', () => {
    const colorA1 = getMonogramColor('github.com');
    const colorA2 = getMonogramColor('github.com');
    assert.equal(colorA1, colorA2);
    assert.match(colorA1, /^#[0-9A-F]{6}$/i);

    const uniqueColors = new Set(
      ['github.com', 'linear.app', 'notion.so', 'devbox:8765', 'mail.google.com', 'docs.rs', 'news.ycombinator.com', 'stripe.com'].map(
        getMonogramColor,
      ),
    );
    assert.ok(uniqueColors.size > 1);
  });
});

describe('extractExternalUrlsFromArgv', () => {
  it('extracts http and https URLs while rejecting file://, binary, entry path, and flags', () => {
    assert.deepEqual(
      extractExternalUrlsFromArgv([
        '/opt/curve/curve',
        '--ozone-platform-hint=auto',
        '--password-store=gnome-libsecret',
        'https://omarchy.org/docs',
        'http://localhost:3000/callback?code=123',
        'file:///home/user/report.html',
      ]),
      [
        'https://omarchy.org/docs',
        'http://localhost:3000/callback?code=123',
      ],
    );
  });

  it('ignores dev entrypoint args, flag values with URLs, and invalid URLs', () => {
    assert.deepEqual(
      extractExternalUrlsFromArgv([
        '/usr/bin/electron',
        '.',
        '--proxy-server=http://127.0.0.1:8080',
        '--incognito',
        'not-a-url',
        'https://',
        'https://example.com/has space',
        'mailto:user@example.com',
      ]),
      [],
    );
  });

  it('supports URLs passed after -- separator', () => {
    assert.deepEqual(
      extractExternalUrlsFromArgv([
        'curve',
        '--password-store=gnome-libsecret',
        '--',
        'https://github.com/rwrrll/curve',
      ]),
      ['https://github.com/rwrrll/curve'],
    );
  });
});

describe('formatWindowTitle', () => {
  it('includes page title and hostname for macOS accessibility and 1Password matching', () => {
    assert.equal(
      formatWindowTitle('Login', 'https://news.ycombinator.com/login'),
      'Login — news.ycombinator.com — Curve',
    );
    assert.equal(
      formatWindowTitle('GitHub — github.com', 'https://github.com/rwrrll/curve'),
      'GitHub — github.com — Curve',
    );
    assert.equal(formatWindowTitle('', 'https://appstoreconnect.apple.com'), 'appstoreconnect.apple.com — Curve');
    assert.equal(formatWindowTitle('Settings', 'about:blank'), 'Settings — Curve');
    assert.equal(formatWindowTitle(undefined, undefined), 'Curve');
  });
});

describe('isAllowedTabUrl', () => {
  it('allows http, https, and about:blank while blocking file:// and control-character bypasses', () => {
    assert.equal(isAllowedTabUrl('https://example.com/path'), true);
    assert.equal(isAllowedTabUrl('http://localhost:3000'), true);
    assert.equal(isAllowedTabUrl('about:blank'), true);
    assert.equal(isAllowedTabUrl('curve://history'), true);

    assert.equal(isAllowedTabUrl('file:///etc/passwd'), false);
    assert.equal(isAllowedTabUrl('fi\tle:///etc/passwd'), false);
    assert.equal(isAllowedTabUrl('file\n:///etc/passwd'), false);
    assert.equal(isAllowedTabUrl('\tfile:///tmp/test.html'), false);
    assert.equal(isAllowedTabUrl('javascript:alert(1)'), false);
    assert.equal(isAllowedTabUrl('data:text/html,<h1>hi</h1>'), false);
  });
});

describe('getConnectionSecurityState', () => {
  it('distinguishes secure HTTPS, insecure HTTP, and neutral internal URLs', () => {
    assert.equal(getConnectionSecurityState('https://example.com/login'), 'secure');
    assert.equal(getConnectionSecurityState('http://example.com/login'), 'insecure');
    assert.equal(getConnectionSecurityState('http://127.0.0.1:8080'), 'insecure');
    assert.equal(getConnectionSecurityState('curve://history'), 'neutral');
    assert.equal(getConnectionSecurityState('about:blank'), 'neutral');
    assert.equal(getConnectionSecurityState(''), 'neutral');
    assert.equal(getConnectionSecurityState(undefined), 'neutral');
  });
});

describe('formatDisplayUrl', () => {
  it('preserves registrable domain and port when truncating long phishing hostnames and paths', () => {
    const spoofUrl =
      'https://accounts.google.com.security.signin.verify.session.check.attacker.example:8443/login/continue';
    const formatted = formatDisplayUrl(spoofUrl, 72);
    assert.ok(formatted.length <= 72);
    assert.ok(formatted.endsWith('attacker.example:8443'), `got: ${formatted}`);
    assert.ok(formatted.startsWith('…'), `got: ${formatted}`);

    const longPath = 'https://example.com:8080/a/very/long/path/' + 'segment/'.repeat(15);
    const formattedPath = formatDisplayUrl(longPath, 72);
    assert.ok(formattedPath.length <= 72);
    assert.ok(formattedPath.startsWith('example.com:8080/'), `got: ${formattedPath}`);
    assert.ok(formattedPath.endsWith('…'), `got: ${formattedPath}`);
  });
});

describe('splitDisplayUrlParts', () => {
  it('separates subdomain, registrable domain + port, and path cleanly', () => {
    assert.deepEqual(
      splitDisplayUrlParts(
        'https://accounts.google.com.security.signin.attacker.example:8443/login/continue',
      ),
      {
        subdomain: 'accounts.google.com.security.signin.',
        domain: 'attacker.example:8443',
        path: '/login/continue',
      },
    );
    assert.deepEqual(splitDisplayUrlParts('https://sub.bank.co.uk/account'), {
      subdomain: 'sub.',
      domain: 'bank.co.uk',
      path: '/account',
    });
    assert.deepEqual(splitDisplayUrlParts('https://login.google.com.attacker.com.ar:8443/signin'), {
      subdomain: 'login.google.com.',
      domain: 'attacker.com.ar:8443',
      path: '/signin',
    });
    assert.deepEqual(splitDisplayUrlParts('https://accounts.google.com.attacker.github.io/login'), {
      subdomain: 'accounts.google.com.',
      domain: 'attacker.github.io',
      path: '/login',
    });
    assert.deepEqual(splitDisplayUrlParts('http://localhost:3000/app'), {
      subdomain: '',
      domain: 'localhost:3000',
      path: '/app',
    });
    assert.equal(splitDisplayUrlParts('about:blank'), null);
  });
});

describe('isLocalNetworkUrl & formatLoadFailureToast', () => {
  it('identifies LAN IPs and .local hostnames while excluding loopback and public domains', () => {
    assert.equal(isLocalNetworkUrl('http://10.0.0.1/'), true);
    assert.equal(isLocalNetworkUrl('https://192.168.1.1/login'), true);
    assert.equal(isLocalNetworkUrl('http://172.16.0.5:8080/'), true);
    assert.equal(isLocalNetworkUrl('http://169.254.1.1/'), true);
    assert.equal(isLocalNetworkUrl('http://100.64.0.1/'), true);
    assert.equal(isLocalNetworkUrl('https://udm.local/'), true);

    assert.equal(isLocalNetworkUrl('http://127.0.0.1:3000/'), false);
    assert.equal(isLocalNetworkUrl('http://localhost:3000/'), false);
    assert.equal(isLocalNetworkUrl('https://example.com/'), false);
    assert.equal(isLocalNetworkUrl('https://1.1.1.1/'), false);
  });

  it('adds macOS Local Network privacy hint for ERR_ADDRESS_UNREACHABLE on LAN hosts and ignores ERR_ABORTED', () => {
    assert.equal(
      formatLoadFailureToast({
        errorCode: -3,
        errorDescription: 'ERR_ABORTED',
        url: 'https://10.0.0.1/',
        platform: 'darwin',
      }),
      null,
    );

    const lanMsg = formatLoadFailureToast({
      errorCode: -109,
      errorDescription: 'ERR_ADDRESS_UNREACHABLE',
      url: 'http://10.0.0.1/',
      platform: 'darwin',
    });
    assert.ok(lanMsg?.includes('10.0.0.1'));
    assert.ok(lanMsg?.includes('Local Network'));

    const genericMsg = formatLoadFailureToast({
      errorCode: -102,
      errorDescription: 'ERR_CONNECTION_REFUSED',
      url: 'http://10.0.0.1/',
      platform: 'darwin',
    });
    assert.equal(genericMsg, 'Failed to load 10.0.0.1 (ERR_CONNECTION_REFUSED)');
  });
});
