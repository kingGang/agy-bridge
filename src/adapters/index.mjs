import {
  resolvePeer,
  markMessagePushed,
  formatMessagesForPrompt,
  formatCliCommand,
} from '../store.mjs';
import { tryNativePushForMessage } from '../agentapi.mjs';
import { pushToClaudeSession } from './claude-code.mjs';

/**
 * Route message delivery according to the target peer's agentType.
 */
export async function deliverMessageByAdapter(
  message,
  { explicitConversationId, targetPeer, wakeClaude = false, alreadySynced = false } = {}
) {
  const resolvedPeer = targetPeer || resolvePeer(message.toResolvedPeerId || message.to);
  const agentType = resolvedPeer?.agentType || null;

  if (agentType === 'claude-code') {
    const sessionId = explicitConversationId || resolvedPeer?.sessionId || resolvedPeer?.conversationId || null;
    const shouldWake = Boolean(wakeClaude || process.env.AGY_BRIDGE_CLAUDE_PUSH === '1');
    if (shouldWake && sessionId) {
      const pushRes = pushToClaudeSession({
        sessionId,
        repoPath: resolvedPeer?.repoPath || undefined,
        content: formatMessagesForPrompt([message]),
      });
      if (pushRes.pushed) {
        const updatedMsg = markMessagePushed(message.id, { conversationId: sessionId });
        return {
          pushed: true,
          deliveryMode: 'claude_resume_push',
          targetAgentType: 'claude-code',
          targetSessionId: sessionId,
          targetConversationId: sessionId,
          message: updatedMsg,
          output: pushRes.output,
        };
      }
      return {
        pushed: false,
        deliveryMode: 'claude_hook_inbox',
        targetAgentType: 'claude-code',
        targetSessionId: sessionId,
        error: pushRes.error,
      };
    }
    return {
      pushed: false,
      deliveryMode: 'claude_hook_inbox',
      targetAgentType: 'claude-code',
      targetSessionId: sessionId,
      wakeCommand: sessionId ? formatCliCommand(`push --id ${message.id} --wake-claude`) : undefined,
      reason: 'Target is a Claude Code peer; message queued for Claude hook injection (or pass --wake-claude to resume actively).',
    };
  }

  if (agentType === 'cursor' || agentType === 'codex' || agentType === 'copilot' || agentType === 'mcp') {
    return {
      pushed: false,
      deliveryMode: 'mcp_inbox',
      targetAgentType: agentType,
      reason: `Target is a ${agentType} peer; message queued in shared MCP inbox.`,
    };
  }

  const agyResult = await tryNativePushForMessage(message, {
    explicitConversationId,
    targetPeer: resolvedPeer,
    alreadySynced,
  });
  return {
    ...agyResult,
    targetAgentType: agentType || (agyResult.targetConversationId ? 'agy' : 'unknown'),
  };
}
