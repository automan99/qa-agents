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
  // Claude Code 的 inbox 协议：第一行必须是 auth JSON，之后每一行也必须是
  // JSON 帧，纯文本行会被静默丢弃。用户消息的帧形如：
  //   {"type":"user","message":{"role":"user","content":"..."}}
  const script = `
const net = require('node:net');
const socket = net.connect(process.env.ATD_NOTIFY_SOCKET);
socket.on('error', () => process.exit(1));
const auth = JSON.stringify({ type: 'auth', token: process.env.ATD_NOTIFY_TOKEN });
const frame = JSON.stringify({
  type: 'user',
  message: { role: 'user', content: process.env.ATD_NOTIFY_MESSAGE },
});
socket.write(auth + '\\n' + frame + '\\n');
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
