#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AGY_RULE_SAFE_BYTES = 22_500;
export const AGY_SKILL_DESC_BUDGET = 16_000;

const AGY_FILE_TOKEN_ENV = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE';
const WRONG_AGY_FILE_TOKEN_ENV = 'AGY_ACP_FORCE_FILE_STORAGE';
const T3_MCP_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/u;
const T3_MCP_NAME_MAX_CHARS = 48;
const RESERVED_T3_MCP_NAMES = new Set(['t3-code', 't3-code-direct']);

const T3_DEFAULTS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../assets/t3-defaults.json'), 'utf8')
);

export const DEFAULT_PSTACK_MODELS = `# pstack model configuration (Antigravity)

Antigravity (\`gemini-4-neon @high\`) is the default lead across all projects. Native Antigravity subagents (\`invoke_subagent\`) always use \`inherit\`, never \`pro\`, \`flash\`, or \`flash_lite\`. Neon \`@high\` leads and judges UI/visual work while delegating UI builds to Claude Opus (\`opus @high\`), and simpler or mechanical lanes run on \`gemini-4-hydrogen\` (\`@low\` / \`@medium\`).

Model and effort tiers: \`gemini-4-hydrogen @low\` for simple doc/changelog/registry/sync updates and small read-only lookups; \`gemini-4-hydrogen @medium\` for larger read-only evidence/research delegates, \`no-comments reviewer\`, \`clip\`, and pure mechanical triage classify/link (\`operator\` runs on Hydrogen or Neon \`@medium\`/\`@low\`, manual rotation; \`video transcripts\` uses \`opus @medium\`); \`gemini-4-neon @high\` for core coding (\`feature\`, \`refactoring\`, \`bug-fix\`, \`perf-issue\`, \`hillclimb\`), all Local CI fixers (never Hydrogen), plans, verdicts, \`triage\` coding/understanding/fix, \`arena cross-judge pool\`, and Opus/Neon \`arena runners\` & \`interrogate reviewers\` (\`opus @high\` for UI/visual); \`codex:gpt-6.3-astra @high\` by default (\`@xhigh\` when paired with a \`gemini-4-neon @xhigh\` lead, e.g. Pandora or \`/retro\`, with no \`or opus\` fallback) and \`xhigh\` for \`strongest judgment\` only (never Neon \`@xhigh\` elsewhere).

Panel and arena seats keep multi-family diversity through \`node .agents/pstack/cross.mjs\` when the project has \`sync-pstack\` helpers; otherwise panels run on \`inherit\`. When Codex is unavailable, out of quota, or refuses, skip the Astra seat and continue with the answering seats. Never dispatch \`fable\`, \`pro\`, \`flash\`, \`flash_lite\`, \`sonnet\`, or \`haiku\`.

feature, refactoring: inherit
bug-fix: inherit
perf-issue: inherit
hillclimb: inherit
triage coding, triage fix: inherit @high
judgment and prose: inherit
strongest judgment: agy:gemini-4-neon @xhigh
ui, visual: opus @high
arena runners: opus @high, codex:gpt-6.3-astra @high, agy:gemini-4-neon @high
arena cross-judge pool: opus @high, agy:gemini-4-neon @high
swarm workers: inherit @high
interrogate reviewers: opus @high, codex:gpt-6.3-astra @high, agy:gemini-4-neon @high
no-comments reviewer: agy:gemini-4-hydrogen @medium
operator: agy:gemini-4-hydrogen @medium
local ci fixers: agy:gemini-4-neon @high
docs, registry, sync: agy:gemini-4-hydrogen @low
small lookup: agy:gemini-4-hydrogen @low
evidence, research: agy:gemini-4-hydrogen @medium
triage classify: agy:gemini-4-hydrogen @medium
video transcripts: opus @medium
clip: agy:gemini-4-hydrogen @medium
default effort: high
session hook: on
`;

function readJson(path) {
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, 'utf8').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function fileNonEmpty(path) {
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

function dirHasEntries(path) {
  try {
    return readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

function isSymlinkTo(linkPath, targetPath) {
  try {
    const stat = lstatSync(linkPath);
    if (!stat.isSymbolicLink()) return false;
    return resolve(dirname(linkPath), readlinkSync(linkPath)) === resolve(targetPath);
  } catch {
    return false;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeFavorites(current, desired) {
  const base = Array.isArray(current) ? current.map((entry) => (isPlainObject(entry) ? { ...entry } : entry)) : [];
  let changed = !Array.isArray(current);
  for (const item of desired) {
    const exists = base.some(
      (entry) => isPlainObject(entry) && entry.provider === item.provider && entry.model === item.model
    );
    if (!exists) {
      base.push({ ...item });
      changed = true;
    }
  }
  return { changed, value: base };
}

function mergeModelPreferences(current, desired) {
  const base = isPlainObject(current) ? { ...current } : {};
  let changed = !isPlainObject(current);
  for (const [provider, preset] of Object.entries(desired)) {
    const existing = isPlainObject(base[provider]) ? { ...base[provider] } : null;
    if (!existing) {
      base[provider] = { ...preset };
      changed = true;
      continue;
    }
    const existingHidden = Array.isArray(existing.hiddenModels) ? [...existing.hiddenModels] : [];
    let providerChanged = !Array.isArray(existing.hiddenModels);
    for (const model of preset.hiddenModels ?? []) {
      if (!existingHidden.includes(model)) {
        existingHidden.push(model);
        providerChanged = true;
      }
    }
    if (providerChanged) existing.hiddenModels = existingHidden;
    if (!Array.isArray(existing.modelOrder) && Array.isArray(preset.modelOrder)) {
      existing.modelOrder = [...preset.modelOrder];
      providerChanged = true;
    }
    if (providerChanged) {
      base[provider] = existing;
      changed = true;
    }
  }
  return { changed, value: base };
}

function mergePreset(current, preset, nestedKeys = new Set()) {
  const next = isPlainObject(current) ? { ...current } : {};
  const updatedKeys = [];
  for (const [key, desired] of Object.entries(preset)) {
    if (key === 'favorites' && Array.isArray(desired)) {
      const merged = mergeFavorites(next[key], desired);
      if (merged.changed) {
        next[key] = merged.value;
        updatedKeys.push(key);
      }
    } else if (key === 'providerModelPreferences' && isPlainObject(desired)) {
      const merged = mergeModelPreferences(next[key], desired);
      if (merged.changed) {
        next[key] = merged.value;
        updatedKeys.push(key);
      }
    } else if (nestedKeys.has(key) && isPlainObject(desired)) {
      const mergedNested = isPlainObject(next[key]) ? { ...next[key] } : {};
      let nestedChanged = false;
      for (const [subKey, subVal] of Object.entries(desired)) {
        if (!deepEqual(mergedNested[subKey], subVal)) {
          mergedNested[subKey] = subVal;
          nestedChanged = true;
        }
      }
      if (nestedChanged || !isPlainObject(next[key])) {
        next[key] = mergedNested;
        updatedKeys.push(key);
      }
    } else if (!deepEqual(next[key], desired)) {
      next[key] = desired;
      updatedKeys.push(key);
    }
  }
  return { next, updatedKeys };
}

export function normalizeT3McpName(name) {
  if (typeof name !== 'string') return null;
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[^a-z]+/u, '')
    .slice(0, T3_MCP_NAME_MAX_CHARS);
  if (!cleaned || !T3_MCP_NAME_PATTERN.test(cleaned) || RESERVED_T3_MCP_NAMES.has(cleaned)) {
    return null;
  }
  return cleaned;
}

export function convertT3McpServer(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.command === 'string' && entry.command.trim().length > 0) {
    const converted = { command: entry.command };
    if (Array.isArray(entry.args) && entry.args.length > 0) converted.args = entry.args;
    if (entry.env && typeof entry.env === 'object' && Object.keys(entry.env).length > 0) {
      converted.env = entry.env;
    }
    return converted;
  }
  const url = typeof entry.url === 'string' ? entry.url : typeof entry.serverUrl === 'string' ? entry.serverUrl : null;
  if (url && url.trim().length > 0) {
    const converted = { url };
    if (entry.headers && typeof entry.headers === 'object' && Object.keys(entry.headers).length > 0) {
      converted.headers = entry.headers;
    }
    if (isPlainObject(entry.oauth) && typeof entry.oauth.clientId === 'string' && entry.oauth.clientId.trim().length > 0) {
      converted.oauth = {
        clientId: entry.oauth.clientId,
        ...(typeof entry.oauth.clientSecret === 'string' && entry.oauth.clientSecret.length > 0
          ? { clientSecret: entry.oauth.clientSecret }
          : {}),
      };
    }
    return converted;
  }
  return null;
}

export function isValidT3SettingsMcpEntry(entry) {
  if (!isPlainObject(entry) || !isPlainObject(entry.transport)) return false;
  const { transport } = entry;
  if (transport.type === 'stdio') {
    return typeof transport.command === 'string' && transport.command.trim().length > 0;
  }
  if (transport.type === 'http') {
    return typeof transport.url === 'string' && transport.url.trim().length > 0;
  }
  return false;
}

function summarizeT3McpTarget(name, converted, scope, source) {
  if (converted.command) {
    return {
      args: Array.isArray(converted.args) ? [...converted.args] : [],
      command: converted.command,
      envKeys: isPlainObject(converted.env) ? Object.keys(converted.env).sort() : [],
      name,
      scope,
      source,
      transport: 'stdio',
    };
  }
  return {
    hasOauth: Boolean(converted.oauth),
    headerKeys: isPlainObject(converted.headers) ? Object.keys(converted.headers).sort() : [],
    name,
    scope,
    source,
    transport: 'http',
    url: converted.url,
  };
}

export function convertClaudeMcpServer(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.serverUrl === 'string' || typeof entry.url === 'string') {
    const converted = { serverUrl: entry.serverUrl ?? entry.url };
    if (entry.headers && typeof entry.headers === 'object' && Object.keys(entry.headers).length > 0) {
      converted.headers = entry.headers;
    }
    return converted;
  }
  if (typeof entry.command === 'string') {
    const converted = { command: entry.command };
    if (Array.isArray(entry.args) && entry.args.length > 0) converted.args = entry.args;
    if (entry.env && typeof entry.env === 'object' && Object.keys(entry.env).length > 0) converted.env = entry.env;
    if (typeof entry.cwd === 'string' && entry.cwd.length > 0) converted.cwd = entry.cwd;
    return converted;
  }
  return null;
}

function isPlaywrightMcp(name, entry) {
  if (name.toLowerCase() === 'playwright') return true;
  const args = Array.isArray(entry?.args) ? entry.args : [];
  if (args.some((arg) => typeof arg === 'string' && arg.includes('@playwright/mcp'))) return true;
  if (typeof entry?.command === 'string' && entry.command.includes('@playwright/mcp')) return true;
  return false;
}

function collectClaudeMcpServers(home, platform) {
  const sources = [];
  const desktopConfig =
    platform === 'darwin'
      ? join(home, 'Library/Application Support/Claude/claude_desktop_config.json')
      : join(home, '.config/Claude/claude_desktop_config.json');
  const desktop = readJson(desktopConfig);
  if (desktop?.mcpServers && typeof desktop.mcpServers === 'object') {
    sources.push({ label: 'claude_desktop_config.json', servers: desktop.mcpServers });
  }
  const claudeJson = readJson(join(home, '.claude.json'));
  if (claudeJson?.mcpServers && typeof claudeJson.mcpServers === 'object') {
    sources.push({ label: '~/.claude.json', servers: claudeJson.mcpServers });
  }
  const merged = {};
  for (const { label, servers } of sources) {
    for (const [name, entry] of Object.entries(servers)) {
      if (name in merged || isPlaywrightMcp(name, entry)) continue;
      const converted = convertClaudeMcpServer(entry);
      if (converted) merged[name] = { entry: converted, source: label };
    }
  }
  return merged;
}

function planGlobalMcpServers(claudeServers, existingGeminiServers, effectiveT3Settings) {
  const existingT3Mcp = isPlainObject(effectiveT3Settings?.mcpServers) ? effectiveT3Settings.mcpServers : {};
  const validT3Names = new Set(
    Object.entries(existingT3Mcp)
      .filter(([, entry]) => isValidT3SettingsMcpEntry(entry))
      .map(([name]) => name)
  );
  const plan = [];
  const seen = new Set();
  const duplicateGeminiNames = [];

  for (const [name, { entry, source }] of Object.entries(claudeServers)) {
    const t3Entry = convertT3McpServer(entry);
    const t3Name = normalizeT3McpName(name);
    if (!t3Entry || !t3Name || seen.has(t3Name)) continue;
    seen.add(t3Name);
    if (!validT3Names.has(t3Name)) {
      plan.push(summarizeT3McpTarget(t3Name, t3Entry, 'global', source));
    }
  }

  for (const [name, entry] of Object.entries(existingGeminiServers)) {
    if (isPlaywrightMcp(name, entry)) continue;
    const t3Entry = convertT3McpServer(entry);
    const t3Name = normalizeT3McpName(name);
    if (!t3Entry || !t3Name) continue;
    if (validT3Names.has(t3Name)) {
      duplicateGeminiNames.push(name);
    } else if (!seen.has(t3Name)) {
      seen.add(t3Name);
      plan.push(summarizeT3McpTarget(t3Name, t3Entry, 'global', '~/.gemini/config/mcp_config.json'));
    }
  }

  return { duplicateGeminiNames, plan };
}

function pinnedPstack(cwd) {
  const settings = readJson(join(cwd, '.claude/settings.json'));
  for (const [plugin, enabled] of Object.entries(settings?.enabledPlugins ?? {})) {
    if (!enabled) continue;
    const [name, marketplace] = plugin.split('@');
    if (name !== 'pstack') continue;
    const source = settings.extraKnownMarketplaces?.[marketplace]?.source;
    if (source?.ref) {
      return {
        ref: source.ref,
        repo: source.repo ?? 'michael-denyer/pstack-claude',
        version: source.ref.replace(/^v/u, ''),
      };
    }
  }
  const pstackJson = readJson(join(cwd, '.agents/pstack.json'));
  if (typeof pstackJson?.tag === 'string') {
    return {
      ref: pstackJson.tag,
      repo: 'michael-denyer/pstack-claude',
      version: pstackJson.tag.replace(/^v/u, ''),
    };
  }
  return null;
}

function linkIntoProfile({ apply, dst, label, src, isDir = false }) {
  if (!existsSync(src)) return null;
  if (!isDir && !fileNonEmpty(src)) return null;
  if (isSymlinkTo(dst, src)) return { status: 'ok', message: `${label} linked` };

  let existingStat = null;
  try {
    existingStat = lstatSync(dst);
  } catch {
    existingStat = null;
  }

  const safeToReplace =
    !existingStat ||
    existingStat.isSymbolicLink() ||
    (!isDir && existingStat.isFile() && existingStat.size === 0) ||
    (isDir && existingStat.isDirectory() && !dirHasEntries(dst));

  if (!safeToReplace) {
    return {
      status: 'todo',
      message: `${label} is a non-empty local ${existingStat.isDirectory() ? 'directory' : 'file'}; merge or remove it, then re-run --apply`,
    };
  }

  if (!apply) {
    return { status: 'todo', message: `link ${label} -> ${src}` };
  }

  mkdirSync(dirname(dst), { recursive: true });
  if (existingStat) rmSync(dst, { force: true, recursive: true });
  symlinkSync(src, dst);
  return { status: 'changed', message: `linked ${label} -> ${src}` };
}

function applyT3Settings({ apply, changed, home, manual, ok, todo }) {
  const userdataDir = join(home, '.t3/userdata');
  const settingsPath = join(userdataDir, 'settings.json');
  const clientPath = join(userdataDir, 'client-settings.json');

  const { providerInstances: presetInstances = {}, ...presetSettingsRest } = T3_DEFAULTS.settings;
  const mergedSettings = mergePreset(
    readJson(settingsPath),
    presetSettingsRest,
    new Set(['providerModelPreferences', 'storageCleanup'])
  );
  const nextSettings = mergedSettings.next;
  const updatedKeys = [...mergedSettings.updatedKeys];

  const existingT3Mcp = isPlainObject(nextSettings.mcpServers) ? nextSettings.mcpServers : {};
  const malformedT3McpNames = Object.entries(existingT3Mcp)
    .filter(([, entry]) => !isValidT3SettingsMcpEntry(entry))
    .map(([name]) => name)
    .sort();
  if (malformedT3McpNames.length > 0) {
    todo.push(
      `re-register malformed mcpServers entry/entries in ~/.t3/userdata/settings.json via t3_mcp_server_update (${malformedT3McpNames.join(', ')}); T3 expects { enabled, transport: { type, ... } }`
    );
  }
  const validT3McpCount = Object.keys(existingT3Mcp).length - malformedT3McpNames.length;
  if (validT3McpCount > 0) {
    ok.push(`~/.t3/userdata/settings.json has ${validT3McpCount} T3 MCP server(s)`);
  }

  const existingInstances = isPlainObject(nextSettings.providerInstances) ? nextSettings.providerInstances : null;
  const nextInstances = existingInstances ? { ...existingInstances } : {};
  let providerInstancesChanged = !existingInstances;

  for (const [id, presetInstance] of Object.entries(presetInstances)) {
    const currentInstance = nextInstances[id];
    if (!isPlainObject(currentInstance)) {
      nextInstances[id] = { ...presetInstance };
      providerInstancesChanged = true;
      continue;
    }
    const mergedInstance = { ...currentInstance };
    let instanceChanged = false;
    for (const [field, value] of Object.entries(presetInstance)) {
      if (!deepEqual(mergedInstance[field], value)) {
        mergedInstance[field] = value;
        instanceChanged = true;
      }
    }
    if (instanceChanged) {
      nextInstances[id] = mergedInstance;
      providerInstancesChanged = true;
    }
  }

  const missingFileTokenIds = [];
  const wrongFileTokenIds = [];
  let antigravityInstanceCount = 0;

  for (const [id, instance] of Object.entries(nextInstances)) {
    if (!isPlainObject(instance) || instance.driver !== 'antigravity') continue;
    antigravityInstanceCount += 1;
    const env = Array.isArray(instance.environment)
      ? instance.environment.map((entry) => (isPlainObject(entry) ? { ...entry } : entry))
      : [];
    const hasCorrect = env.some((entry) => isPlainObject(entry) && entry.name === AGY_FILE_TOKEN_ENV);
    const hasWrong = env.some((entry) => isPlainObject(entry) && entry.name === WRONG_AGY_FILE_TOKEN_ENV);
    if (!hasCorrect) {
      missingFileTokenIds.push(id);
      if (hasWrong) wrongFileTokenIds.push(id);
      env.push({ name: AGY_FILE_TOKEN_ENV, value: '1' });
      nextInstances[id] = { ...instance, environment: env };
      providerInstancesChanged = true;
    }
  }

  if (providerInstancesChanged) {
    nextSettings.providerInstances = nextInstances;
    updatedKeys.push('providerInstances');
  }

  if (updatedKeys.length > 0) {
    if (apply) {
      writeJson(settingsPath, nextSettings);
      changed.push(`updated ~/.t3/userdata/settings.json (${updatedKeys.join(', ')})`);
      if (wrongFileTokenIds.length > 0) {
        changed.push(
          `added ${AGY_FILE_TOKEN_ENV}=1 to providerInstances (${wrongFileTokenIds.join(', ')}) which had ${WRONG_AGY_FILE_TOKEN_ENV} without ${AGY_FILE_TOKEN_ENV}`
        );
      }
      if (missingFileTokenIds.length > 0 && manual) {
        manual.push(
          `Sign in once per Antigravity account (${missingFileTokenIds.join(', ')}) after restarting T3 Code so each writes its own antigravity-oauth-token file instead of sharing one macOS Keychain slot.`
        );
      }
    } else {
      todo.push(`apply T3 defaults to ~/.t3/userdata/settings.json (${updatedKeys.join(', ')})`);
      for (const id of missingFileTokenIds) {
        if (wrongFileTokenIds.includes(id)) {
          todo.push(
            `providerInstances.${id} sets ${WRONG_AGY_FILE_TOKEN_ENV} without ${AGY_FILE_TOKEN_ENV} (Antigravity ignores ${WRONG_AGY_FILE_TOKEN_ENV}); add ${AGY_FILE_TOKEN_ENV}=1`
          );
        } else {
          todo.push(`add ${AGY_FILE_TOKEN_ENV}=1 to providerInstances.${id} in ~/.t3/userdata/settings.json`);
        }
      }
    }
  } else {
    ok.push('~/.t3/userdata/settings.json matches curated defaults');
    if (antigravityInstanceCount > 0) {
      ok.push(`all ${antigravityInstanceCount} Antigravity provider instance(s) set ${AGY_FILE_TOKEN_ENV}`);
    }
  }

  const mergedClient = mergePreset(readJson(clientPath), T3_DEFAULTS.clientSettings);
  if (mergedClient.updatedKeys.length > 0) {
    if (apply) {
      writeJson(clientPath, mergedClient.next);
      changed.push(`updated ~/.t3/userdata/client-settings.json (${mergedClient.updatedKeys.join(', ')})`);
    } else {
      todo.push(`apply T3 workflow defaults to ~/.t3/userdata/client-settings.json (${mergedClient.updatedKeys.join(', ')})`);
    }
  } else {
    ok.push('~/.t3/userdata/client-settings.json matches curated workflow defaults');
  }

  return nextSettings;
}

function hasConfiguredT3McpServer(settings, name) {
  if (isPlainObject(settings?.mcpServers) && isValidT3SettingsMcpEntry(settings.mcpServers[name])) return true;
  if (isPlainObject(settings?.projectSettingsOverrides)) {
    for (const override of Object.values(settings.projectSettingsOverrides)) {
      if (isPlainObject(override?.mcpServers) && isValidT3SettingsMcpEntry(override.mcpServers[name])) return true;
    }
  }
  return false;
}

export function runMigration({
  apply = false,
  checkBinaries = true,
  cwd = process.cwd(),
  home = homedir(),
  platform = process.platform,
  t3Only = false,
} = {}) {
  const ok = [];
  const changed = [];
  const todo = [];
  const manual = [];
  const mcpPlan = { global: [], project: [] };

  const effectiveT3Settings = applyT3Settings({ apply, changed, home, manual, ok, todo });
  if (t3Only) return { changed, manual, mcpPlan, ok, todo };

  const geminiDir = join(home, '.gemini');
  const geminiConfig = join(geminiDir, 'config');
  const globalMcpPath = join(geminiConfig, 'mcp_config.json');
  const existingMcp = readJson(globalMcpPath) ?? {};
  const existingServers = existingMcp.mcpServers && typeof existingMcp.mcpServers === 'object' ? { ...existingMcp.mcpServers } : {};
  const claudeServers = collectClaudeMcpServers(home, platform);
  const { duplicateGeminiNames, plan: globalMcpPlan } = planGlobalMcpServers(claudeServers, existingServers, effectiveT3Settings);
  mcpPlan.global.push(...globalMcpPlan);

  const record = (res) => {
    if (!res) return;
    if (res.status === 'ok') ok.push(res.message);
    else if (res.status === 'changed') changed.push(res.message);
    else if (res.status === 'todo') todo.push(res.message);
  };

  const globalSkillsJson = join(geminiConfig, 'skills.json');
  const globalAgentsMd = join(geminiDir, 'AGENTS.md');
  const globalModelsMd = join(geminiConfig, 'pstack-models.md');
  const globalPluginsDir = join(geminiConfig, 'plugins');
  const globalOauthPath = join(geminiDir, 'antigravity-cli/mcp_oauth_tokens.json');

  if (mcpPlan.global.length > 0) {
    const names = mcpPlan.global.map((item) => item.name).join(', ');
    todo.push(
      `add ${mcpPlan.global.length} global MCP server(s) via t3_mcp_server_update (${names}); pass secrets via request_secret or \${ENV_VAR}, never write settings.json`
    );
  } else {
    ok.push('all global MCP servers are configured in T3 Code');
  }

  if (duplicateGeminiNames.length > 0) {
    if (apply) {
      for (const name of duplicateGeminiNames) delete existingServers[name];
      writeJson(globalMcpPath, { ...existingMcp, mcpServers: existingServers });
      changed.push(
        `removed ${duplicateGeminiNames.length} T3-managed duplicate MCP server(s) from ~/.gemini/config/mcp_config.json (${duplicateGeminiNames.join(', ')})`
      );
    } else {
      todo.push(
        `remove ${duplicateGeminiNames.length} T3-managed duplicate MCP server(s) from ~/.gemini/config/mcp_config.json (${duplicateGeminiNames.join(', ')})`
      );
    }
  } else if (Object.keys(existingServers).length > 0) {
    ok.push(`~/.gemini/config/mcp_config.json has ${Object.keys(existingServers).length} server(s) not yet promoted to T3 Code`);
  } else {
    ok.push('~/.gemini/config/mcp_config.json has no duplicate T3 MCP servers');
  }

  const wantedSkillPaths = ['~/.agents/skills'];
  if (existsSync(join(home, '.claude/skills'))) wantedSkillPaths.push('~/.claude/skills');
  const skillsConfig = readJson(globalSkillsJson) ?? {};
  const existingEntries = Array.isArray(skillsConfig.entries) ? [...skillsConfig.entries] : [];
  const hasEntry = (target) => {
    const resolvedTarget = resolve(target.replace(/^~(?=\/|$)/u, home));
    return existingEntries.some(
      (entry) =>
        typeof entry?.path === 'string' &&
        (entry.path === target || resolve(entry.path.replace(/^~(?=\/|$)/u, home)) === resolvedTarget)
    );
  };
  const missingSkillPaths = wantedSkillPaths.filter((p) => !hasEntry(p));
  if (missingSkillPaths.length > 0) {
    if (apply) {
      for (const p of missingSkillPaths) existingEntries.push({ path: p });
      writeJson(globalSkillsJson, { ...skillsConfig, entries: existingEntries });
      changed.push(`added ${missingSkillPaths.join(', ')} to ~/.gemini/config/skills.json`);
    } else {
      todo.push(`add ${missingSkillPaths.join(', ')} to ~/.gemini/config/skills.json`);
    }
  } else {
    ok.push('~/.gemini/config/skills.json includes shared skill directories');
  }

  const claudeMd = join(home, '.claude/CLAUDE.md');
  if (!fileNonEmpty(globalAgentsMd)) {
    if (fileNonEmpty(claudeMd)) {
      if (apply) {
        mkdirSync(geminiDir, { recursive: true });
        copyFileSync(claudeMd, globalAgentsMd);
        changed.push('copied ~/.claude/CLAUDE.md to ~/.gemini/AGENTS.md');
      } else {
        todo.push('copy ~/.claude/CLAUDE.md to ~/.gemini/AGENTS.md');
      }
    } else {
      ok.push('no ~/.claude/CLAUDE.md to seed ~/.gemini/AGENTS.md');
    }
  } else {
    ok.push('~/.gemini/AGENTS.md present');
  }

  if (!fileNonEmpty(globalModelsMd)) {
    if (apply) {
      mkdirSync(geminiConfig, { recursive: true });
      writeFileSync(globalModelsMd, DEFAULT_PSTACK_MODELS);
      changed.push('wrote Antigravity defaults to ~/.gemini/config/pstack-models.md');
    } else {
      todo.push('write Antigravity defaults to ~/.gemini/config/pstack-models.md');
    }
  } else {
    ok.push('~/.gemini/config/pstack-models.md present');
  }

  const pin = pinnedPstack(cwd);
  const pluginManifest = readJson(join(globalPluginsDir, 'pstack/.antigravity-plugin/plugin.json'));
  const globalAgentsDir = join(globalPluginsDir, 'pstack/agents');
  const installPluginCmd = (repo, tag) =>
    `git clone --depth 1 --branch ${tag} https://github.com/${repo} /tmp/pstack-claude && (agy plugin install /tmp/pstack-claude/plugins/pstack || { mkdir -p ~/.gemini/config/plugins && rm -rf ~/.gemini/config/plugins/pstack && cp -R /tmp/pstack-claude/plugins/pstack ~/.gemini/config/plugins/pstack; }) && rm -rf /tmp/pstack-claude ~/.gemini/config/plugins/pstack/agents`;
  if (!pluginManifest) {
    const tag = pin?.ref ?? 'main';
    const repo = pin?.repo ?? 'michael-denyer/pstack-claude';
    todo.push(`install pstack plugin for Antigravity: ${installPluginCmd(repo, tag)}`);
  } else if (pin?.version && pluginManifest.version !== pin.version) {
    todo.push(`update Antigravity pstack plugin from ${pluginManifest.version} to ${pin.version}: ${installPluginCmd(pin.repo, pin.ref)}`);
  } else {
    ok.push(`Antigravity pstack plugin installed (${pluginManifest.version ?? 'unknown'})`);
  }

  // Antigravity 1.5.17+ bills custom agents at 4x quota; strip pstack plugin agents/ so sessions stay on 1x built-in/default agents.
  if (existsSync(globalAgentsDir)) {
    if (apply) {
      rmSync(globalAgentsDir, { force: true, recursive: true });
      changed.push('stripped 4x custom agent files at ~/.gemini/config/plugins/pstack/agents');
    } else {
      todo.push('strip 4x custom agent files at ~/.gemini/config/plugins/pstack/agents');
    }
  } else if (pluginManifest) {
    ok.push('Antigravity pstack custom agents stripped (1x quota)');
  }

  const t3AgyRoot = join(home, '.t3/userdata/providers/antigravity');
  const profiles = existsSync(t3AgyRoot)
    ? readdirSync(t3AgyRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
  if (profiles.length === 0) {
    todo.push('open T3 Code and start one Antigravity thread so T3 creates ~/.t3/userdata/providers/antigravity/<hash>/, then re-run --apply');
  } else {
    for (const name of profiles) {
      const profileDir = join(t3AgyRoot, name);
      const tag = `T3 profile ${name.slice(0, 12)}`;
      record(linkIntoProfile({ apply, dst: join(profileDir, 'AGENTS.md'), label: `${tag} AGENTS.md`, src: globalAgentsMd }));
      record(linkIntoProfile({ apply, dst: join(profileDir, 'config/mcp_config.json'), label: `${tag} mcp_config.json`, src: globalMcpPath }));
      record(linkIntoProfile({ apply, dst: join(profileDir, 'config/skills.json'), label: `${tag} skills.json`, src: globalSkillsJson }));
      record(linkIntoProfile({ apply, dst: join(profileDir, 'config/pstack-models.md'), label: `${tag} pstack-models.md`, src: globalModelsMd }));
      record(linkIntoProfile({ apply, dst: join(profileDir, 'config/plugins'), isDir: true, label: `${tag} plugins`, src: globalPluginsDir }));
      const profileAgentsDir = join(profileDir, 'config/plugins/pstack/agents');
      if (existsSync(profileAgentsDir)) {
        if (apply) {
          rmSync(profileAgentsDir, { force: true, recursive: true });
          changed.push(`stripped 4x custom agent files at ${tag} plugins/pstack/agents`);
        } else {
          todo.push(`strip 4x custom agent files at ${tag} plugins/pstack/agents`);
        }
      }
      record(
        linkIntoProfile({
          apply,
          dst: join(profileDir, 'antigravity-acp/mcp_oauth_tokens.json'),
          label: `${tag} mcp_oauth_tokens.json`,
          src: globalOauthPath,
        })
      );
    }
  }

  if (checkBinaries) {
    const agyRun = spawnSync('agy', ['--version'], { encoding: 'utf8' });
    if (agyRun.status === 0) {
      ok.push(`agy CLI present (${(agyRun.stdout || '').trim()})`);
    } else {
      ok.push('standalone agy CLI not on PATH (optional when using T3 Code bundled Antigravity)');
    }

    const browseLocalBin = join(home, '.local/bin/browse');
    const browseBin = existsSync(browseLocalBin) ? browseLocalBin : 'browse';
    const browseRun = spawnSync(browseBin, ['status', '--json'], { encoding: 'utf8' });
    if (browseRun.error) {
      todo.push('install OpenCode browse CLI: curl -fsSL https://opencode.ai/browse/install | bash');
    } else {
      let status = null;
      try {
        status = JSON.parse(browseRun.stdout || '');
      } catch {
        status = null;
      }
      if (status?.connected || status?.extension?.connected) {
        ok.push(`OpenCode browse connected (${status.setup?.version ?? status.relay?.version ?? 'installed'})`);
      } else {
        manual.push(
          'Pair OpenCode browse Chrome extension: install https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg and run `browse pair` until `browse status` shows connected.'
        );
      }
      if (!hasConfiguredT3McpServer(effectiveT3Settings, 'browse') && !mcpPlan.global.some((item) => item.name === 'browse')) {
        mcpPlan.global.push({
          args: ['mcp'],
          command: browseBin,
          envKeys: [],
          name: 'browse',
          scope: 'global',
          source: 'opencode-browse',
          transport: 'stdio',
        });
        todo.push(`register OpenCode browse MCP in T3 Code via t3_mcp_server_update (name: "browse", command: "${browseBin}", args: ["mcp"])`);
      }
    }

    if (platform === 'darwin') {
      const cuaBin = existsSync(join(home, '.local/bin/cua-driver')) ? join(home, '.local/bin/cua-driver') : 'cua-driver';
      const cuaRun = spawnSync(cuaBin, ['permissions', 'status', '--json'], { encoding: 'utf8' });
      if (cuaRun.error) {
        todo.push('install cua-driver: curl -fsSL https://cua.ai/driver/install.sh | bash');
      } else {
        let perms = null;
        try {
          perms = JSON.parse(cuaRun.stdout || '');
        } catch {
          perms = null;
        }
        if (perms?.accessibility && perms?.screen_recording) {
          ok.push('cua-driver ready (Accessibility and Screen Recording granted)');
        } else {
          manual.push('Grant cua-driver macOS permissions: run `cua-driver permissions grant` and approve Accessibility and Screen Recording for CuaDriver.app.');
        }
      }
    }
  }

  const repoAgents = join(cwd, 'AGENTS.md');
  const repoClaudeSettings = readJson(join(cwd, '.claude/settings.json'));
  if (existsSync(repoAgents) || repoClaudeSettings) {
    if (existsSync(repoAgents)) {
      const size = statSync(repoAgents).size;
      if (size > AGY_RULE_SAFE_BYTES) {
        todo.push(`repo AGENTS.md is ${size} bytes (safe cap ${AGY_RULE_SAFE_BYTES}; agy truncates past 24,000 bytes)`);
      } else {
        ok.push(`repo AGENTS.md fits agy cap (${size}/${AGY_RULE_SAFE_BYTES} bytes)`);
      }
    }
    if (repoClaudeSettings?.hooks && !existsSync(join(cwd, '.agents/hooks.json'))) {
      todo.push('repo has .claude/settings.json hooks but no .agents/hooks.json for Antigravity');
    }
    if (existsSync(join(cwd, '.mcp.json'))) {
      const repoMcp = readJson(join(cwd, '.mcp.json'));
      const repoServers = isPlainObject(repoMcp?.mcpServers) ? repoMcp.mcpServers : {};
      const missingRepoT3 = [];
      for (const [name, entry] of Object.entries(repoServers)) {
        if (isPlaywrightMcp(name, entry)) continue;
        const converted = convertT3McpServer(entry);
        const t3Name = normalizeT3McpName(name);
        if (converted && t3Name && !hasConfiguredT3McpServer(effectiveT3Settings, t3Name)) {
          missingRepoT3.push(t3Name);
          mcpPlan.project.push(summarizeT3McpTarget(t3Name, converted, 'project', '.mcp.json'));
        }
      }
      if (missingRepoT3.length > 0) {
        todo.push(
          `add project MCP server(s) from .mcp.json via t3_mcp_server_update with projectId (${missingRepoT3.join(', ')})`
        );
      }
    }
    const repoSkillsDir = join(cwd, '.agents/skills');
    if (existsSync(repoSkillsDir)) {
      let totalDesc = 0;
      for (const entry of readdirSync(repoSkillsDir)) {
        const skillMd = join(repoSkillsDir, entry, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        const fm = readFileSync(skillMd, 'utf8').match(/^---\n([\s\S]*?)\n---/u)?.[1] ?? '';
        const desc = fm.match(/description:\s*([\s\S]*?)(?=\n[a-zA-Z0-9_-]+:|$)/u)?.[1]?.trim() ?? '';
        totalDesc += desc.length;
      }
      if (totalDesc > AGY_SKILL_DESC_BUDGET) {
        todo.push(`repo .agents/skills descriptions total ${totalDesc} chars (budget ${AGY_SKILL_DESC_BUDGET})`);
      } else {
        ok.push(`repo .agents/skills descriptions fit budget (${totalDesc}/${AGY_SKILL_DESC_BUDGET} chars)`);
      }
    }
  }

  manual.push('Quit and reopen T3 Code, then start a fresh Antigravity thread so MCPs, plugins, skills, AGENTS.md, and T3 settings load.');
  manual.push('Sign in to Claude (opus) and Codex in T3 Code so fallback, UI delegation, and multi-family panels work.');
  manual.push(
    'Complete browser OAuth in T3 Code when prompted for remote MCP servers (such as Slack, Linear, Sentry, or Cloudflare); T3 injects them across Antigravity, Claude, and Codex automatically.'
  );
  if (platform === 'darwin') {
    manual.push(
      'Import signed-in Chrome profile: System Settings -> Privacy & Security -> Full Disk Access -> enable T3 Code -> quit Chrome (Cmd+Q) -> T3 Settings -> Browser -> Browser profiles -> + Add profile -> Import from Chrome -> allow Keychain.'
    );
  }
  manual.push('Add issue tracker API keys (such as Linear) in T3 Settings -> Source control & issues if used.');

  return { changed, manual, mcpPlan, ok, todo };
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const t3Only = args.includes('--t3-only');
  const asJson = args.includes('--json');
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const home = flag('--home') ? resolve(flag('--home')) : homedir();
  const cwd = flag('--cwd') ? resolve(flag('--cwd')) : process.cwd();
  const checkBinaries = !args.includes('--no-bin-check');

  const result = runMigration({ apply, checkBinaries, cwd, home, t3Only });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const line of result.changed) console.log(`changed: ${line}`);
    for (const line of result.ok) console.log(`ok: ${line}`);
    for (const line of result.todo) console.log(`todo: ${line}`);
    if (result.manual.length > 0) {
      console.log('\nmanual steps:');
      result.manual.forEach((line, index) => console.log(`${index + 1}. ${line}`));
    }
  }
  process.exit(result.todo.length === 0 ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
