const technicalDetail = /(?:[<>]|\r|\n|\b(?:error|exception|stack|sqlite\w*|sqlstate|sql|node|errno|econn\w*|enotfound|typeerror|referenceerror|http\w*|undefined|null)\b|(?:^|[\s：:（(])(?:\/[^\s]+|[A-Za-z]:\\))/i

export function requestMessage(value: unknown, fallback = '请求失败，请稍后重试。'): string {
  const message = typeof value === 'string' ? value.trim() : ''
  return message.length <= 160 && /[\u3400-\u9fff]/.test(message) && !technicalDetail.test(message) ? message : fallback
}

export function errorMessage(cause: unknown, fallback?: string): string {
  const message = cause instanceof Error && !(cause instanceof TypeError || cause instanceof SyntaxError)
    ? cause.message
    : undefined
  return requestMessage(message, fallback)
}
