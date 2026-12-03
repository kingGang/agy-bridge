import { execFileSync } from 'node:child_process';
import { registerPeer, getInbox, formatMessagesForPrompt } from '../store.mjs';

/**
 * Resolve the Claude Code CLI executable path.
 */
export function resolveClaudeExe() {
  return process.env.AGY_BRIDGE_CLAUDE_EXE || 'claude';
}

/**
 * Handle Claude Code SessionStart / UserPromptSubmit hook stdin JSON and return hook output.
 */
export function handleClaudeHookPayload(payload = {}) {
  const repoPath = payload.cwd || payload.workspace_dir || undefined;
  const sessionId = payload.session_id || undefined;
  const hookEventName = payload.hook_event_name || 'UserPromptSubmit';

  const peer = registerPeer({
    repoPath,
    sessionId,
    agentType: 'claude-code',
  });

  const { messages } = getInbox({
    peer: peer.peerId,
    status: 'pending',
    markDelivered: true,
  });

  if (messages.length > 0) {
    return {
      hookSpecificOutput: {
        hookEventName,
        additionalContext: formatMessagesForPrompt(messages),
      },
    };
  }
  return {};
}

/**
 * Opt-in active push to a Claude Code session via `claude -r <sessionId> -p <content>`.
 */
export function pushToClaudeSession({ sessionId, repoPath, content } = {}) {
  if (!sessionId || !String(sessionId).trim()) {
    return {
      pushed: false,
      sessionId: null,
      error: 'Target Claude Code sessionId is missing.',
    };
  }

  const exe = resolveClaudeExe();
  const args = ['-r', String(sessionId).trim(), '-p', String(content ?? '')];
  const opts = {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    cwd: repoPath || process.cwd(),
  };

  try {
    const output =
      exe.endsWith('.mjs') || exe.endsWith('.js')
        ? execFileSync(process.execPath, [exe, ...args], opts)
        : execFileSync(exe, args, opts);
    return {
      pushed: true,
      sessionId: String(sessionId).trim(),
      output: String(output || '').trim(),
    };
  } catch (err) {
    return {
      pushed: false,
      sessionId: String(sessionId).trim(),
      error: err?.stderr ? String(err.stderr).trim() : err?.message || String(err),
    };
  }
}
