import { ipcRenderer, webFrame } from 'electron';

const SWIPE_CHANNEL = 'arc:tab-swipe-nav';
const WEBAUTHN_GET_CONFIG_CHANNEL = 'arc:tab-webauthn-get-config';
const WEBAUTHN_START_CHANNEL = 'arc:tab-webauthn-start';
const WEBAUTHN_END_CHANNEL = 'arc:tab-webauthn-end';
const WEBAUTHN_CANCEL_CHANNEL = 'arc:tab-webauthn-cancel';
const WEBAUTHN_CONFIG_CHANNEL = 'arc:tab-webauthn-config';

const SWIPE_THRESHOLD = 115;
const GESTURE_RESET_MS = 180;
const COOLDOWN_MS = 650;

let accumX = 0;
let resetTimer: number | undefined;
let lastTriggerAt = 0;

function canAncestorScrollHorizontally(target: EventTarget | null, deltaX: number): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== document.documentElement && node !== document.body) {
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if (
      (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') &&
      node.scrollWidth > node.clientWidth + 1
    ) {
      if (deltaX < 0 && node.scrollLeft > 0) return true;
      if (deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1) return true;
    }
    node = node.parentElement;
  }

  const root = document.scrollingElement;
  if (root && root.scrollWidth > root.clientWidth + 1) {
    if (deltaX < 0 && root.scrollLeft > 0) return true;
    if (deltaX > 0 && root.scrollLeft + root.clientWidth < root.scrollWidth - 1) return true;
  }

  return false;
}

window.addEventListener(
  'wheel',
  (event: WheelEvent) => {
    // Ignore synthetic/untrusted events, pinch-zoom (ctrlKey), and primarily vertical scrolls
    if (!event.isTrusted) return;
    if (event.ctrlKey || event.metaKey) return;
    const absX = Math.abs(event.deltaX);
    const absY = Math.abs(event.deltaY);
    if (absX < 4 || absX <= absY * 1.4) {
      if (absY > absX) accumX = 0;
      return;
    }

    const now = Date.now();
    if (now - lastTriggerAt < COOLDOWN_MS) {
      accumX = 0;
      return;
    }

    if (canAncestorScrollHorizontally(event.target, event.deltaX)) {
      accumX = 0;
      return;
    }

    // Reset accumulation if direction reverses
    if ((accumX > 0 && event.deltaX < 0) || (accumX < 0 && event.deltaX > 0)) {
      accumX = 0;
    }

    accumX += event.deltaX;

    window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      accumX = 0;
    }, GESTURE_RESET_MS);

    if (accumX <= -SWIPE_THRESHOLD) {
      accumX = 0;
      lastTriggerAt = now;
      ipcRenderer.send(SWIPE_CHANNEL, 'back');
    } else if (accumX >= SWIPE_THRESHOLD) {
      accumX = 0;
      lastTriggerAt = now;
      ipcRenderer.send(SWIPE_CHANNEL, 'forward');
    }
  },
  { passive: true },
);

function generateHandshakeToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function buildMainWorldWebAuthnShim(token: string, initialEnabled: boolean): string {
  return `(() => {
    if (!window.isSecureContext || !navigator.credentials) return;
    const creds = navigator.credentials;
    const proto = Object.getPrototypeOf(creds);
    const origGet = proto && typeof proto.get === 'function' ? proto.get : creds.get;
    const origCreate = proto && typeof proto.create === 'function' ? proto.create : creds.create;
    if (typeof origGet !== 'function' || typeof origCreate !== 'function') return;

    const OrigAbortController = window.AbortController;
    const OrigAbortSignal = window.AbortSignal;
    const OrigDOMException = window.DOMException;
    const OrigPromise = window.Promise;
    const origAddEventListener = window.addEventListener.bind(window);
    const origRemoveEventListener = window.removeEventListener.bind(window);

    let webAuthnEnabled = ${initialEnabled ? 'true' : 'false'};
    let port = null;
    let requestSeq = 0;
    const pendingOutbox = [];
    const activeRequests = new Map();

    const makeNotAllowedError = () =>
      new OrigDOMException('The operation either timed out or was not allowed.', 'NotAllowedError');

    const postToPreload = (msg) => {
      if (port) {
        try {
          port.postMessage(msg);
        } catch {
          // Ignore closed port
        }
      } else if (pendingOutbox.length < 32) {
        pendingOutbox.push(msg);
      }
    };

    const handlePortMessage = (ev) => {
      const msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'config' && typeof msg.enabled === 'boolean') {
        webAuthnEnabled = msg.enabled;
        if (!webAuthnEnabled) {
          for (const entry of activeRequests.values()) {
            entry.cancelledByUser = true;
            try {
              entry.controller.abort();
            } catch {
              // Ignore abort errors
            }
          }
        }
      } else if (msg.type === 'cancel' && typeof msg.requestId === 'string') {
        const entry = activeRequests.get(msg.requestId);
        if (entry) {
          entry.cancelledByUser = true;
          try {
            entry.controller.abort();
          } catch {
            // Ignore abort errors
          }
        }
      }
    };

    const onHandshake = (ev) => {
      if (ev.source !== window) return;
      const data = ev.data;
      if (!data || typeof data !== 'object' || data.__curveWaHandshake !== ${JSON.stringify(token)}) {
        return;
      }
      const receivedPort = ev.ports && ev.ports[0];
      if (!receivedPort) return;
      origRemoveEventListener('message', onHandshake, true);
      port = receivedPort;
      port.onmessage = handlePortMessage;
      while (pendingOutbox.length > 0) {
        const next = pendingOutbox.shift();
        try {
          port.postMessage(next);
        } catch {
          break;
        }
      }
    };
    origAddEventListener('message', onHandshake, true);

    const wrapCeremony = (operation, origFn) => {
      return function (options) {
        if (!options || typeof options !== 'object' || !options.publicKey) {
          return origFn.call(this, options);
        }

        const isConditional = operation === 'get' && options.mediation === 'conditional';
        if (!webAuthnEnabled) {
          return OrigPromise.reject(makeNotAllowedError());
        }
        if (isConditional) {
          return origFn.call(this, options);
        }

        const pageSignal = options.signal;
        if (pageSignal && pageSignal.aborted) {
          return origFn.call(this, options);
        }

        const controller = new OrigAbortController();
        let combinedSignal = controller.signal;
        if (pageSignal) {
          if (OrigAbortSignal && typeof OrigAbortSignal.any === 'function') {
            combinedSignal = OrigAbortSignal.any([pageSignal, controller.signal]);
          } else {
            const onPageAbort = () => {
              try {
                controller.abort(pageSignal.reason);
              } catch {
                // Ignore
              }
            };
            pageSignal.addEventListener('abort', onPageAbort, { once: true });
          }
        }

        requestSeq += 1;
        const requestId = 'wa_' + requestSeq;
        const entry = { controller, cancelledByUser: false };
        activeRequests.set(requestId, entry);
        postToPreload({ type: 'start', requestId, operation });

        const nextOptions = Object.assign({}, options, { signal: combinedSignal });
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          activeRequests.delete(requestId);
          postToPreload({ type: 'end', requestId });
        };

        try {
          return OrigPromise.resolve(origFn.call(this, nextOptions)).then(
            (result) => {
              finish();
              return result;
            },
            (err) => {
              finish();
              if (entry.cancelledByUser) {
                throw makeNotAllowedError();
              }
              throw err;
            },
          );
        } catch (err) {
          finish();
          return OrigPromise.reject(err);
        }
      };
    };

    try {
      const target = proto || creds;
      Object.defineProperty(target, 'get', {
        configurable: true,
        writable: true,
        value: wrapCeremony('get', origGet),
      });
      Object.defineProperty(target, 'create', {
        configurable: true,
        writable: true,
        value: wrapCeremony('create', origCreate),
      });
    } catch {
      // Fall back silently if prototype is frozen
    }

    if (typeof window.PublicKeyCredential === 'function') {
      const pkc = window.PublicKeyCredential;
      if (typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
        const origUvpa = pkc.isUserVerifyingPlatformAuthenticatorAvailable.bind(pkc);
        try {
          Object.defineProperty(pkc, 'isUserVerifyingPlatformAuthenticatorAvailable', {
            configurable: true,
            writable: true,
            value: () => (webAuthnEnabled ? origUvpa() : OrigPromise.resolve(false)),
          });
        } catch {
          // Ignore
        }
      }
      if (typeof pkc.isConditionalMediationAvailable === 'function') {
        const origCond = pkc.isConditionalMediationAvailable.bind(pkc);
        try {
          Object.defineProperty(pkc, 'isConditionalMediationAvailable', {
            configurable: true,
            writable: true,
            value: () => (webAuthnEnabled ? origCond() : OrigPromise.resolve(false)),
          });
        } catch {
          // Ignore
        }
      }
    }
  })();`;
}

function installWebAuthnBridge(): void {
  const protocol = window.location?.protocol;
  if (protocol !== 'https:' && protocol !== 'http:') {
    return;
  }

  let initialEnabled = true;
  try {
    const config = ipcRenderer.sendSync(WEBAUTHN_GET_CONFIG_CHANNEL) as
      | { enabled?: boolean }
      | undefined;
    if (config && typeof config.enabled === 'boolean') {
      initialEnabled = config.enabled;
    }
  } catch {
    initialEnabled = true;
  }

  const token = generateHandshakeToken();
  const channel = new MessageChannel();

  channel.port1.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as { type?: unknown; requestId?: unknown; operation?: unknown } | null;
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.requestId !== 'string' || msg.requestId.length === 0 || msg.requestId.length > 64) {
      return;
    }
    if (msg.type === 'start' && (msg.operation === 'get' || msg.operation === 'create')) {
      ipcRenderer.send(WEBAUTHN_START_CHANNEL, {
        requestId: msg.requestId,
        operation: msg.operation,
      });
    } else if (msg.type === 'end') {
      ipcRenderer.send(WEBAUTHN_END_CHANNEL, {
        requestId: msg.requestId,
      });
    }
  };

  ipcRenderer.on(WEBAUTHN_CANCEL_CHANNEL, (_ev, payload: { requestId?: string } | undefined) => {
    if (payload && typeof payload.requestId === 'string') {
      channel.port1.postMessage({ type: 'cancel', requestId: payload.requestId });
    }
  });

  ipcRenderer.on(WEBAUTHN_CONFIG_CHANNEL, (_ev, payload: { enabled?: boolean } | undefined) => {
    if (payload && typeof payload.enabled === 'boolean') {
      channel.port1.postMessage({ type: 'config', enabled: payload.enabled });
    }
  });

  void webFrame
    .executeJavaScript(buildMainWorldWebAuthnShim(token, initialEnabled))
    .then(() => {
      const targetOrigin =
        window.location.origin && window.location.origin !== 'null'
          ? window.location.origin
          : '*';
      window.postMessage({ __curveWaHandshake: token }, targetOrigin, [channel.port2]);
    })
    .catch(() => {
      channel.port1.close();
      channel.port2.close();
    });
}

installWebAuthnBridge();
