import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import type { CommandBarMode } from '../shared/types';

export interface MenuActions {
  openCommandBar: (mode: CommandBarMode) => void;
  closeCurrentTab: (forceDelete?: boolean) => void;
  reopenClosedTab: () => void;
  undoOrReopenClosedTab: () => void;
  reloadCurrentTab: (ignoreCache?: boolean) => void;
  goBack: () => void;
  goForward: () => void;
  toggleSidebar: () => void;
  copyCurrentUrl: () => void;
  activateFavoriteByIndex: (index: number) => void;
  switchSpaceByIndex: (index: number) => void;
  switchSpaceDelta: (delta: -1 | 1) => void;
  openDevTools: () => void;
  openSidebarDevTools: () => void;
  importFromArc: () => void;
  checkForUpdates: () => void;
  makeDefaultBrowser: () => void;
  openFindBar: () => void;
  findStep: (forward: boolean) => void;
  toggleDownloads: () => void;
}

export function setupApplicationMenu(actions: MenuActions): void {
  const isMac = process.platform === 'darwin';

  const favoriteIndexItems: MenuItemConstructorOptions[] = Array.from(
    { length: 9 },
    (_, index): MenuItemConstructorOptions => ({
      label: `Favorite ${index + 1}`,
      accelerator: `CmdOrCtrl+${index + 1}`,
      click: () => actions.activateFavoriteByIndex(index),
    })
  );

  const spaceIndexItems: MenuItemConstructorOptions[] = Array.from(
    { length: 9 },
    (_, index): MenuItemConstructorOptions => ({
      label: `Space ${index + 1}`,
      accelerator: `Ctrl+${index + 1}`,
      click: () => actions.switchSpaceByIndex(index),
    })
  );

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              {
                label: 'Check for Updates…',
                click: () => actions.checkForUpdates(),
              },
              {
                label: 'Make Default Browser…',
                click: () => actions.makeDefaultBrowser(),
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ] as MenuItemConstructorOptions[],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab / Command Bar',
          accelerator: 'CmdOrCtrl+T',
          click: () => actions.openCommandBar('new-tab'),
        },
        {
          label: 'Focus URL Bar',
          accelerator: 'CmdOrCtrl+L',
          click: () => actions.openCommandBar('navigate'),
        },
        { type: 'separator' },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => actions.closeCurrentTab(false),
        },
        {
          label: 'Remove Pinned Tab',
          accelerator: 'CmdOrCtrl+Shift+W',
          click: () => actions.closeCurrentTab(true),
        },
        {
          label: 'Reopen Closed Tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => actions.reopenClosedTab(),
        },
        { type: 'separator' },
        {
          label: 'Import from Arc...',
          click: () => actions.importFromArc(),
        },
        ...(isMac
          ? []
          : ([
              {
                label: 'Check for Updates…',
                click: () => actions.checkForUpdates(),
              },
              {
                label: 'Make Default Browser…',
                click: () => actions.makeDefaultBrowser(),
              },
              { type: 'separator' },
              { role: 'quit' },
            ] as MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => actions.undoOrReopenClosedTab(),
        },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        {
          label: 'Copy Current URL',
          accelerator: 'CmdOrCtrl+Shift+C',
          click: () => actions.copyCurrentUrl(),
        },
        { type: 'separator' },
        {
          label: 'Find in Page…',
          accelerator: 'CmdOrCtrl+F',
          click: () => actions.openFindBar(),
        },
        {
          label: 'Find Next',
          accelerator: 'CmdOrCtrl+G',
          click: () => actions.findStep(true),
        },
        {
          label: 'Find Previous',
          accelerator: 'CmdOrCtrl+Shift+G',
          click: () => actions.findStep(false),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Sidebar',
          accelerator: 'CmdOrCtrl+S',
          click: () => actions.toggleSidebar(),
        },
        {
          label: 'Downloads',
          accelerator: 'CmdOrCtrl+J',
          click: () => actions.toggleDownloads(),
        },
        { type: 'separator' },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: () => actions.reloadCurrentTab(false),
        },
        {
          label: 'Hard Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => actions.reloadCurrentTab(true),
        },
        { type: 'separator' },
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          click: () => actions.goBack(),
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          click: () => actions.goForward(),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        {
          label: 'Tab DevTools',
          accelerator: 'CmdOrCtrl+Alt+I',
          click: () => actions.openDevTools(),
        },
        {
          label: 'UI DevTools',
          accelerator: 'CmdOrCtrl+Alt+Shift+I',
          click: () => actions.openSidebarDevTools(),
        },
      ],
    },
    {
      label: 'Spaces',
      submenu: [
        {
          label: 'Previous Space',
          accelerator: 'CmdOrCtrl+Alt+Left',
          click: () => actions.switchSpaceDelta(-1),
        },
        {
          label: 'Next Space',
          accelerator: 'CmdOrCtrl+Alt+Right',
          click: () => actions.switchSpaceDelta(1),
        },
        { type: 'separator' },
        ...spaceIndexItems,
        { type: 'separator' },
        ...favoriteIndexItems,
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
