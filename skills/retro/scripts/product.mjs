import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { escapeRegex, listSubdirs, readJsonSafe } from './collect-shared.mjs';

const NATIVE_SELECT_RE = /<(?:select|NativeSelect)(?=[\s/>])/gu;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const NATIVE_SELECT_DEF_RE = /(?:^|\/)native-select\.[cm]?[jt]sx?$/u;
const UPSTREAM_CALENDAR_RE = /(?:^|\/)registry\/(?:bases\/[^/]+\/)?ui\/calendar\.[cm]?[jt]sx?$/u;

function walkSourceFiles(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkSourceFiles(full, out);
    else if (e.isFile() && /\.[jt]sx?$/u.test(e.name)) out.push(full);
  }
  return out;
}

export function collectFlagshipAppSignals(targetRoot) {
  const privateAppsDir = path.join(targetRoot, 'private-apps');
  const apps = [];
  const missingParityLedgers = [];
  const missingUiSync = [];
  const nativeSelectHits = [];
  for (const app of listSubdirs(privateAppsDir)) {
    const appRoot = path.join(privateAppsDir, app);
    const parityPath = path.join(targetRoot, 'docs/plans/topics', `${app}-parity.md`);
    const hasParityLedger = existsSync(parityPath);
    const parityStatus = hasParityLedger ? (readFileSync(parityPath, 'utf-8').slice(0, 2000).match(/\*\*Status:\*\*\s*`([^`]+)`/u)?.[1] ?? null) : null;
    if (!hasParityLedger) missingParityLedgers.push(app);
    const hasUiSync = existsSync(path.join(appRoot, '.plate-ui-sync/last-sync.json'));
    if (!hasUiSync) missingUiSync.push(app);
    let nativeSelectCount = 0;
    for (const file of walkSourceFiles(path.join(appRoot, 'src'))) {
      if (TEST_FILE_RE.test(file) || NATIVE_SELECT_DEF_RE.test(file)) continue;
      const text = readFileSync(file, 'utf-8');
      if (UPSTREAM_CALENDAR_RE.test(file) && text.includes('@ui-sdk/react/calendar')) continue;
      const matches = text.match(NATIVE_SELECT_RE);
      if (matches?.length) {
        nativeSelectCount += matches.length;
        nativeSelectHits.push({ app, count: matches.length, file: path.relative(targetRoot, file) });
      }
    }
    apps.push({ app, hasParityLedger, hasUiSync, nativeSelectCount, parityStatus });
  }
  return { apps, missingParityLedgers, missingUiSync, nativeSelectHits };
}

export function collectReadmeExportSignals(targetRoot) {
  const packagesDir = path.join(targetRoot, 'packages');
  const packages = [];
  const packagesWithDrift = [];
  for (const dir of listSubdirs(packagesDir)) {
    const pkgDir = path.join(packagesDir, dir);
    const pkg = readJsonSafe(path.join(pkgDir, 'package.json'));
    const readmePath = path.join(pkgDir, 'README.md');
    if (!pkg || pkg.private === true || typeof pkg.name !== 'string' || !existsSync(readmePath)) continue;
    const exportKeys = new Set(Object.keys(pkg.exports && typeof pkg.exports === 'object' ? pkg.exports : {}));
    const readme = readFileSync(readmePath, 'utf-8');
    const escName = escapeRegex(pkg.name);
    const missingSubpaths = new Set();
    for (const [, sub] of readme.matchAll(new RegExp(`(?:['"\`])${escName}\\/([a-z0-9][a-z0-9._/-]*)(?:['"\`])`, 'gu'))) {
      if (!sub.includes('*') && !exportKeys.has(`./${sub}`)) missingSubpaths.add(`${pkg.name}/${sub}`);
    }
    const missingNamedImports = new Set();
    const dtsPath = path.join(pkgDir, 'dist/index.d.ts');
    if (existsSync(dtsPath)) {
      const dts = readFileSync(dtsPath, 'utf-8');
      for (const [, clause] of readme.matchAll(new RegExp(`import\\s+(?:type\\s+)?\\{([^}]+)\\}\\s+from\\s+['"]${escName}['"]`, 'gu'))) {
        for (const rawSpec of clause.split(',')) {
          const cleaned = rawSpec.replace(/\btype\s+/u, '').trim().split(/\s+as\s+/u)[0]?.trim();
          if (cleaned && /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(cleaned) && !new RegExp(`\\b${escapeRegex(cleaned)}\\b`, 'u').test(dts)) {
            missingNamedImports.add(cleaned);
          }
        }
      }
    }
    const summary = {
      exportCount: exportKeys.size,
      missingNamedImports: [...missingNamedImports].sort(),
      missingSubpaths: [...missingSubpaths].sort(),
      name: pkg.name,
      version: pkg.version ?? null,
    };
    packages.push(summary);
    if (summary.missingSubpaths.length > 0 || summary.missingNamedImports.length > 0) packagesWithDrift.push(summary);
  }
  return { packages, packagesWithDrift };
}

export function collectBrowserProjectSignals(targetRoot) {
  const appsDir = path.join(targetRoot, 'apps');
  const configs = [];
  const missingMobileConfigs = [];
  for (const app of listSubdirs(appsDir)) {
    const configPath = ['ts', 'mts', 'js', 'mjs'].map((ext) => path.join(appsDir, app, `playwright.config.${ext}`)).find(existsSync);
    if (!configPath) continue;
    const projects = [...new Set([...readFileSync(configPath, 'utf-8').matchAll(/\bname\s*:\s*['"]([^'"]+)['"]/gu)].map((m) => m[1]))];
    const hasMobile = projects.some((name) => /(?:mobile|iphone|pixel|android|ios)/iu.test(name));
    const entry = { app, file: path.relative(targetRoot, configPath), hasMobile, projects };
    configs.push(entry);
    if (!hasMobile) missingMobileConfigs.push(entry.file);
  }
  return { configs, missingMobileConfigs };
}

export const collectProductSignals = (targetRoot) => ({
  browserProjects: collectBrowserProjectSignals(targetRoot),
  flagshipApps: collectFlagshipAppSignals(targetRoot),
  readmeExports: collectReadmeExportSignals(targetRoot),
});
