export function requestErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message.trim() : ''
  const technical = /(?:[<>]|\r|\n|\b(?:error|exception|stack|sqlite\w*|sqlstate|sql|node|errno|econn\w*|enotfound|typeerror|referenceerror|http\w*|undefined|null)\b|(?:^|[\s：:（(])(?:\/[^\s]+|[A-Za-z]:\\))/i
  return message.length <= 160 && /[\u3400-\u9fff]/.test(message) && !technical.test(message) ? message : fallback
}
