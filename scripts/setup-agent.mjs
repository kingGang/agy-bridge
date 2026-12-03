import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveSrcDir() {
  const localSrc = path.join(__dirname, 'src');
  if (fs.existsSync(path.join(localSrc, 'mcp-server.mjs'))) {
    return localSrc;
  }
  return path.resolve(__dirname, '..', 'src');
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    if (eq !== -1) {
      flags[t.slice(2, eq)] = t.slice(eq + 1);
    } else {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function backupAndWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    fs.copyFileSync(filePath, `${filePath}.bak`);
  }
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readJsonOrEmpty(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function toPosix(p) {
  return path.resolve(p).replace(/\\/g, '/');
}

function setupClaudeCode({ srcDir, apply }) {
  const mcpPath = toPosix(path.join(srcDir, 'mcp-server.mjs'));
  const hookPath = toPosix(path.join(srcDir, 'claude-hook.mjs'));
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
  const hookCommand = `node "${hookPath}"`;

  const hookEntry = {
    hooks: [{ type: 'command', command: hookCommand }],
  };

  if (apply) {
    const current = readJsonOrEmpty(settingsPath);
    if (!current.hooks || typeof current.hooks !== 'object') current.hooks = {};
    for (const ev of ['SessionStart', 'UserPromptSubmit']) {
      const arr = Array.isArray(current.hooks[ev]) ? current.hooks[ev] : [];
      const exists = arr.some(
        (item) =>
          Array.isArray(item?.hooks) &&
          item.hooks.some((h) => typeof h?.command === 'string' && h.command.includes('claude-hook.mjs'))
      );
      if (!exists) {
        arr.push(hookEntry);
      }
      current.hooks[ev] = arr;
    }
    backupAndWriteJson(settingsPath, current);
  }

  return {
    target: 'claude-code',
    applied: Boolean(apply),
    settingsPath,
    mcpCommand: `claude mcp add agy-bridge -- node "${mcpPath}"`,
    hooksSnippet: {
      hooks: {
        SessionStart: [hookEntry],
        UserPromptSubmit: [hookEntry],
      },
    },
  };
}

function setupCursor({ srcDir, apply }) {
  const mcpPath = toPosix(path.join(srcDir, 'mcp-server.mjs'));
  const cursorConfigPath = path.join(os.homedir(), '.cursor', 'mcp.json');
  const serverEntry = {
    command: 'node',
    args: [mcpPath],
  };

  if (apply) {
    const current = readJsonOrEmpty(cursorConfigPath);
    if (!current.mcpServers || typeof current.mcpServers !== 'object') current.mcpServers = {};
    current.mcpServers['agy-bridge'] = serverEntry;
    backupAndWriteJson(cursorConfigPath, current);
  }

  return {
    target: 'cursor',
    applied: Boolean(apply),
    configPath: cursorConfigPath,
    mcpSnippet: {
      mcpServers: {
        'agy-bridge': serverEntry,
      },
    },
  };
}

function setupCodex({ srcDir }) {
  const mcpPath = toPosix(path.join(srcDir, 'mcp-server.mjs'));
  return {
    target: 'codex',
    applied: false,
    configPath: path.join(os.homedir(), '.codex', 'config.toml'),
    tomlSnippet: [
      '[mcp_servers.agy_bridge]',
      'command = "node"',
      `args = ["${mcpPath}"]`,
    ].join('\n'),
  };
}

function setupCopilot({ srcDir }) {
  const mcpPath = toPosix(path.join(srcDir, 'mcp-server.mjs'));
  return {
    target: 'copilot',
    applied: false,
    mcpSnippet: {
      mcpServers: {
        'agy-bridge': {
          command: 'node',
          args: [mcpPath],
        },
      },
    },
  };
}

function setupAgy() {
  const rootDir = path.resolve(resolveSrcDir(), '..');
  return {
    target: 'agy',
    applied: false,
    installCommand: `agy plugin install "${toPosix(rootDir)}"`,
    devLinkWindows: `powershell -ExecutionPolicy Bypass -File "${toPosix(path.join(rootDir, 'scripts', 'install.ps1'))}"`,
    devLinkUnix: `bash "${toPosix(path.join(rootDir, 'scripts', 'install.sh'))}"`,
  };
}

const flags = parseArgs(process.argv.slice(2));
const target = String(flags.target || '').trim().toLowerCase();
const apply = Boolean(flags.apply);
const srcDir = resolveSrcDir();

let result;
switch (target) {
  case 'claude-code':
  case 'claude':
    result = setupClaudeCode({ srcDir, apply });
    break;
  case 'cursor':
    result = setupCursor({ srcDir, apply });
    break;
  case 'codex':
    result = setupCodex({ srcDir });
    break;
  case 'copilot':
    result = setupCopilot({ srcDir });
    break;
  case 'agy':
  case 'antigravity':
    result = setupAgy();
    break;
  default:
    process.stderr.write(
      'Usage: node scripts/setup-agent.mjs --target <agy|claude-code|cursor|codex|copilot> [--apply]\n'
    );
    process.exit(1);
}

process.stdout.write(JSON.stringify(result, null, 2) + '\n');
