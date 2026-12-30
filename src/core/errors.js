/**
 * 统一 HTTP 错误：核心层抛出的校验错误带上 status，Node/Worker 入口只暴露安全的用户提示。
 */
export function httpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

const CLIENT_BAD_REQUEST = /不存在|不能为空|最多|太长|私密|不接待|没有放行|用户名需要|只能用|密码至少|密码最多|密码格式|格式不正确|请求格式|JSON 格式|邀请码|自己的房间|请先完成|请从串门|包含不适合发布的内容/;

export function statusForError(err) {
  if (err && Number.isInteger(err.status) && err.status >= 400 && err.status <= 499) {
    return err.status;
  }
  if (err && err.code === 'USERNAME_TAKEN') return 409;
  const message = err && err.message ? String(err.message) : '';
  if (/请求体过大/.test(message)) return 413;
  if (/正在聊天中|正在忙/.test(message)) return 409;
  if (/今天的聊天额度|今天的串门额度/.test(message)) return 429;
  if (/太频繁|频率限制/.test(message)) return 429;
  if (CLIENT_BAD_REQUEST.test(message)) return 400;
  return 500;
}

/** 500 永远只返回通用提示，避免把堆栈、SQL、上游响应等内部信息泄露给客户端。 */
export function publicErrorMessage(err, status = statusForError(err)) {
  if (status >= 500) return '服务器内部错误，请稍后再试';
  const message = err && err.message ? String(err.message) : '请求有误';
  return message.length > 200 ? '请求有误' : message;
}
