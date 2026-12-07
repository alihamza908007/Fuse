export function isSameOriginMutation(request: Request): boolean {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin) {
    try { return new URL(origin).origin === requestUrl.origin; }
    catch { return false; }
  }
  return request.headers.get("host") === requestUrl.host;
}
