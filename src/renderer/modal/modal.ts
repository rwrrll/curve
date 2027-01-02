import type { ModalBridge, ModalOpenPayload, ModalResult } from '../../shared/types';
import { installTooltips, setTooltip } from '../shared/tooltips';

declare global {
  interface Window {
    arcModal: ModalBridge;
  }
}

const backdrop = document.getElementById('backdrop') as HTMLDivElement;
const modalTitle = document.getElementById('modal-title') as HTMLHeadingElement;
const modalClose = document.getElementById('modal-close') as HTMLButtonElement;
const modalBody = document.getElementById('modal-body') as HTMLDivElement;

function cancel(): void {
  modalBody.replaceChildren();
  void window.arcModal.cancel();
}

function submitModal(result: ModalResult): void {
  modalBody.replaceChildren();
  void window.arcModal.submit(result);
}

function createFooter(submitLabel: string): HTMLDivElement {
  const footer = document.createElement('div');
  footer.className = 'modal-footer';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'modal-btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', cancel);

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'modal-btn primary';
  submitBtn.textContent = submitLabel;

  footer.append(cancelBtn, submitBtn);
  return footer;
}

function renderModal(payload: ModalOpenPayload): void {
  modalBody.replaceChildren();
  const form = document.createElement('form');
  form.className = 'modal-form';

  if (payload.kind === 'space') {
    modalTitle.textContent = payload.mode === 'create' ? 'New Space' : 'Space Settings';

    const nameField = document.createElement('div');
    nameField.className = 'modal-field';
    const nameLabel = document.createElement('label');
    nameLabel.className = 'modal-label';
    nameLabel.textContent = 'Space Name';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'modal-input';
    nameInput.placeholder = 'e.g. Work, Personal, Research';
    nameInput.value = payload.title;
    nameField.append(nameLabel, nameInput);

    const colorField = document.createElement('div');
    colorField.className = 'modal-field';
    const colorLabel = document.createElement('label');
    colorLabel.className = 'modal-label';
    colorLabel.textContent = 'Accent Color';
    const swatchGrid = document.createElement('div');
    swatchGrid.className = 'swatch-grid';

    let selectedAccent = payload.accentHex;
    const swatchButtons: HTMLButtonElement[] = [];

    for (const hex of payload.accents) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'swatch-btn';
      swatch.style.backgroundColor = hex;
      setTooltip(swatch, hex);
      swatch.setAttribute('aria-label', `Select color ${hex}`);
      if (hex.toLowerCase() === selectedAccent.toLowerCase()) {
        swatch.classList.add('is-selected');
      }
      swatch.addEventListener('click', () => {
        selectedAccent = hex;
        for (const b of swatchButtons) {
          b.classList.toggle('is-selected', b === swatch);
        }
      });
      swatchButtons.push(swatch);
      swatchGrid.appendChild(swatch);
    }
    colorField.append(colorLabel, swatchGrid);
    form.append(nameField, colorField);

    if (payload.mode === 'edit') {
      const extra = document.createElement('div');
      extra.className = 'modal-extra-actions';

      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.className = 'modal-action-row-btn';
      importBtn.textContent = 'Import Spaces & Tabs from Arc';
      importBtn.addEventListener('click', () => {
        void window.arcModal.submit({ kind: 'space', action: 'import-arc' });
      });
      extra.appendChild(importBtn);

      if (payload.canDelete) {
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'modal-action-row-btn danger';
        deleteBtn.textContent = 'Delete Space';
        deleteBtn.addEventListener('click', () => {
          void window.arcModal.submit({ kind: 'space', action: 'delete' });
        });
        extra.appendChild(deleteBtn);
      }

      form.appendChild(extra);
    }

    form.appendChild(createFooter(payload.mode === 'create' ? 'Create Space' : 'Save'));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const title = nameInput.value.trim();
      if (!title) {
        nameInput.focus();
        return;
      }
      void window.arcModal.submit({
        kind: 'space',
        action: 'save',
        title,
        accentHex: selectedAccent,
      });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => {
      nameInput.focus();
      nameInput.select();
    });
    return;
  }

  if (payload.kind === 'folder') {
    modalTitle.textContent = payload.isSubfolder ? 'New Subfolder' : 'New Folder';

    const field = document.createElement('div');
    field.className = 'modal-field';
    const label = document.createElement('label');
    label.className = 'modal-label';
    label.textContent = payload.isSubfolder ? 'Subfolder Name' : 'Folder Name';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'modal-input';
    input.placeholder = 'e.g. Docs, Projects, Reading';
    field.append(label, input);

    form.append(field, createFooter('Create Folder'));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const title = input.value.trim();
      if (!title) {
        input.focus();
        return;
      }
      void window.arcModal.submit({ kind: 'folder', title });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => input.focus());
    return;
  }

  if (payload.kind === 'tab-in-folder') {
    modalTitle.textContent = 'New Tab in Folder';

    const field = document.createElement('div');
    field.className = 'modal-field';
    const label = document.createElement('label');
    label.className = 'modal-label';
    label.textContent = `URL or search for "${payload.folderTitle}"`;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'modal-input';
    input.placeholder = 'https://example.com or search query';
    field.append(label, input);

    form.append(field, createFooter('Add Tab'));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const rawInput = input.value.trim();
      if (!rawInput) {
        input.focus();
        return;
      }
      void window.arcModal.submit({ kind: 'tab-in-folder', rawInput });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => input.focus());
    return;
  }

  if (payload.kind === 'http-auth') {
    modalTitle.textContent = payload.isProxy ? 'Proxy Authentication' : 'Sign In';

    const context = document.createElement('div');
    context.className = 'modal-auth-context';

    const originRow = document.createElement('div');
    originRow.className = 'modal-auth-origin';
    const prefix = document.createElement('span');
    prefix.className = 'modal-auth-prefix';
    prefix.textContent = payload.isProxy ? 'Proxy ' : `${payload.protocol}//`;
    originRow.appendChild(prefix);

    if (payload.subdomain) {
      const subSpan = document.createElement('span');
      subSpan.className = 'modal-auth-sub';
      subSpan.textContent = payload.subdomain;
      originRow.appendChild(subSpan);
    }

    const domainSpan = document.createElement('span');
    domainSpan.className = 'modal-auth-domain';
    domainSpan.textContent = payload.domain;
    originRow.appendChild(domainSpan);
    context.appendChild(originRow);

    if (payload.realm) {
      const realmEl = document.createElement('div');
      realmEl.className = 'modal-auth-realm';
      realmEl.textContent = `Realm: ${payload.realm}`;
      context.appendChild(realmEl);
    }

    if (payload.insecure) {
      const warnEl = document.createElement('div');
      warnEl.className = 'modal-auth-warning';
      warnEl.textContent = 'Connection is not private (HTTP). Credentials will be sent unencrypted.';
      context.appendChild(warnEl);
    }

    const userField = document.createElement('div');
    userField.className = 'modal-field';
    const userLabel = document.createElement('label');
    userLabel.className = 'modal-label';
    userLabel.textContent = 'Username';
    const userInput = document.createElement('input');
    userInput.type = 'text';
    userInput.id = 'auth-username';
    userInput.className = 'modal-input';
    userInput.autocomplete = 'username';
    userField.append(userLabel, userInput);

    const passField = document.createElement('div');
    passField.className = 'modal-field';
    const passLabel = document.createElement('label');
    passLabel.className = 'modal-label';
    passLabel.textContent = 'Password';
    const passInput = document.createElement('input');
    passInput.type = 'password';
    passInput.id = 'auth-password';
    passInput.className = 'modal-input';
    passInput.autocomplete = 'current-password';
    passField.append(passLabel, passInput);

    form.append(context, userField, passField, createFooter('Sign In'));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const username = userInput.value;
      const password = passInput.value;
      passInput.value = '';
      void window.arcModal.submit({ kind: 'http-auth', username, password });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => userInput.focus());
    return;
  }

  if (payload.kind === 'new-private-session') {
    modalTitle.textContent = 'New Private Session';

    const copy = document.createElement('div');
    copy.className = 'modal-prompt-copy';

    const question = document.createElement('p');
    question.className = 'modal-prompt-question';
    question.textContent = 'What should happen to existing tabs?';

    const detail = document.createElement('p');
    detail.className = 'modal-prompt-detail';
    detail.textContent =
      'Cookies, storage, cache, and permissions will be cleared.';

    copy.append(question, detail);

    const footer = document.createElement('div');
    footer.className = 'modal-footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'modal-btn';
    cancelBtn.id = 'btn-private-session-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', cancel);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-btn danger';
    closeBtn.id = 'btn-private-session-close';
    closeBtn.textContent = 'Close tabs';
    closeBtn.addEventListener('click', () => {
      void window.arcModal.submit({ kind: 'new-private-session', action: 'close' });
    });

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'submit';
    reloadBtn.className = 'modal-btn primary';
    reloadBtn.id = 'btn-private-session-reload';
    reloadBtn.textContent = 'Reload tabs';

    footer.append(cancelBtn, closeBtn, reloadBtn);
    form.append(copy, footer);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void window.arcModal.submit({ kind: 'new-private-session', action: 'reload' });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => reloadBtn.focus());
    return;
  }

  if (payload.kind === 'webauthn-account') {
    modalTitle.textContent = 'Choose a Passkey';

    const context = document.createElement('div');
    context.className = 'modal-auth-context';

    const rpRow = document.createElement('div');
    rpRow.className = 'modal-auth-origin';
    const prefix = document.createElement('span');
    prefix.className = 'modal-auth-prefix';
    prefix.textContent = 'Sign in to\u00a0';
    const domain = document.createElement('span');
    domain.className = 'modal-auth-domain';
    domain.textContent = payload.relyingPartyId || 'this site';
    rpRow.append(prefix, domain);
    context.appendChild(rpRow);

    const list = document.createElement('div');
    list.className = 'modal-webauthn-list';
    list.setAttribute('role', 'listbox');

    let firstBtn: HTMLButtonElement | null = null;
    for (const account of payload.accounts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'modal-webauthn-account-btn';
      btn.dataset.credentialId = account.credentialId;

      const primary = document.createElement('span');
      primary.className = 'modal-webauthn-primary';
      primary.textContent = account.primaryLabel;
      btn.appendChild(primary);

      if (account.secondaryLabel) {
        const secondary = document.createElement('span');
        secondary.className = 'modal-webauthn-secondary';
        secondary.textContent = account.secondaryLabel;
        btn.appendChild(secondary);
      }

      btn.addEventListener('click', () => {
        submitModal({
          kind: 'webauthn-account',
          credentialId: account.credentialId,
        });
      });

      if (!firstBtn) firstBtn = btn;
      list.appendChild(btn);
    }

    const footer = document.createElement('div');
    footer.className = 'modal-footer';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'modal-btn';
    cancelBtn.id = 'btn-webauthn-account-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', cancel);
    footer.appendChild(cancelBtn);

    form.append(context, list, footer);
    modalBody.appendChild(form);
    window.requestAnimationFrame(() => (firstBtn ?? cancelBtn).focus());
    return;
  }

  if (payload.kind === 'webauthn-pending') {
    modalTitle.textContent =
      payload.operation === 'create' ? 'Passkey or Security Key' : 'Verify with Security Key';

    const context = document.createElement('div');
    context.className = 'modal-auth-context';

    const statusRow = document.createElement('div');
    statusRow.className = 'modal-webauthn-status-row';
    const dot = document.createElement('span');
    dot.className = 'modal-webauthn-pulse';
    const originText = document.createElement('span');
    originText.className = 'modal-auth-domain';
    originText.textContent = payload.host;
    statusRow.append(dot, originText);
    context.appendChild(statusRow);

    const copy = document.createElement('div');
    copy.className = 'modal-prompt-copy';

    const question = document.createElement('p');
    question.className = 'modal-prompt-question';
    question.textContent = 'Waiting for a security key or passkey…';

    const detail = document.createElement('p');
    detail.className = 'modal-prompt-detail';
    detail.textContent =
      payload.platform === 'darwin'
        ? 'Touch your USB security key to continue, or cancel to use another verification method (such as 1Password or Google Prompt).'
        : 'Touch your USB security key (such as a YubiKey) to continue, or cancel to use another method. Security keys requiring a FIDO2 PIN are not supported yet.';

    copy.append(question, detail);

    const footer = document.createElement('div');
    footer.className = 'modal-footer';

    const disableBtn = document.createElement('button');
    disableBtn.type = 'button';
    disableBtn.className = 'modal-btn';
    disableBtn.id = 'btn-webauthn-disable';
    disableBtn.textContent = 'Skip passkeys';
    setTooltip(
      disableBtn,
      'Disable passkey prompts on this device (re-enable anytime in View → Allow Passkeys & Security Keys)',
    );
    disableBtn.addEventListener('click', () => {
      submitModal({ kind: 'webauthn-pending', action: 'disable' });
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'submit';
    cancelBtn.className = 'modal-btn primary';
    cancelBtn.id = 'btn-webauthn-cancel';
    cancelBtn.textContent = 'Cancel';

    footer.append(disableBtn, cancelBtn);
    form.append(context, copy, footer);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      submitModal({ kind: 'webauthn-pending', action: 'cancel' });
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => cancelBtn.focus());
    return;
  }

  if (payload.kind === 'certificate-error') {
    modalTitle.textContent = 'Connection Not Private';

    const context = document.createElement('div');
    context.className = 'modal-auth-context modal-cert-context';

    const originRow = document.createElement('div');
    originRow.className = 'modal-auth-origin';
    const prefix = document.createElement('span');
    prefix.className = 'modal-auth-prefix';
    prefix.textContent = `${payload.protocol}//`;
    originRow.appendChild(prefix);

    if (payload.subdomain) {
      const subSpan = document.createElement('span');
      subSpan.className = 'modal-auth-sub';
      subSpan.textContent = payload.subdomain;
      originRow.appendChild(subSpan);
    }

    const domainSpan = document.createElement('span');
    domainSpan.className = 'modal-auth-domain';
    domainSpan.textContent = payload.domain;
    originRow.appendChild(domainSpan);
    context.appendChild(originRow);

    const errTitle = document.createElement('div');
    errTitle.className = 'modal-cert-error-title';
    errTitle.textContent = payload.errorTitle;
    context.appendChild(errTitle);

    const errSummary = document.createElement('div');
    errSummary.className = 'modal-cert-error-summary';
    errSummary.textContent = payload.errorSummary;
    context.appendChild(errSummary);

    const details = document.createElement('details');
    details.className = 'modal-cert-details';

    const detailsSummary = document.createElement('summary');
    detailsSummary.className = 'modal-cert-details-toggle';
    detailsSummary.textContent = 'Certificate Details';
    details.appendChild(detailsSummary);

    const metaList = document.createElement('dl');
    metaList.className = 'modal-cert-meta';

    const addMetaRow = (labelText: string, valueText: string, mono = false): void => {
      const dt = document.createElement('dt');
      dt.textContent = labelText;
      const dd = document.createElement('dd');
      if (mono) dd.className = 'is-mono';
      dd.textContent = valueText;
      metaList.append(dt, dd);
    };

    addMetaRow('Error', payload.errorCode, true);
    addMetaRow(
      'Subject',
      payload.isSelfSigned ? `${payload.subject} (self-signed)` : payload.subject,
    );
    addMetaRow('Issuer', payload.issuer);
    addMetaRow('Validity', `${payload.validFrom} – ${payload.validTo}`);
    addMetaRow('Fingerprint', payload.fingerprint, true);

    details.appendChild(metaList);

    const scopeNote = document.createElement('p');
    scopeNote.className = 'modal-prompt-detail';
    scopeNote.textContent =
      'Only continue if you trust this network and device. Accepting trusts this exact certificate for this host for the current session only.';

    const footer = document.createElement('div');
    footer.className = 'modal-footer';

    const proceedBtn = document.createElement('button');
    proceedBtn.type = 'button';
    proceedBtn.className = 'modal-btn danger';
    proceedBtn.id = 'btn-cert-proceed';
    proceedBtn.textContent = 'Proceed Anyway';
    proceedBtn.addEventListener('click', () => {
      submitModal({ kind: 'certificate-error', action: 'proceed' });
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'submit';
    cancelBtn.className = 'modal-btn primary';
    cancelBtn.id = 'btn-cert-cancel';
    cancelBtn.textContent = 'Go Back';

    footer.append(proceedBtn, cancelBtn);
    form.append(context, details, scopeNote, footer);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      cancel();
    });

    modalBody.appendChild(form);
    window.requestAnimationFrame(() => cancelBtn.focus());
    return;
  }

  modalTitle.textContent = 'Rename Tab';
  const field = document.createElement('div');
  field.className = 'modal-field';
  const label = document.createElement('label');
  label.className = 'modal-label';
  label.textContent = 'Tab Name';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'modal-input';
  input.value = payload.currentTitle;
  field.append(label, input);

  form.append(field, createFooter('Save'));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    void window.arcModal.submit({ kind: 'rename-tab', title });
  });

  modalBody.appendChild(form);
  window.requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

backdrop.addEventListener('click', (ev) => {
  if (ev.target === backdrop) cancel();
});

modalClose.addEventListener('click', cancel);

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    cancel();
  }
});

installTooltips();
window.arcModal.onOpen(renderModal);
