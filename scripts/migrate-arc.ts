import {
  getDefaultArcSidebarPath,
  getDefaultWorkspacePath,
  importArcFromFile,
  writeWorkspaceAtomic,
} from '../src/shared/arc-importer';
import type { SidebarItem, Space } from '../src/shared/types';

interface CliOptions {
  source: string;
  dest: string;
  dryRun: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let source = getDefaultArcSidebarPath();
  let dest = getDefaultWorkspacePath();
  let dryRun = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }

    if (arg === '--source') {
      const value = argv[++i];
      if (!value) {
        throw new Error('Missing value for --source');
      }
      source = value;
      continue;
    }

    if (arg.startsWith('--source=')) {
      const value = arg.slice('--source='.length);
      if (!value) {
        throw new Error('Missing value for --source');
      }
      source = value;
      continue;
    }

    if (arg === '--dest') {
      const value = argv[++i];
      if (!value) {
        throw new Error('Missing value for --dest');
      }
      dest = value;
      continue;
    }

    if (arg.startsWith('--dest=')) {
      const value = arg.slice('--dest='.length);
      if (!value) {
        throw new Error('Missing value for --dest');
      }
      dest = value;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return { source, dest, dryRun, help };
}

function countSpaceItems(
  space: Space,
  items: Record<string, SidebarItem>
): { pinnedTabs: number; unpinnedTabs: number; folders: number } {
  let pinnedTabs = 0;
  let folders = 0;
  const seen = new Set<string>();

  const visitPinned = (ids: string[]): void => {
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = items[id];
      if (!item) continue;
      if (item.type === 'tab') {
        pinnedTabs += 1;
      } else {
        folders += 1;
        visitPinned(item.childrenIds);
      }
    }
  };

  visitPinned(space.pinnedIds);

  let unpinnedTabs = 0;
  for (const id of space.unpinnedIds) {
    const item = items[id];
    if (item?.type === 'tab') {
      unpinnedTabs += 1;
    }
  }

  return { pinnedTabs, unpinnedTabs, folders };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.log(
      [
        'Usage: migrate-arc [--source <path>] [--dest <path>] [--dry-run]',
        '',
        'Options:',
        `  --source <path>  Arc StorableSidebar.json path (default: ${getDefaultArcSidebarPath()})`,
        `  --dest <path>    Destination workspace.json path (default: ${getDefaultWorkspacePath()})`,
        '  --dry-run        Parse and display summary without writing destination file',
      ].join('\n')
    );
    return;
  }

  const { state, summary } = importArcFromFile(options.source);

  if (!options.dryRun) {
    writeWorkspaceAtomic(options.dest, state);
  }

  console.log(`Arc migration ${options.dryRun ? '(dry-run) ' : ''}complete`);
  console.log(`  Source:      ${summary.sourcePath}`);
  console.log(
    `  Destination: ${options.dest}${options.dryRun ? ' (not written)' : ''}`
  );
  console.log(`  Favorites:   ${summary.favoritesImported}`);
  console.log(
    `  Total tabs:  ${summary.totalTabsImported} (${summary.favoritesImported} favorites, ${summary.pinnedTabsImported} pinned, ${summary.unpinnedTabsImported} unpinned)`
  );
  console.log(`  Folders:     ${summary.foldersImported}`);
  console.log(`  Spaces (${summary.spacesImported} imported):`);

  for (const space of state.spaces) {
    const counts = countSpaceItems(space, state.items);
    const label = space.icon ? `${space.icon} ${space.title}` : space.title;
    console.log(
      `    - ${label} [${space.theme.accent}]: ${counts.pinnedTabs} pinned, ${counts.unpinnedTabs} unpinned, ${counts.folders} folders`
    );
  }
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Arc migration failed: ${message}`);
  process.exitCode = 1;
}
