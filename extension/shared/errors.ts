/** UI-safe failures. Do not leak prompts, URLs, account tokens or raw HTTP bodies. */
export class Fault extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'Fault';
    this.code = code;
  }
}

export function fail(code: string, text: string): never {
  throw new Fault(code, text);
}

export type Issue = { code: string; message: string };

export function publicIssue(error: unknown): Issue {
  if (error instanceof Fault) return { code: error.code, message: error.message };
  if (error instanceof Error && error.name === 'AbortError')
    return { code: 'stopped', message: '已停止' };
  if (error instanceof Error && error.name === 'TimeoutError')
    return { code: 'timeout', message: '这次等得有点久，已停止请求。请检查网络后重试。' };
  return { code: 'unexpected', message: '这一步没完成。请检查连接后再试。' };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readString(value: unknown, max = 512): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}
