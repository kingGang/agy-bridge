import { handleClaudeHookPayload } from './adapters/claude-code.mjs';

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
  const result = handleClaudeHookPayload(payload);
  process.stdout.write(JSON.stringify(result));
}

main()
  .catch(() => {
    process.stdout.write('{}');
  })
  .finally(() => {
    process.exit(0);
  });
