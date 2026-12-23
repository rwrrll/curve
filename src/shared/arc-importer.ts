import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ArcMigrationSummary,
  FolderItem,
  SidebarItem,
  Space,
  SpaceTheme,
  TabItem,
  WorkspaceState,
} from './types';

/** Seconds between Unix epoch (1970-01-01) and Apple CoreData epoch (2001-01-01) */
const COREDATA_EPOCH_OFFSET_SECONDS = 978307200;

const DEFAULT_SEARCH_ENGINE_URL = 'https://www.google.com/search?q=%s';
const DEFAULT_SIDEBAR_WIDTH = 244;

const FALLBACK_ACCENT_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [108, 140, 255],
  [91, 192, 190],
  [224, 122, 95],
  [167, 139, 250],
  [104, 182, 132],
  [242, 166, 90],
  [229, 120, 156],
  [96, 165, 250],
];

interface ArcRgba {
  red?: unknown;
  green?: unknown;
  blue?: unknown;
  alpha?: unknown;
}

interface ValidRgba {
  red: number;
  green: number;
  blue: number;
}

interface ArcStyleBlock {
  style?: {
    color?: {
      _0?: {
        blendedSingleColor?: { _0?: { color?: ArcRgba } };
        blendedGradient?: { _0?: { baseColors?: unknown[] } };
      };
    };
  };
}

interface ArcWindowTheme {
  primaryColorPalette?: {
    midTone?: ArcRgba;
    tintedLight?: ArcRgba;
    shaded?: ArcRgba;
    shadedDark?: ArcRgba;
  };
  background?: {
    single?: { _0?: ArcStyleBlock };
    appearanceBased?: {
      dark?: ArcStyleBlock;
      light?: ArcStyleBlock;
    };
  };
}

interface ArcCustomInfo {
  iconType?: {
    icon?: unknown;
    emoji_v2?: unknown;
    emoji?: unknown;
  };
  windowTheme?: ArcWindowTheme;
}

interface ArcRawSpace {
  id?: unknown;
  title?: unknown;
  containerIDs?: unknown;
  customInfo?: ArcCustomInfo;
}

interface ArcTabData {
  savedTitle?: unknown;
  savedURL?: unknown;
  timeLastActiveAt?: unknown;
}

interface ArcItemData {
  tab?: ArcTabData;
  list?: unknown;
  itemContainer?: unknown;
  splitView?: unknown;
}

interface ArcRawItem {
  id?: unknown;
  title?: unknown;
  parentID?: unknown;
  childrenIds?: unknown;
  createdAt?: unknown;
  data?: ArcItemData;
}

interface ArcContainer {
  spaces?: unknown;
  items?: unknown;
  topAppsContainerIDs?: unknown;
}

interface ArcSidebarDocument {
  sidebar?: {
    containers?: unknown[];
  };
}

function isValidRgba(value: unknown): value is ValidRgba {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as ArcRgba;
  return (
    typeof candidate.red === 'number' &&
    typeof candidate.green === 'number' &&
    typeof candidate.blue === 'number' &&
    Number.isFinite(candidate.red) &&
    Number.isFinite(candidate.green) &&
    Number.isFinite(candidate.blue)
  );
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByteHex = (n: number): string =>
    Math.min(255, Math.max(0, Math.round(n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByteHex(r)}${toByteHex(g)}${toByteHex(b)}`;
}

function deriveSpaceThemeFromRgb(r: number, g: number, b: number): SpaceTheme {
  const accent = rgbToHex(r, g, b);

  // Subtly desaturate before blending into dark charcoal bases so light text stays crisp
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const dr = r * 0.85 + luma * 0.15;
  const dg = g * 0.85 + luma * 0.15;
  const db = b * 0.85 + luma * 0.15;

  // Blend ~22% accent into #13151a (19, 21, 26)
  const surface = rgbToHex(
    19 * 0.78 + dr * 0.22,
    21 * 0.78 + dg * 0.22,
    26 * 0.78 + db * 0.22
  );

  // Blend ~12% accent into #0e1015 (14, 16, 21)
  const surfaceEnd = rgbToHex(
    14 * 0.88 + dr * 0.12,
    16 * 0.88 + dg * 0.12,
    21 * 0.88 + db * 0.12
  );

  return {
    accent,
    surface,
    surfaceEnd,
    appearance: 'dark',
  };
}

function extractColorFromStyleBlock(styleBlock: ArcStyleBlock | undefined): ValidRgba | null {
  const colorInner = styleBlock?.style?.color?._0;
  if (!colorInner) return null;

  const singleColor = colorInner.blendedSingleColor?._0?.color;
  if (isValidRgba(singleColor)) return singleColor;

  const baseColors = colorInner.blendedGradient?._0?.baseColors;
  if (Array.isArray(baseColors)) {
    for (const candidate of baseColors) {
      if (isValidRgba(candidate)) return candidate;
    }
  }

  return null;
}

function extractArcSpaceRgba(customInfo: ArcCustomInfo | undefined): ValidRgba | null {
  const windowTheme = customInfo?.windowTheme;
  if (!windowTheme) return null;

  const palette = windowTheme.primaryColorPalette;
  if (palette) {
    for (const candidate of [
      palette.midTone,
      palette.tintedLight,
      palette.shaded,
      palette.shadedDark,
    ]) {
      if (isValidRgba(candidate)) return candidate;
    }
  }

  const background = windowTheme.background;
  if (background) {
    const singleColor = extractColorFromStyleBlock(background.single?._0);
    if (singleColor) return singleColor;

    const darkColor = extractColorFromStyleBlock(background.appearanceBased?.dark);
    if (darkColor) return darkColor;

    const lightColor = extractColorFromStyleBlock(background.appearanceBased?.light);
    if (lightColor) return lightColor;
  }

  return null;
}

function extractSpaceTheme(customInfo: ArcCustomInfo | undefined, spaceIndex: number): SpaceTheme {
  const rgba = extractArcSpaceRgba(customInfo);
  if (rgba) {
    return deriveSpaceThemeFromRgb(
      Math.min(1, Math.max(0, rgba.red)) * 255,
      Math.min(1, Math.max(0, rgba.green)) * 255,
      Math.min(1, Math.max(0, rgba.blue)) * 255
    );
  }
  const [r, g, b] = FALLBACK_ACCENT_RGB[spaceIndex % FALLBACK_ACCENT_RGB.length] ?? [108, 140, 255];
  return deriveSpaceThemeFromRgb(r, g, b);
}

function extractSpaceIcon(customInfo: ArcCustomInfo | undefined): string | undefined {
  const iconType = customInfo?.iconType;
  if (!iconType) return undefined;

  for (const val of [iconType.icon, iconType.emoji_v2, iconType.emoji]) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function convertCoreDataTimestamp(seconds: number): number {
  return Math.round((seconds + COREDATA_EPOCH_OFFSET_SECONDS) * 1000);
}

function fallbackHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname || rawUrl;
  } catch {
    return rawUrl;
  }
}

function parseAlternatingEntries<T>(raw: unknown): Array<[string, T]> {
  if (!Array.isArray(raw)) return [];
  const entries: Array<[string, T]> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const key = raw[i];
    const value = raw[i + 1];
    if (typeof key === 'string' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      entries.push([key, value as T]);
    }
  }
  return entries;
}

function parseStringPairs(raw: unknown): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(raw)) return map;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const key = raw[i];
    const value = raw[i + 1];
    if (typeof key === 'string' && typeof value === 'string') {
      map.set(key, value);
    }
  }
  return map;
}

function extractTopAppsContainerIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const containerId = raw[i + 1];
    if (typeof containerId === 'string' && containerId.length > 0 && !seen.has(containerId)) {
      seen.add(containerId);
      ids.push(containerId);
    }
  }
  return ids;
}

function findPrimaryContainer(doc: ArcSidebarDocument): ArcContainer | null {
  const containers = doc.sidebar?.containers;
  if (!Array.isArray(containers)) return null;

  for (const entry of containers) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const container = entry as ArcContainer;
    const hasSpaces = Array.isArray(container.spaces) && container.spaces.length > 0;
    const hasItems = Array.isArray(container.items) && container.items.length > 0;
    if (hasSpaces || hasItems) {
      return container;
    }
  }

  return null;
}

export function getDefaultArcSidebarPath(): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'Arc', 'StorableSidebar.json');
}

export function getDefaultWorkspacePath(): string {
  const envDir = process.env.CURVE_DATA_DIR?.trim();
  if (envDir) {
    return path.join(envDir, 'workspace.json');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'curve', 'workspace.json');
  }
  if (process.platform === 'linux') {
    const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config');
    return path.join(xdgConfig, 'curve', 'workspace.json');
  }
  return path.join(os.homedir(), '.curve', 'workspace.json');
}

export function parseArcSidebar(
  raw: unknown,
  sourcePath = 'StorableSidebar.json'
): { state: WorkspaceState; summary: ArcMigrationSummary } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`Invalid Arc sidebar payload from ${sourcePath}: expected a JSON object.`);
  }

  const now = Date.now();
  const container = findPrimaryContainer(raw as ArcSidebarDocument);

  const rawSpaces = container ? parseAlternatingEntries<ArcRawSpace>(container.spaces) : [];
  const rawItemEntries = container ? parseAlternatingEntries<ArcRawItem>(container.items) : [];
  const rawItemsMap = new Map<string, ArcRawItem>();
  const childrenByParentId = new Map<string, string[]>();

  for (const [key, rawItem] of rawItemEntries) {
    const id = typeof rawItem.id === 'string' && rawItem.id.length > 0 ? rawItem.id : key;
    rawItemsMap.set(id, rawItem);

    if (typeof rawItem.parentID === 'string' && rawItem.parentID.length > 0) {
      let siblings = childrenByParentId.get(rawItem.parentID);
      if (!siblings) {
        siblings = [];
        childrenByParentId.set(rawItem.parentID, siblings);
      }
      siblings.push(id);
    }
  }

  const items: Record<string, SidebarItem> = {};
  const visited = new Set<string>();

  let favoritesImported = 0;
  let pinnedTabsImported = 0;
  let unpinnedTabsImported = 0;
  let foldersImported = 0;

  type SectionKind = 'favorites' | 'pinned' | 'unpinned';

  function getOrderedChildIds(containerOrItemId: string): string[] {
    const rawItem = rawItemsMap.get(containerOrItemId);
    if (rawItem && Array.isArray(rawItem.childrenIds)) {
      return rawItem.childrenIds.filter((id): id is string => typeof id === 'string');
    }
    return childrenByParentId.get(containerOrItemId) ?? [];
  }

  function buildTabItem(id: string, rawItem: ArcRawItem, tabData: ArcTabData): TabItem | null {
    const savedUrl = typeof tabData.savedURL === 'string' ? tabData.savedURL.trim() : '';
    if (!savedUrl) return null;

    const savedTitle = typeof tabData.savedTitle === 'string' ? tabData.savedTitle.trim() : '';
    const rawTitle = typeof rawItem.title === 'string' ? rawItem.title.trim() : '';

    const tab: TabItem = {
      id,
      type: 'tab',
      title: savedTitle || rawTitle || fallbackHost(savedUrl),
      url: savedUrl,
      createdAt:
        typeof rawItem.createdAt === 'number' && Number.isFinite(rawItem.createdAt)
          ? convertCoreDataTimestamp(rawItem.createdAt)
          : now,
    };

    if (rawTitle.length > 0 && rawTitle !== savedTitle) {
      tab.customTitle = rawTitle;
    }

    if (typeof tabData.timeLastActiveAt === 'number' && Number.isFinite(tabData.timeLastActiveAt)) {
      tab.lastActiveAt = convertCoreDataTimestamp(tabData.timeLastActiveAt);
    }

    return tab;
  }

  function walkChildren(parentId: string, section: SectionKind, allowFolders: boolean): string[] {
    const resultIds: string[] = [];
    const childIds = getOrderedChildIds(parentId);

    for (const childId of childIds) {
      if (visited.has(childId)) continue;
      visited.add(childId);

      const rawItem = rawItemsMap.get(childId);
      const data = rawItem?.data;
      if (!rawItem || typeof data !== 'object' || data === null) continue;

      if (typeof data.tab === 'object' && data.tab !== null) {
        const tab = buildTabItem(childId, rawItem, data.tab);
        if (tab) {
          items[tab.id] = tab;
          resultIds.push(tab.id);
          if (section === 'favorites') favoritesImported += 1;
          else if (section === 'pinned') pinnedTabsImported += 1;
          else unpinnedTabsImported += 1;
        }
        continue;
      }

      if (typeof data.list === 'object' && data.list !== null) {
        if (allowFolders) {
          const folderChildren = walkChildren(childId, section, true);
          const rawTitle = typeof rawItem.title === 'string' ? rawItem.title.trim() : '';
          const folder: FolderItem = {
            id: childId,
            type: 'folder',
            title: rawTitle || 'Folder',
            collapsed: true,
            childrenIds: folderChildren,
            createdAt:
              typeof rawItem.createdAt === 'number' && Number.isFinite(rawItem.createdAt)
                ? convertCoreDataTimestamp(rawItem.createdAt)
                : now,
          };
          items[folder.id] = folder;
          resultIds.push(folder.id);
          foldersImported += 1;
        } else {
          // Favorites and unpinned sections are flat tab lists: flatten any nested tabs
          resultIds.push(...walkChildren(childId, section, false));
        }
        continue;
      }

      if (
        (typeof data.itemContainer === 'object' && data.itemContainer !== null) ||
        (typeof data.splitView === 'object' && data.splitView !== null)
      ) {
        resultIds.push(...walkChildren(childId, section, allowFolders));
      }
    }

    return resultIds;
  }

  // 1. Global Favorites (Top Apps)
  const favoriteIds: string[] = [];
  const topAppsContainerIds = container
    ? extractTopAppsContainerIds(container.topAppsContainerIDs)
    : [];
  for (const topAppsId of topAppsContainerIds) {
    if (visited.has(topAppsId)) continue;
    visited.add(topAppsId);
    favoriteIds.push(...walkChildren(topAppsId, 'favorites', false));
  }

  // 2. Spaces
  const spaces: Space[] = [];
  for (let index = 0; index < rawSpaces.length; index++) {
    const entry = rawSpaces[index];
    if (!entry) continue;
    const [pairKey, rawSpace] = entry;
    const spaceId =
      typeof rawSpace.id === 'string' && rawSpace.id.length > 0 ? rawSpace.id : pairKey;
    const rawTitle = typeof rawSpace.title === 'string' ? rawSpace.title.trim() : '';
    const title = rawTitle || `Space ${index + 1}`;
    const icon = extractSpaceIcon(rawSpace.customInfo);
    const theme = extractSpaceTheme(rawSpace.customInfo, index);

    const containerIds = parseStringPairs(rawSpace.containerIDs);
    const pinnedContainerId = containerIds.get('pinned');
    const unpinnedContainerId = containerIds.get('unpinned');

    let pinnedIds: string[] = [];
    if (pinnedContainerId && !visited.has(pinnedContainerId)) {
      visited.add(pinnedContainerId);
      pinnedIds = walkChildren(pinnedContainerId, 'pinned', true);
    }

    let unpinnedIds: string[] = [];
    if (unpinnedContainerId && !visited.has(unpinnedContainerId)) {
      visited.add(unpinnedContainerId);
      unpinnedIds = walkChildren(unpinnedContainerId, 'unpinned', false);
    }

    const space: Space = {
      id: spaceId,
      title,
      theme,
      pinnedIds,
      unpinnedIds,
    };
    if (icon) {
      space.icon = icon;
    }

    spaces.push(space);
  }

  const spacesImported = spaces.length;

  // Ensure at least one Space exists even if input has 0 spaces
  if (spaces.length === 0) {
    const [r, g, b] = FALLBACK_ACCENT_RGB[0]!;
    spaces.push({
      id: 'space-default',
      title: 'Personal',
      theme: deriveSpaceThemeFromRgb(r, g, b),
      pinnedIds: [],
      unpinnedIds: [],
    });
  }

  const activeSpaceId = spaces[0]!.id;

  const state: WorkspaceState = {
    version: 1,
    favoriteIds,
    spaces,
    items,
    activeSpaceId,
    activeTabId: null,
    sidebar: {
      width: DEFAULT_SIDEBAR_WIDTH,
      collapsed: false,
    },
    searchEngineUrl: DEFAULT_SEARCH_ENGINE_URL,
    arcMigratedAt: now,
  };

  const summary: ArcMigrationSummary = {
    sourcePath,
    spacesImported,
    favoritesImported,
    pinnedTabsImported,
    unpinnedTabsImported,
    foldersImported,
    totalTabsImported: favoritesImported + pinnedTabsImported + unpinnedTabsImported,
  };

  return { state, summary };
}

export function importArcFromFile(
  filePath: string = getDefaultArcSidebarPath()
): { state: WorkspaceState; summary: ArcMigrationSummary } {
  const content = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(content);
  return parseArcSidebar(parsed, filePath);
}

export function writeWorkspaceAtomic(destPath: string, state: WorkspaceState): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Ignore chmod failures on filesystems that don't support POSIX modes
    }
  }
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${destPath}.${process.pid}.${suffix}.tmp`;
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  fs.renameSync(tmpPath, destPath);
}

export async function writeWorkspaceAtomicAsync(destPath: string, state: WorkspaceState): Promise<void> {
  const dir = path.dirname(destPath);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      await fs.promises.chmod(dir, 0o700);
    } catch {
      // Ignore chmod failures on filesystems that don't support POSIX modes
    }
  }
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${destPath}.${process.pid}.${suffix}.tmp`;
  const payload = `${JSON.stringify(state, null, 2)}\n`;
  await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  await fs.promises.rename(tmpPath, destPath);
}
