import path from 'node:path';
import { execFileSync } from 'node:child_process';

function runGit(repoPath, args) {
  return execFileSync('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function classifyFile(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (
    lower.endsWith('.proto') ||
    lower.includes('openapi') ||
    lower.includes('swagger') ||
    lower.includes('graphql')
  ) {
    return 'api_contract';
  }
  if (
    /(^|\/)(handler|handlers|controller|controllers|router|routers|route|routes|endpoint|endpoints|api|service|services)(\/|\.|_|-)/.test(
      lower
    )
  ) {
    return 'backend_route';
  }
  if (/(dto|model|models|schema|schemas|types|entity|entities|struct|interface)/.test(lower)) {
    return 'schema_model';
  }
  if (/\.(tsx|jsx|vue|svelte|css|scss|less|html)$/.test(lower)) {
    return 'frontend_ui';
  }
  return 'other';
}

function mapPorcelainCode(code) {
  const c = code.trim();
  if (c.includes('?') || c.includes('A')) return 'added';
  if (c.includes('D')) return 'deleted';
  if (c.includes('R')) return 'renamed';
  return 'modified';
}

function mapDiffStatus(code) {
  const c = String(code || '').trim().toUpperCase();
  if (c.startsWith('A')) return 'added';
  if (c.startsWith('D')) return 'deleted';
  if (c.startsWith('R')) return 'renamed';
  return 'modified';
}

/**
 * Collect git working-tree or commit diff and classify files into structured change items.
 */
export function collectRepoChanges({ repoPath = process.cwd(), baseRef = null, maxFiles = 30 } = {}) {
  const resolvedRepo = path.resolve(String(repoPath || process.cwd()));

  let branch = '';
  try {
    branch = runGit(resolvedRepo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  } catch (err) {
    return {
      repoPath: resolvedRepo,
      isGitRepo: false,
      branch: null,
      baseRef: baseRef || null,
      files: [],
      changes: [],
      summary: 'Not a git repository or git is unavailable.',
      error: err?.message || String(err),
    };
  }

  const fileMap = new Map();

  try {
    const statusOut = runGit(resolvedRepo, ['status', '--porcelain', '-uall']);
    for (const line of statusOut.split(/\r?\n/)) {
      if (!line || line.length < 4) continue;
      const code = line.slice(0, 2);
      let filePart = line.slice(3).trim();
      if (filePart.includes(' -> ')) {
        filePart = filePart.split(' -> ').pop().trim();
      }
      filePart = filePart.replace(/^"|"$/g, '');
      if (filePart && !fileMap.has(filePart)) {
        fileMap.set(filePart, {
          file: filePart,
          action: mapPorcelainCode(code),
          source: 'working_tree',
        });
      }
    }
  } catch {
    // Ignore porcelain error and fall back to diff.
  }

  let effectiveBase = baseRef || null;
  if (effectiveBase || fileMap.size === 0) {
    const refSpec = effectiveBase || 'HEAD~1..HEAD';
    try {
      const diffOut = runGit(resolvedRepo, ['diff', '--name-status', refSpec]);
      if (!effectiveBase) effectiveBase = 'HEAD~1..HEAD';
      for (const line of diffOut.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const parts = line.split('\t');
        const status = parts[0];
        const filePart = (parts[2] || parts[1] || '').trim();
        if (filePart && !fileMap.has(filePart)) {
          fileMap.set(filePart, {
            file: filePart,
            action: mapDiffStatus(status),
            source: 'commit_diff',
          });
        }
      }
    } catch {
      // Single-commit repo without HEAD~1 or invalid baseRef: ignore gracefully.
    }
  }

  const files = [...fileMap.values()].slice(0, maxFiles).map((item) => ({
    ...item,
    kind: classifyFile(item.file),
  }));

  const changes = files.map((f) => ({
    kind: f.kind,
    action: f.action,
    file: f.file,
    summary: `${f.action} ${f.file}`,
  }));

  const counts = {};
  for (const f of files) {
    counts[f.kind] = (counts[f.kind] || 0) + 1;
  }
  const breakdown = Object.entries(counts)
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');

  const summary =
    files.length > 0
      ? `Branch ${branch}: ${files.length} changed file(s) (${breakdown}).`
      : `Branch ${branch}: no uncommitted or recent HEAD changes found.`;

  return {
    repoPath: resolvedRepo,
    isGitRepo: true,
    branch,
    baseRef: effectiveBase,
    files,
    changes,
    summary,
  };
}
