import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const NATIVE_SELECT_RE = /<(?:select|NativeSelect)(?=[\s/>])/gu;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const NATIVE_SELECT_DEF_RE = /(?:^|\/)native-select\.[cm]?[jt]sx?$/u;
const UPSTREAM_CALENDAR_RE = /(?:^|\/)registry\/(?:bases\/[^/]+\/)?ui\/calendar\.[cm]?[jt]sx?$/u;

const readJsonSafe = (file) => {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
};

function walkSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.isFile() && /\.[jt]sx?$/u.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

export function collectFlagshipAppSignals(targetRoot) {
  const privateAppsDir = path.join(targetRoot, 'private-apps');
  if (!existsSync(privateAppsDir)) {
    return {
      apps: [],
      missingParityLedgers: [],
      missingUiSync: [],
      nativeSelectHits: [],
    };
  }
  const appDirs = readdirSync(privateAppsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  const apps = [];
  const missingParityLedgers = [];
  const missingUiSync = [];
  const nativeSelectHits = [];

  for (const app of appDirs) {
    const appRoot = path.join(privateAppsDir, app);
    const parityPath = path.join(targetRoot, 'docs/plans/topics', `${app}-parity.md`);
    const hasParityLedger = existsSync(parityPath);
    let parityStatus = null;
    if (hasParityLedger) {
      const head = readFileSync(parityPath, 'utf-8').slice(0, 2000);
      parityStatus = head.match(/\*\*Status:\*\*\s*`([^`]+)`/u)?.[1] ?? null;
    } else {
      missingParityLedgers.push(app);
    }

    const hasUiSync = existsSync(path.join(appRoot, '.plate-ui-sync/last-sync.json'));
    if (!hasUiSync) missingUiSync.push(app);

    let appSelectCount = 0;
    for (const file of walkSourceFiles(path.join(appRoot, 'src'))) {
      if (TEST_FILE_RE.test(file) || NATIVE_SELECT_DEF_RE.test(file)) continue;
      const text = readFileSync(file, 'utf-8');
      if (UPSTREAM_CALENDAR_RE.test(file) && text.includes('@ui-sdk/react/calendar')) {
        continue;
      }
      const matches = text.match(NATIVE_SELECT_RE);
      if (matches && matches.length > 0) {
        appSelectCount += matches.length;
        nativeSelectHits.push({
          app,
          count: matches.length,
          file: path.relative(targetRoot, file),
        });
      }
    }

    apps.push({
      app,
      hasParityLedger,
      hasUiSync,
      nativeSelectCount: appSelectCount,
      parityStatus,
    });
  }

  return {
    apps,
    missingParityLedgers,
    missingUiSync,
    nativeSelectHits,
  };
}

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export function collectReadmeExportSignals(targetRoot) {
  const packagesDir = path.join(targetRoot, 'packages');
  if (!existsSync(packagesDir)) return { packages: [], packagesWithDrift: [] };

  const dirs = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  const packages = [];
  const packagesWithDrift = [];

  for (const dir of dirs) {
    const pkgDir = path.join(packagesDir, dir);
    const pkg = readJsonSafe(path.join(pkgDir, 'package.json'));
    if (!pkg || pkg.private === true || typeof pkg.name !== 'string') continue;
    const readmePath = path.join(pkgDir, 'README.md');
    if (!existsSync(readmePath)) continue;

    const exportsObj =
      pkg.exports && typeof pkg.exports === 'object' ? pkg.exports : {};
    const exportKeys = new Set(Object.keys(exportsObj));
    const readme = readFileSync(readmePath, 'utf-8');

    const subpathRe = new RegExp(
      `(?:['"\`])${escapeRegex(pkg.name)}\\/([a-z0-9][a-z0-9._/-]*)(?:['"\`])`,
      'gu'
    );
    const missingSubpaths = new Set();
    for (const [, sub] of readme.matchAll(subpathRe)) {
      if (sub.includes('*')) continue;
      if (!exportKeys.has(`./${sub}`)) {
        missingSubpaths.add(`${pkg.name}/${sub}`);
      }
    }

    const missingNamedImports = new Set();
    const dtsPath = path.join(pkgDir, 'dist/index.d.ts');
    if (existsSync(dtsPath)) {
      const dts = readFileSync(dtsPath, 'utf-8');
      const importRe = new RegExp(
        `import\\s+(?:type\\s+)?\\{([^}]+)\\}\\s+from\\s+['"]${escapeRegex(pkg.name)}['"]`,
        'gu'
      );
      for (const [, clause] of readme.matchAll(importRe)) {
        for (const rawSpec of clause.split(',')) {
          const cleaned = rawSpec
            .replace(/\btype\s+/u, '')
            .trim()
            .split(/\s+as\s+/u)[0]
            ?.trim();
          if (!cleaned || !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(cleaned)) continue;
          const symbolRe = new RegExp(`\\b${escapeRegex(cleaned)}\\b`, 'u');
          if (!symbolRe.test(dts)) missingNamedImports.add(cleaned);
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
    if (
      summary.missingSubpaths.length > 0 ||
      summary.missingNamedImports.length > 0
    ) {
      packagesWithDrift.push(summary);
    }
  }

  return { packages, packagesWithDrift };
}

export function collectBrowserProjectSignals(targetRoot) {
  const appsDir = path.join(targetRoot, 'apps');
  if (!existsSync(appsDir)) return { configs: [], missingMobileConfigs: [] };

  const configs = [];
  const missingMobileConfigs = [];
  const appDirs = readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  for (const app of appDirs) {
    for (const ext of ['ts', 'mts', 'js', 'mjs']) {
      const configPath = path.join(appsDir, app, `playwright.config.${ext}`);
      if (!existsSync(configPath)) continue;
      const text = readFileSync(configPath, 'utf-8');
      const projects = [
        ...new Set(
          [...text.matchAll(/\bname\s*:\s*['"]([^'"]+)['"]/gu)].map((m) => m[1])
        ),
      ];
      const hasMobile = projects.some((name) =>
        /(?:mobile|iphone|pixel|android|ios)/iu.test(name)
      );
      const entry = {
        app,
        file: path.relative(targetRoot, configPath),
        hasMobile,
        projects,
      };
      configs.push(entry);
      if (!hasMobile) missingMobileConfigs.push(entry.file);
      break;
    }
  }

  return { configs, missingMobileConfigs };
}

export function collectProductSignals(targetRoot) {
  return {
    browserProjects: collectBrowserProjectSignals(targetRoot),
    flagshipApps: collectFlagshipAppSignals(targetRoot),
    readmeExports: collectReadmeExportSignals(targetRoot),
  };
}
