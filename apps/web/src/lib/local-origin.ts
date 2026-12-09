export function isSameOriginMutation(request: Request): boolean {
  const requestUrl = new URL(request.url);
  const host = request.headers.get("host") ?? requestUrl.host;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim();
  const protocol = forwardedProto ? `${forwardedProto.replace(/:$/, "")}:` : requestUrl.protocol;
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(`${protocol}//${host}`).origin;
  } catch {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      return origin === parsedOrigin.origin && parsedOrigin.origin === expectedOrigin;
    }
    catch { return false; }
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  return fetchSite ? fetchSite === "same-origin" : host === requestUrl.host;
}
