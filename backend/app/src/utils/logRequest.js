// Request query strings may contain booking access codes; omit them entirely.
export function logRequest(request) {
  return { method: request.method, url: String(request.url || '').split('?')[0], remoteAddress: request.socket?.remoteAddress };
}
