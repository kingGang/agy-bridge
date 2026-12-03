import { registerPeer, getInbox, formatMessagesForPrompt } from './store.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

async function main() {
  const raw = await readStdin();
  const payload = raw.trim() ? JSON.parse(raw) : {};
  const repoPath =
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    payload.cwd ||
    '';
  const conversationId = payload.conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID || undefined;

  const peer = registerPeer({
    repoPath: repoPath || undefined,
    conversationId,
    agentType: 'agy',
  });

  const { messages } = getInbox({
    peer: peer.peerId,
    status: 'pending',
    markDelivered: true,
  });

  if (messages.length > 0) {
    const text = formatMessagesForPrompt(messages);
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: text,
            },
          },
        ],
      })
    );
  } else {
    process.stdout.write('{}');
  }
}

main()
  .catch(() => {
    process.stdout.write('{}');
  })
  .finally(() => {
    process.exit(0);
  });
