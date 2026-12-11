import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  convertClaudeMcpServer,
  convertT3McpServer,
  DEFAULT_PSTACK_MODELS,
  isValidT3SettingsMcpEntry,
  normalizeT3McpName,
  runMigration,
} from './migrate.mjs';

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'migrate-t3-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  return { home, repo };
}

test('convertClaudeMcpServer translates http url to serverUrl and preserves stdio fields', () => {
  assert.deepEqual(
    convertClaudeMcpServer({ headers: { Authorization: 'Bearer x' }, type: 'http', url: 'https://mcp.example.com/mcp' }),
    { headers: { Authorization: 'Bearer x' }, serverUrl: 'https://mcp.example.com/mcp' }
  );
  assert.deepEqual(convertClaudeMcpServer({ args: ['-y', '@playwright/mcp'], command: 'npx', env: { FOO: '1' } }), {
    args: ['-y', '@playwright/mcp'],
    command: 'npx',
    env: { FOO: '1' },
  });
  assert.equal(convertClaudeMcpServer({}), null);
});

test('DEFAULT_PSTACK_MODELS matches shared pstack-models lanes and omits Opus fallback for Astra', () => {
  assert.match(DEFAULT_PSTACK_MODELS, /^interrogate reviewers: opus @high, codex:gpt-6\.3-astra @high, agy:gemini-4-neon @high$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^arena runners: opus @high, codex:gpt-6\.3-astra @high, agy:gemini-4-neon @high$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^swarm workers: inherit @high$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^triage coding, triage fix: inherit @high$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^no-comments reviewer: agy:gemini-4-hydrogen @medium$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^operator: agy:gemini-4-hydrogen @medium$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^local ci fixers: agy:gemini-4-neon @high$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^docs, registry, sync: agy:gemini-4-hydrogen @low$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^small lookup: agy:gemini-4-hydrogen @low$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^evidence, research: agy:gemini-4-hydrogen @medium$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^triage classify: agy:gemini-4-hydrogen @medium$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^video transcripts: opus @medium$/mu);
  assert.match(DEFAULT_PSTACK_MODELS, /^clip: agy:gemini-4-hydrogen @medium$/mu);
  assert.doesNotMatch(DEFAULT_PSTACK_MODELS, /^(?:arena runners|interrogate reviewers):[^\n]*or opus/mu);
});

test('apply migrates global Claude MCPs (skipping playwright and project-only MCPs), seeds defaults while preserving local keys, links T3 profile, and is idempotent', () => {
  const { home, repo } = makeEnv();

  mkdirSync(join(home, 'Library/Application Support/Claude'), { recursive: true });
  writeFileSync(
    join(home, 'Library/Application Support/Claude/claude_desktop_config.json'),
    JSON.stringify({
      mcpServers: {
        browserAlias: { args: ['-y', '@playwright/mcp@latest'], command: 'npx' },
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        playwright: { args: ['-y', '@playwright/mcp@latest'], command: 'npx' },
      },
    })
  );
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        linear: { type: 'http', url: 'https://should-not-override-desktop.example' },
        nango: { type: 'http', url: 'https://mcp.nango.dev/mcp' },
        playwright: { args: ['run'], command: 'playwright-mcp' },
      },
      projects: {
        [resolve(repo)]: {
          mcpServers: {
            projectApi: { type: 'http', url: 'https://api.example.com/mcp' },
          },
        },
      },
    })
  );
  mkdirSync(join(home, '.claude/skills'), { recursive: true });
  writeFileSync(join(home, '.claude/CLAUDE.md'), '# Global rules\n');
  mkdirSync(join(home, '.gemini/config/plugins/pstack/.antigravity-plugin'), { recursive: true });
  writeFileSync(
    join(home, '.gemini/config/plugins/pstack/.antigravity-plugin/plugin.json'),
    JSON.stringify({ name: 'pstack', version: '0.9.145' })
  );
  mkdirSync(join(home, '.gemini/config/plugins/pstack/agents'), { recursive: true });
  writeFileSync(join(home, '.gemini/config/plugins/pstack/agents/comment-sicko.md'), '# custom agent\n');
  mkdirSync(join(home, '.gemini/antigravity-cli'), { recursive: true });
  writeFileSync(join(home, '.gemini/antigravity-cli/mcp_oauth_tokens.json'), '{"linear":"tok"}\n');

  mkdirSync(join(home, '.t3/userdata'), { recursive: true });
  writeFileSync(
    join(home, '.t3/userdata/settings.json'),
    JSON.stringify({
      projectSettingsOverrides: { 'local-proj-uuid': { defaultAutoPull: true } },
    })
  );
  writeFileSync(
    join(home, '.t3/userdata/client-settings.json'),
    JSON.stringify({
      browserProfiles: [{ id: 'chrome-default' }],
      fontSizeInterface: 15,
      voiceMicrophones: [{ deviceId: 'dev-1', kind: 'device', label: 'My Mic' }],
    })
  );

  const profile = join(home, '.t3/userdata/providers/antigravity/abcdef1234567890');
  mkdirSync(join(profile, 'config'), { recursive: true });
  writeFileSync(join(profile, 'config/mcp_config.json'), '');

  mkdirSync(join(repo, '.claude'), { recursive: true });
  writeFileSync(
    join(repo, '.claude/settings.json'),
    JSON.stringify({
      enabledPlugins: { 'pstack@pstack-claude': true },
      extraKnownMarketplaces: { 'pstack-claude': { source: { ref: 'v0.9.145', repo: 'michael-denyer/pstack-claude' } } },
    })
  );
  writeFileSync(join(repo, 'AGENTS.md'), '# Repo rules\n');

  const auditBefore = runMigration({ apply: false, checkBinaries: false, cwd: repo, home, platform: 'darwin' });
  assert.ok(auditBefore.todo.length >= 6);
  assert.ok(auditBefore.todo.some((line) => line.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1')));
  assert.ok(auditBefore.todo.some((line) => line.includes('plugins/pstack/agents')));

  const applied = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin' });
  assert.equal(applied.todo.length, 1);
  assert.match(applied.todo[0], /t3_mcp_server_update.*linear, nango/u);
  assert.deepEqual(
    applied.mcpPlan.global.map((item) => ({ name: item.name, transport: item.transport, url: item.url })),
    [
      { name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' },
      { name: 'nango', transport: 'http', url: 'https://mcp.nango.dev/mcp' },
    ]
  );
  assert.ok(applied.changed.length >= 6);
  assert.equal(existsSync(join(home, '.gemini/config/plugins/pstack/agents')), false);

  const t3Settings = JSON.parse(readFileSync(join(home, '.t3/userdata/settings.json'), 'utf8'));
  assert.equal('mcpServers' in t3Settings, false);
  assert.deepEqual(t3Settings.defaultModelSelection, { instanceId: 'antigravity', model: 'gemini-4-neon' });
  assert.deepEqual(t3Settings.projectSettingsOverrides, { 'local-proj-uuid': { defaultAutoPull: true } });
  assert.equal(
    t3Settings.favorites.some((fav) => fav.model === 'gemini-pro-orchestrator-neon'),
    false
  );
  assert.deepEqual(t3Settings.providerInstances.antigravity, {
    driver: 'antigravity',
    enabled: true,
    environment: [{ name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', value: '1' }],
  });

  const t3Client = JSON.parse(readFileSync(join(home, '.t3/userdata/client-settings.json'), 'utf8'));
  assert.equal(t3Client.followUpBehavior, 'steer');
  assert.equal(t3Client.fontSizeInterface, 15);
  assert.deepEqual(t3Client.browserProfiles, [{ id: 'chrome-default' }]);
  assert.deepEqual(t3Client.voiceMicrophones, [{ deviceId: 'dev-1', kind: 'device', label: 'My Mic' }]);

  assert.equal(existsSync(join(home, '.gemini/config/mcp_config.json')), false);

  const skills = JSON.parse(readFileSync(join(home, '.gemini/config/skills.json'), 'utf8'));
  assert.deepEqual(
    skills.entries.map((entry) => entry.path),
    ['~/.agents/skills', '~/.claude/skills']
  );

  assert.equal(readFileSync(join(home, '.gemini/AGENTS.md'), 'utf8'), '# Global rules\n');
  const modelsMd = readFileSync(join(home, '.gemini/config/pstack-models.md'), 'utf8');
  assert.match(modelsMd, /ui, visual: opus @high/u);
  assert.match(modelsMd, /operator: agy:gemini-4-hydrogen @medium/u);
  assert.match(modelsMd, /clip: agy:gemini-4-hydrogen @medium/u);

  for (const [rel, target] of [
    ['AGENTS.md', join(home, '.gemini/AGENTS.md')],
    ['config/skills.json', join(home, '.gemini/config/skills.json')],
    ['config/pstack-models.md', join(home, '.gemini/config/pstack-models.md')],
    ['config/plugins', join(home, '.gemini/config/plugins')],
    ['antigravity-acp/mcp_oauth_tokens.json', join(home, '.gemini/antigravity-cli/mcp_oauth_tokens.json')],
  ]) {
    const link = join(profile, rel);
    assert.ok(lstatSync(link).isSymbolicLink(), `${rel} should be a symlink`);
    assert.equal(resolve(join(link, '..'), readlinkSync(link)), resolve(target));
  }

  const second = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin' });
  assert.deepEqual(second.changed, []);
  assert.equal(second.todo.length, 1);
});

test('providerInstances preserves displayName and environment, adds AGY_CLI_FORCE_FILE_TOKEN_STORAGE across all Antigravity instances, and flags AGY_ACP_FORCE_FILE_STORAGE', () => {
  const { home, repo } = makeEnv();
  mkdirSync(join(home, '.t3/userdata'), { recursive: true });
  writeFileSync(
    join(home, '.t3/userdata/settings.json'),
    JSON.stringify({
      providerInstances: {
        antigravity: {
          displayName: 'Work',
          driver: 'antigravity',
          enabled: true,
          environment: [
            { name: 'AGY_ACP_FORCE_FILE_STORAGE', value: '1' },
            { name: 'CUSTOM_FLAG', value: 'yes' },
          ],
        },
        'antigravity-personal': {
          displayName: 'Personal',
          driver: 'antigravity',
          enabled: true,
          environment: [{ name: 'OTHER', value: '2' }],
        },
        'antigravity-ready': {
          displayName: 'Ready',
          driver: 'antigravity',
          enabled: true,
          environment: [{ name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', value: '1' }],
        },
        claudeAgent: {
          displayName: 'Claude',
          driver: 'claudeAgent',
          enabled: true,
          environment: [{ name: 'CLAUDE_FOO', value: '1' }],
        },
      },
    })
  );

  const check = runMigration({ apply: false, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.ok(
    check.todo.some(
      (line) =>
        line.includes('providerInstances.antigravity') &&
        line.includes('AGY_ACP_FORCE_FILE_STORAGE') &&
        line.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE')
    )
  );
  assert.ok(
    check.todo.some(
      (line) =>
        line.includes('providerInstances.antigravity-personal') &&
        line.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1')
    )
  );
  assert.equal(
    check.todo.some((line) => line.includes('antigravity-ready') || line.includes('claudeAgent')),
    false
  );

  const applied = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.deepEqual(applied.todo, []);
  assert.ok(
    applied.changed.some(
      (line) => line.includes('AGY_ACP_FORCE_FILE_STORAGE') && line.includes('AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1')
    )
  );

  const settings = JSON.parse(readFileSync(join(home, '.t3/userdata/settings.json'), 'utf8'));
  assert.deepEqual(settings.providerInstances.antigravity, {
    displayName: 'Work',
    driver: 'antigravity',
    enabled: true,
    environment: [
      { name: 'AGY_ACP_FORCE_FILE_STORAGE', value: '1' },
      { name: 'CUSTOM_FLAG', value: 'yes' },
      { name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', value: '1' },
    ],
  });
  assert.deepEqual(settings.providerInstances['antigravity-personal'], {
    displayName: 'Personal',
    driver: 'antigravity',
    enabled: true,
    environment: [
      { name: 'OTHER', value: '2' },
      { name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', value: '1' },
    ],
  });
  assert.deepEqual(settings.providerInstances['antigravity-ready'], {
    displayName: 'Ready',
    driver: 'antigravity',
    enabled: true,
    environment: [{ name: 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', value: '1' }],
  });
  assert.deepEqual(settings.providerInstances.claudeAgent, {
    displayName: 'Claude',
    driver: 'claudeAgent',
    enabled: true,
    environment: [{ name: 'CLAUDE_FOO', value: '1' }],
  });

  const second = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.deepEqual(second.changed, []);
  assert.deepEqual(second.todo, []);
});

test('t3Only updates only T3 settings without touching gemini config', () => {
  const { home, repo } = makeEnv();
  const res = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.deepEqual(res.todo, []);
  assert.equal(res.changed.length, 2);
  assert.equal(existsSync(join(home, '.gemini')), false);
});

test('apply refuses to overwrite non-empty local profile files and flags oversized AGENTS.md and stale pstack pin', () => {
  const { home, repo } = makeEnv();
  mkdirSync(join(home, '.gemini/config/plugins/pstack/.antigravity-plugin'), { recursive: true });
  writeFileSync(
    join(home, '.gemini/config/plugins/pstack/.antigravity-plugin/plugin.json'),
    JSON.stringify({ name: 'pstack', version: '0.9.140' })
  );
  writeFileSync(join(home, '.gemini/config/mcp_config.json'), JSON.stringify({ mcpServers: { linear: { serverUrl: 'https://mcp.linear.app/mcp' } } }));

  const profile = join(home, '.t3/userdata/providers/antigravity/deadbeef00001111');
  mkdirSync(join(profile, 'config'), { recursive: true });
  writeFileSync(join(profile, 'config/mcp_config.json'), '{"mcpServers":{"custom":{"command":"node"}}}\n');

  mkdirSync(join(repo, '.agents'), { recursive: true });
  writeFileSync(join(repo, '.agents/pstack.json'), JSON.stringify({ tag: 'v0.9.145' }));
  writeFileSync(join(repo, 'AGENTS.md'), 'x'.repeat(23_000));

  const res = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin' });
  assert.ok(res.todo.some((line) => line.includes('non-empty local file')));
  assert.ok(res.todo.some((line) => line.includes('from 0.9.140 to 0.9.145')));
  assert.ok(res.todo.some((line) => line.includes('23000 bytes')));
  assert.equal(readFileSync(join(profile, 'config/mcp_config.json'), 'utf8'), '{"mcpServers":{"custom":{"command":"node"}}}\n');
});

test('apply unions custom favorites and providerModelPreferences without overwriting user entries', () => {
  const { home, repo } = makeEnv();
  mkdirSync(join(home, '.t3/userdata'), { recursive: true });
  writeFileSync(
    join(home, '.t3/userdata/settings.json'),
    JSON.stringify({
      favorites: [
        { model: 'gemini-4-neon', provider: 'antigravity' },
        { model: 'gemini-4-neon', provider: 'custom-account' },
      ],
      providerModelPreferences: {
        antigravity: {
          hiddenModels: ['gemini-4-hydrogen'],
          modelOrder: ['gemini-4-neon'],
        },
        'custom-account': {
          hiddenModels: ['gemini-4-carbon'],
          modelOrder: [],
        },
      },
    })
  );

  const applied = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.deepEqual(applied.todo, []);

  const settings = JSON.parse(readFileSync(join(home, '.t3/userdata/settings.json'), 'utf8'));
  assert.ok(settings.favorites.some((fav) => fav.provider === 'custom-account' && fav.model === 'gemini-4-neon'));
  assert.ok(settings.favorites.some((fav) => fav.provider === 'claudeAgent' && fav.model === 'claude-opus-5-5'));
  assert.ok(settings.favorites.some((fav) => fav.provider === 'codex' && fav.model === 'gpt-6.3-astra'));
  assert.deepEqual(settings.providerModelPreferences.antigravity.hiddenModels, ['gemini-4-hydrogen', 'gpt-oss-120b-medium']);
  assert.deepEqual(settings.providerModelPreferences.antigravity.modelOrder, ['gemini-4-neon']);
  assert.deepEqual(settings.providerModelPreferences['custom-account'], {
    hiddenModels: ['gemini-4-carbon'],
    modelOrder: [],
  });

  const second = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin', t3Only: true });
  assert.deepEqual(second.changed, []);
  assert.deepEqual(second.todo, []);
});

test('convertT3McpServer, isValidT3SettingsMcpEntry, and normalizeT3McpName support stdio, header-auth, and OAuth HTTP servers', () => {
  assert.deepEqual(convertT3McpServer({ args: ['mcp'], command: '/usr/local/bin/browse', env: { FOO: '1' } }), {
    args: ['mcp'],
    command: '/usr/local/bin/browse',
    env: { FOO: '1' },
  });
  assert.deepEqual(
    convertT3McpServer({ headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' }, serverUrl: 'https://api.githubcopilot.com/mcp/' }),
    { headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' }, url: 'https://api.githubcopilot.com/mcp/' }
  );
  assert.deepEqual(convertT3McpServer({ serverUrl: 'https://mcp.linear.app/mcp' }), {
    url: 'https://mcp.linear.app/mcp',
  });
  assert.deepEqual(
    convertT3McpServer({ oauth: { clientId: 'cid', clientSecret: 'sec' }, type: 'http', url: 'https://mcp.google.com/mcp' }),
    { oauth: { clientId: 'cid', clientSecret: 'sec' }, url: 'https://mcp.google.com/mcp' }
  );

  assert.equal(
    isValidT3SettingsMcpEntry({ enabled: true, transport: { args: ['mcp'], command: '/usr/local/bin/browse', env: [], type: 'stdio' } }),
    true
  );
  assert.equal(
    isValidT3SettingsMcpEntry({ enabled: true, transport: { headers: [], type: 'http', url: 'https://mcp.slack.com/mcp' } }),
    true
  );
  assert.equal(isValidT3SettingsMcpEntry({ args: ['mcp'], command: '/usr/local/bin/browse' }), false);

  assert.equal(normalizeT3McpName('My_Server.1'), 'my_server-1');
  assert.equal(normalizeT3McpName('t3-code'), null);
  assert.equal(normalizeT3McpName('t3-code-direct'), null);
  assert.equal(normalizeT3McpName('123'), null);
});

test('apply plans all MCPs for t3_mcp_server_update without writing settings.json, deduplicates promoted gemini entries, flags malformed flat entries, and plans repo .mcp.json', () => {
  const { home, repo } = makeEnv();

  mkdirSync(join(home, 'Library/Application Support/Claude'), { recursive: true });
  writeFileSync(
    join(home, 'Library/Application Support/Claude/claude_desktop_config.json'),
    JSON.stringify({
      mcpServers: {
        browse: { args: ['mcp'], command: '/Users/test/.local/bin/browse' },
        github: { headers: { Authorization: 'Bearer secret-token-value' }, type: 'http', url: 'https://api.githubcopilot.com/mcp/' },
        slack: { type: 'http', url: 'https://mcp.slack.com/mcp' },
      },
    })
  );

  mkdirSync(join(home, '.gemini/config'), { recursive: true });
  writeFileSync(
    join(home, '.gemini/config/mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        nango: { serverUrl: 'https://mcp.nango.dev/mcp' },
        slack: { serverUrl: 'https://mcp.slack.com/mcp' },
      },
    })
  );

  mkdirSync(join(home, '.t3/userdata'), { recursive: true });
  writeFileSync(
    join(home, '.t3/userdata/settings.json'),
    JSON.stringify({
      mcpServers: {
        browse: { args: ['mcp'], command: '/Users/test/.local/bin/browse' },
        github: {
          enabled: true,
          transport: {
            headers: [{ name: 'Authorization', sensitive: true, value: '', valueRedacted: true }],
            type: 'http',
            url: 'https://api.githubcopilot.com/mcp/',
          },
        },
        slack: {
          enabled: true,
          transport: {
            headers: [],
            type: 'http',
            url: 'https://mcp.slack.com/mcp',
          },
        },
      },
      projectSettingsOverrides: {
        'proj-1': {
          mcpServers: {
            plate: {
              enabled: true,
              transport: { args: ['shadcn@latest', 'mcp'], command: 'npx', env: [], type: 'stdio' },
            },
          },
        },
      },
    })
  );

  writeFileSync(join(repo, 'AGENTS.md'), '# Repo\n');
  writeFileSync(
    join(repo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        Sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' },
        localTool: { args: ['serve'], command: 'local-tool', env: { API_KEY: 'super-secret' } },
        plate: { args: ['shadcn@latest', 'mcp'], command: 'npx' },
      },
    })
  );

  const applied = runMigration({ apply: true, checkBinaries: false, cwd: repo, home, platform: 'darwin' });

  const settings = JSON.parse(readFileSync(join(home, '.t3/userdata/settings.json'), 'utf8'));
  assert.equal(settings.mcpServers.github.transport.headers[0].valueRedacted, true);
  assert.equal('nango' in settings.mcpServers, false);
  assert.ok(applied.todo.some((line) => line.includes('malformed mcpServers') && line.includes('browse')));

  const geminiMcp = JSON.parse(readFileSync(join(home, '.gemini/config/mcp_config.json'), 'utf8'));
  assert.deepEqual(geminiMcp.mcpServers, {
    nango: { serverUrl: 'https://mcp.nango.dev/mcp' },
  });

  assert.deepEqual(
    applied.mcpPlan.global.map((item) => item.name),
    ['browse', 'nango']
  );
  assert.deepEqual(
    applied.mcpPlan.project.map((item) => item.name),
    ['sentry', 'localtool']
  );
  assert.equal(JSON.stringify(applied).includes('secret-token-value'), false);
  assert.equal(JSON.stringify(applied).includes('super-secret'), false);
  assert.ok(applied.todo.some((line) => line.includes('t3_mcp_server_update with projectId (sentry, localtool)')));
  assert.equal(applied.todo.some((line) => line.includes('plate')), false);
});
