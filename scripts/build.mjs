import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const buildTests = process.argv.includes('--tests');

function copyStatic(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyStatic(src, dest);
    } else if (entry.name.endsWith('.html') || entry.name.endsWith('.css')) {
      fs.copyFileSync(src, dest);
    }
  }
}

async function buildApp() {
  fs.mkdirSync('dist', { recursive: true });

  const jobs = [];

  if (fs.existsSync('src/main/index.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/main/index.ts'],
        outfile: 'dist/main/index.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron', 'node:sqlite'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/sidebar-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/sidebar-preload.ts'],
        outfile: 'dist/preload/sidebar-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/commandbar-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/commandbar-preload.ts'],
        outfile: 'dist/preload/commandbar-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/findbar-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/findbar-preload.ts'],
        outfile: 'dist/preload/findbar-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/modal-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/modal-preload.ts'],
        outfile: 'dist/preload/modal-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/link-preview-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/link-preview-preload.ts'],
        outfile: 'dist/preload/link-preview-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/downloads-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/downloads-preload.ts'],
        outfile: 'dist/preload/downloads-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/history-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/history-preload.ts'],
        outfile: 'dist/preload/history-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/preload/tab-preload.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/preload/tab-preload.ts'],
        outfile: 'dist/preload/tab-preload.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['electron'],
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/sidebar/sidebar.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/sidebar/sidebar.ts'],
        outfile: 'dist/renderer/sidebar/sidebar.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/commandbar/commandbar.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/commandbar/commandbar.ts'],
        outfile: 'dist/renderer/commandbar/commandbar.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/findbar/findbar.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/findbar/findbar.ts'],
        outfile: 'dist/renderer/findbar/findbar.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/modal/modal.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/modal/modal.ts'],
        outfile: 'dist/renderer/modal/modal.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/downloads/downloads.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/downloads/downloads.ts'],
        outfile: 'dist/renderer/downloads/downloads.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('src/renderer/history/history.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['src/renderer/history/history.ts'],
        outfile: 'dist/renderer/history/history.js',
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome134',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('scripts/migrate-arc.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['scripts/migrate-arc.ts'],
        outfile: 'dist/scripts/migrate-arc.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        sourcemap: true,
      })
    );
  }

  if (fs.existsSync('scripts/migrate-arc-session.ts')) {
    jobs.push(
      esbuild.build({
        entryPoints: ['scripts/migrate-arc-session.ts'],
        outfile: 'dist/scripts/migrate-arc-session.js',
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
        external: ['node:sqlite'],
        sourcemap: true,
      })
    );
  }

  await Promise.all(jobs);

  if (fs.existsSync('src/renderer')) {
    copyStatic('src/renderer', 'dist/renderer');
  }

  if (fs.existsSync('assets')) {
    fs.mkdirSync('dist/assets', { recursive: true });
    for (const file of ['icon-512.png', 'logo-mark.svg']) {
      const src = path.join('assets', file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join('dist/assets', file));
      }
    }
  }
}

async function buildTestFiles() {
  if (!fs.existsSync('tests')) return;
  const testFiles = fs
    .readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => path.join('tests', f));
  if (testFiles.length === 0) return;

  fs.mkdirSync('dist-tests/tests', { recursive: true });
  await esbuild.build({
    entryPoints: testFiles,
    outdir: 'dist-tests/tests',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron', 'node:sqlite'],
    sourcemap: true,
  });
}

try {
  if (buildTests) {
    await buildTestFiles();
  } else {
    await buildApp();
  }
} catch (err) {
  console.error(err);
  process.exit(1);
}
