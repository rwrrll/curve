import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getDefaultArcSidebarPath,
  getDefaultWorkspacePath,
  importArcFromFile,
  parseArcSidebar,
  writeWorkspaceAtomic,
  writeWorkspaceAtomicAsync,
} from '../src/shared/arc-importer';

function makeTab(
  id: string,
  opts: {
    title?: string | null;
    savedTitle?: string;
    savedURL?: string;
    parentID?: string | null;
    createdAt?: number;
    timeLastActiveAt?: number;
  }
): [string, Record<string, unknown>] {
  return [
    id,
    {
      id,
      title: opts.title ?? null,
      parentID: opts.parentID ?? null,
      createdAt: opts.createdAt,
      data: {
        tab: {
          savedTitle: opts.savedTitle,
          savedURL: opts.savedURL,
          timeLastActiveAt: opts.timeLastActiveAt,
        },
      },
    },
  ];
}

function makeFolder(
  id: string,
  opts: {
    title?: string | null;
    parentID?: string | null;
    childrenIds?: string[];
    createdAt?: number;
  }
): [string, Record<string, unknown>] {
  return [
    id,
    {
      id,
      title: opts.title ?? null,
      parentID: opts.parentID ?? null,
      childrenIds: opts.childrenIds ?? [],
      createdAt: opts.createdAt,
      data: {
        list: {},
      },
    },
  ];
}

function makeContainerItem(
  id: string,
  childrenIds: string[]
): [string, Record<string, unknown>] {
  return [
    id,
    {
      id,
      title: null,
      childrenIds,
      data: {
        itemContainer: {
          containerType: { spaceItems: {} },
        },
      },
    },
  ];
}

function flattenPairs(entries: Array<[string, Record<string, unknown>]>): unknown[] {
  const out: unknown[] = [];
  for (const [k, v] of entries) {
    out.push(k, v);
  }
  return out;
}

describe('parseArcSidebar', () => {
  it('skips global containers, parses alternating arrays, topApps, nested folders, titles, and timestamps', () => {
    const coreDataCreated = 700_000_000;
    const coreDataActive = 700_001_234.5;

    const fixture = {
      sidebar: {
        containers: [
          { global: {} },
          {
            topAppsContainerIDs: [{ default: true }, 'top-apps-1'],
            spaces: flattenPairs([
              [
                'space-work',
                {
                  id: 'space-work',
                  title: 'Work',
                  containerIDs: ['pinned', 'work-pinned', 'unpinned', 'work-unpinned'],
                  customInfo: {
                    iconType: { icon: 'briefcase' },
                    windowTheme: {
                      primaryColorPalette: {
                        // extendedSRGB values outside [0, 1] must be clamped
                        midTone: { red: 1.04, green: -0.05, blue: 0.5, alpha: 1 },
                      },
                    },
                  },
                },
              ],
              [
                'space-play',
                {
                  id: 'space-play',
                  title: 'Play',
                  containerIDs: ['unpinned', 'play-unpinned', 'pinned', 'play-pinned'],
                  customInfo: {
                    windowTheme: {
                      background: {
                        appearanceBased: {
                          dark: {
                            style: {
                              color: {
                                _0: {
                                  blendedGradient: {
                                    _0: {
                                      baseColors: [
                                        { red: 0.2, green: 0.6, blue: 0.8, alpha: 1 },
                                      ],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            ]),
            items: flattenPairs([
              makeContainerItem('top-apps-1', ['fav-1', 'fav-2', 'fav-missing-url']),
              makeTab('fav-1', {
                title: 'Mail',
                savedTitle: 'Inbox - Gmail',
                savedURL: 'https://mail.google.com',
                parentID: 'top-apps-1',
                createdAt: coreDataCreated,
                timeLastActiveAt: coreDataActive,
              }),
              makeTab('fav-2', {
                title: 'Calendar',
                savedTitle: 'Calendar',
                savedURL: 'https://calendar.google.com',
                parentID: 'top-apps-1',
              }),
              makeTab('fav-missing-url', {
                savedTitle: 'Empty',
                savedURL: '   ',
                parentID: 'top-apps-1',
              }),
              makeContainerItem('work-pinned', ['tab-p1', 'folder-root']),
              makeTab('tab-p1', {
                savedURL: 'https://docs.example.com/guide',
                parentID: 'work-pinned',
              }),
              makeFolder('folder-root', {
                title: 'Engineering',
                parentID: 'work-pinned',
                childrenIds: ['folder-nested', 'tab-in-root'],
                createdAt: coreDataCreated,
              }),
              makeFolder('folder-nested', {
                title: null,
                parentID: 'folder-root',
                childrenIds: ['tab-in-nested'],
              }),
              makeTab('tab-in-nested', {
                title: 'Custom Repo Name',
                savedTitle: 'GitHub - repo',
                savedURL: 'https://github.com/org/repo',
                parentID: 'folder-nested',
              }),
              makeTab('tab-in-root', {
                title: 'Linear',
                savedURL: 'https://linear.app',
                parentID: 'folder-root',
              }),
              makeContainerItem('work-unpinned', ['tab-u1', 'tab-u-nourl']),
              makeTab('tab-u1', {
                savedTitle: 'MDN Web Docs',
                savedURL: 'https://developer.mozilla.org',
                parentID: 'work-unpinned',
              }),
              makeTab('tab-u-nourl', {
                savedTitle: 'No URL',
                parentID: 'work-unpinned',
              }),
              makeContainerItem('play-pinned', []),
              makeContainerItem('play-unpinned', ['tab-play-1']),
              makeTab('tab-play-1', {
                savedTitle: 'Music',
                savedURL: 'https://music.example.com',
                parentID: 'play-unpinned',
              }),
            ]),
          },
        ],
      },
    };

    const { state, summary } = parseArcSidebar(fixture, '/fake/StorableSidebar.json');

    assert.equal(state.version, 1);
    assert.equal(state.activeSpaceId, 'space-work');
    assert.equal(state.activeTabId, null);
    assert.deepEqual(state.sidebar, { width: 244, collapsed: false });
    assert.equal(state.searchEngineUrl, 'https://www.google.com/search?q=%s');
    assert.equal(typeof state.arcMigratedAt, 'number');

    // Favorites preserve order and skip empty URL
    assert.deepEqual(state.favoriteIds, ['fav-1', 'fav-2']);

    const fav1 = state.items['fav-1'];
    assert.equal(fav1?.type, 'tab');
    if (fav1?.type === 'tab') {
      assert.equal(fav1.customTitle, 'Mail');
      assert.equal(fav1.title, 'Inbox - Gmail');
      assert.equal(fav1.url, 'https://mail.google.com');
      assert.equal(fav1.createdAt, Math.round((coreDataCreated + 978307200) * 1000));
      assert.equal(fav1.lastActiveAt, Math.round((coreDataActive + 978307200) * 1000));
    }

    // Identical item.title and savedTitle omits customTitle
    const fav2 = state.items['fav-2'];
    assert.equal(fav2?.type, 'tab');
    if (fav2?.type === 'tab') {
      assert.equal(fav2.customTitle, undefined);
      assert.equal(fav2.title, 'Calendar');
    }

    // Hostname fallback when both savedTitle and title are missing
    const tabP1 = state.items['tab-p1'];
    assert.equal(tabP1?.type, 'tab');
    if (tabP1?.type === 'tab') {
      assert.equal(tabP1.title, 'docs.example.com');
      assert.equal(tabP1.customTitle, undefined);
    }

    // Spaces and themes
    assert.equal(state.spaces.length, 2);
    const work = state.spaces[0]!;
    assert.equal(work.id, 'space-work');
    assert.equal(work.title, 'Work');
    assert.equal(work.icon, 'briefcase');
    // Clamped extendedSRGB (1.04 -> 1.0 => ff, -0.05 -> 0.0 => 00, 0.5 => 80)
    assert.equal(work.theme.accent, '#ff0080');
    assert.equal(work.theme.appearance, 'dark');
    assert.match(work.theme.surface, /^#[0-9a-f]{6}$/);
    assert.match(work.theme.surfaceEnd ?? '', /^#[0-9a-f]{6}$/);
    assert.deepEqual(work.pinnedIds, ['tab-p1', 'folder-root']);
    assert.deepEqual(work.unpinnedIds, ['tab-u1']);

    const play = state.spaces[1]!;
    assert.equal(play.id, 'space-play');
    assert.equal(play.theme.accent, '#3399cc');
    assert.equal(play.theme.appearance, 'dark');
    assert.deepEqual(play.pinnedIds, []);
    assert.deepEqual(play.unpinnedIds, ['tab-play-1']);

    // Nested folders start collapsed and keep order
    const rootFolder = state.items['folder-root'];
    assert.equal(rootFolder?.type, 'folder');
    if (rootFolder?.type === 'folder') {
      assert.equal(rootFolder.title, 'Engineering');
      assert.equal(rootFolder.collapsed, true);
      assert.deepEqual(rootFolder.childrenIds, ['folder-nested', 'tab-in-root']);
    }

    const nestedFolder = state.items['folder-nested'];
    assert.equal(nestedFolder?.type, 'folder');
    if (nestedFolder?.type === 'folder') {
      assert.equal(nestedFolder.title, 'Folder');
      assert.equal(nestedFolder.collapsed, true);
      assert.deepEqual(nestedFolder.childrenIds, ['tab-in-nested']);
    }

    // Summary counts
    assert.deepEqual(summary, {
      sourcePath: '/fake/StorableSidebar.json',
      spacesImported: 2,
      favoritesImported: 2,
      pinnedTabsImported: 3,
      unpinnedTabsImported: 2,
      foldersImported: 2,
      totalTabsImported: 7,
    });
  });

  it('extracts blendedSingleColor and assigns distinct fallback themes for empty customInfo', () => {
    const fixture = {
      sidebar: {
        containers: [
          {
            spaces: flattenPairs([
              [
                's1',
                {
                  id: 's1',
                  title: 'Single Color',
                  containerIDs: [],
                  customInfo: {
                    windowTheme: {
                      background: {
                        single: {
                          _0: {
                            style: {
                              color: {
                                _0: {
                                  blendedSingleColor: {
                                    _0: {
                                      color: { red: 0.1, green: 0.2, blue: 0.9, alpha: 1 },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              ],
              ['s2', { id: 's2', title: 'Unthemed A', containerIDs: [], customInfo: {} }],
              ['s3', { id: 's3', title: 'Unthemed B', containerIDs: [] }],
            ]),
            items: [],
          },
        ],
      },
    };

    const { state } = parseArcSidebar(fixture);
    assert.equal(state.spaces.length, 3);
    assert.equal(state.spaces[0]!.theme.accent, '#1a33e6');
    assert.match(state.spaces[1]!.theme.accent, /^#[0-9a-f]{6}$/);
    assert.match(state.spaces[2]!.theme.accent, /^#[0-9a-f]{6}$/);
    assert.notEqual(state.spaces[1]!.theme.accent, state.spaces[2]!.theme.accent);
    assert.equal(state.spaces[1]!.theme.appearance, 'dark');
    assert.equal(state.spaces[2]!.theme.appearance, 'dark');
  });

  it('guards against cycles in folder hierarchies without losing sibling tabs', () => {
    const fixture = {
      sidebar: {
        containers: [
          {
            spaces: flattenPairs([
              [
                'space-1',
                {
                  id: 'space-1',
                  title: 'Cyclic',
                  containerIDs: ['pinned', 'pinned-c'],
                },
              ],
            ]),
            items: flattenPairs([
              makeContainerItem('pinned-c', ['folder-a']),
              makeFolder('folder-a', {
                title: 'A',
                childrenIds: ['folder-b', 'folder-a', 'tab-a'],
              }),
              makeFolder('folder-b', {
                title: 'B',
                childrenIds: ['folder-a', 'tab-b'],
              }),
              makeTab('tab-a', { savedTitle: 'Tab A', savedURL: 'https://a.example.com' }),
              makeTab('tab-b', { savedTitle: 'Tab B', savedURL: 'https://b.example.com' }),
            ]),
          },
        ],
      },
    };

    const { state, summary } = parseArcSidebar(fixture);
    const folderA = state.items['folder-a'];
    const folderB = state.items['folder-b'];

    assert.equal(folderA?.type, 'folder');
    assert.equal(folderB?.type, 'folder');
    if (folderA?.type === 'folder' && folderB?.type === 'folder') {
      assert.deepEqual(folderA.childrenIds, ['folder-b', 'tab-a']);
      assert.deepEqual(folderB.childrenIds, ['tab-b']);
    }
    assert.equal(summary.foldersImported, 2);
    assert.equal(summary.pinnedTabsImported, 2);
    assert.equal(summary.totalTabsImported, 2);
  });

  it('ensures at least one default space exists when input has zero spaces', () => {
    const { state, summary } = parseArcSidebar({
      sidebar: {
        containers: [{ global: {} }],
      },
    });

    assert.equal(summary.spacesImported, 0);
    assert.equal(summary.totalTabsImported, 0);
    assert.equal(state.spaces.length, 1);
    assert.equal(state.activeSpaceId, state.spaces[0]!.id);
    assert.equal(state.activeTabId, null);
  });
});

describe('file helpers and atomic persistence', () => {
  it('resolves default paths and honors CURVE_DATA_DIR', () => {
    assert.ok(getDefaultArcSidebarPath().endsWith(path.join('Arc', 'StorableSidebar.json')));

    const prev = process.env.CURVE_DATA_DIR;
    try {
      process.env.CURVE_DATA_DIR = '/tmp/custom-curve';
      assert.equal(getDefaultWorkspacePath(), path.join('/tmp/custom-curve', 'workspace.json'));
    } finally {
      if (prev === undefined) delete process.env.CURVE_DATA_DIR;
      else process.env.CURVE_DATA_DIR = prev;
    }
  });

  it('imports from disk and writes workspace atomically', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-importer-'));
    try {
      const sourcePath = path.join(tmpDir, 'StorableSidebar.json');
      const destPath = path.join(tmpDir, 'nested', 'workspace.json');

      fs.writeFileSync(
        sourcePath,
        JSON.stringify({
          sidebar: {
            containers: [
              {
                spaces: flattenPairs([
                  [
                    's1',
                    {
                      id: 's1',
                      title: 'Main',
                      containerIDs: ['pinned', 'p1'],
                    },
                  ],
                ]),
                items: flattenPairs([
                  makeContainerItem('p1', ['t1']),
                  makeTab('t1', { savedTitle: 'Example', savedURL: 'https://example.com' }),
                ]),
              },
            ],
          },
        }),
        'utf8'
      );

      const { state, summary } = importArcFromFile(sourcePath);
      assert.equal(summary.sourcePath, sourcePath);
      assert.equal(summary.spacesImported, 1);
      assert.equal(summary.totalTabsImported, 1);

      writeWorkspaceAtomic(destPath, state);

      const written = JSON.parse(fs.readFileSync(destPath, 'utf8')) as typeof state;
      assert.deepEqual(written, state);

      const entries = fs.readdirSync(path.dirname(destPath));
      assert.deepEqual(entries, ['workspace.json']);

      const asyncDest = path.join(tmpDir, 'async-nested', 'workspace.json');
      await writeWorkspaceAtomicAsync(asyncDest, state);
      const asyncWritten = JSON.parse(fs.readFileSync(asyncDest, 'utf8')) as typeof state;
      assert.deepEqual(asyncWritten, state);
      assert.deepEqual(fs.readdirSync(path.dirname(asyncDest)), ['workspace.json']);
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(asyncDest).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(asyncDest)).mode & 0o777, 0o700);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
