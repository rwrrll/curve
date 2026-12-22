import type { ModalBridge, ModalOpenPayload } from '../../shared/types';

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
  void window.arcModal.cancel();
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
      swatch.title = hex;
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

window.arcModal.onOpen(renderModal);
