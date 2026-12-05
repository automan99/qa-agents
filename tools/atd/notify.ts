/** Best-effort Claude Code 会话唤醒（决策与评审共用）。 */
import { spawnSync } from 'node:child_process';

/**
 * 在 `envFlag=1` 且存在会话 socket/token 时投递一条消息。
 * 任何缺失或投递失败都只返回 false，不抛错。
 */
export function notifySession(message: string, envFlag: string): boolean {
  if (process.env[envFlag] !== '1') {
    return false;
  }
  const socketPath = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  const token = process.env.CLAUDE_CODE_MESSAGING_TOKEN;
  if (!socketPath || !token) {
    return false;
  }
  // The payload beyond the auth line is not documented; best effort only.
  const script = `
const net = require('node:net');
const socket = net.connect(process.env.ATD_NOTIFY_SOCKET);
socket.on('error', () => process.exit(1));
socket.write(JSON.stringify({ type: 'auth', token: process.env.ATD_NOTIFY_TOKEN }) + '\\n' + process.env.ATD_NOTIFY_MESSAGE);
socket.end(() => process.exit(0));
`;
  const result = spawnSync(process.execPath, ['-e', script], {
    env: {
      ...process.env,
      ATD_NOTIFY_SOCKET: socketPath,
      ATD_NOTIFY_TOKEN: token,
      ATD_NOTIFY_MESSAGE: message,
    },
    timeout: 1000,
  });
  return result.status === 0;
}
