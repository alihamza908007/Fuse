import ipaddr from "ipaddr.js";

export type IpAction = "allow" | "private" | "block";

export interface IpClassification {
  action: IpAction;
  reason: string;
}

function v4Action(octets: number[]): IpClassification {
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  const c = octets[2] ?? 0;
  const d = octets[3] ?? 0;
  if (octets.some((part) => part < 0 || part > 255)) return { action: "block", reason: "invalid IPv4 address" };
  // Always-block destinations. Metadata checks come before the wider private ranges.
  if (a === 169 && b === 254) return { action: "block", reason: "link-local or cloud metadata address" };
  if (a === 100 && b === 100 && c === 100 && d === 200) return { action: "block", reason: "cloud metadata address" };
  if (a === 192 && b === 0 && c === 0 && d === 192) return { action: "block", reason: "cloud metadata address" };
  if (a === 0) return { action: "block", reason: "unspecified address" };
  if (a === 127) return { action: "private", reason: "loopback address" };
  if (a === 10) return { action: "private", reason: "private network address" };
  if (a === 172 && b >= 16 && b <= 31) return { action: "private", reason: "private network address" };
  if (a === 192 && b === 168) return { action: "private", reason: "private network address" };
  if (a === 100 && b >= 64 && b <= 127) return { action: "private", reason: "carrier-grade NAT address" };
  if (a === 192 && b === 0 && c === 0) return { action: "block", reason: "IETF protocol assignment" };
  if (a === 192 && b === 0 && c === 2) return { action: "block", reason: "documentation address" };
  if (a === 198 && b === 51 && c === 100) return { action: "block", reason: "documentation address" };
  if (a === 203 && b === 0 && c === 113) return { action: "block", reason: "documentation address" };
  if (a === 198 && (b === 18 || b === 19)) return { action: "block", reason: "benchmarking address" };
  if (a === 192 && b === 88 && c === 99) return { action: "block", reason: "6to4 relay anycast" };
  if (a >= 224 && a <= 239) return { action: "block", reason: "multicast address" };
  if (a === 255 && b === 255 && c === 255 && d === 255) return { action: "block", reason: "broadcast address" };
  if (a >= 240) return { action: "block", reason: "reserved address" };
  return { action: "allow", reason: "global unicast address" };
}

function inPrefix(bytes: number[], prefix: number[], bits: number): boolean {
  let remaining = bits;
  for (let index = 0; index < bytes.length && remaining > 0; index += 1) {
    const take = Math.min(8, remaining);
    const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff;
    if (((bytes[index] ?? 0) & mask) !== ((prefix[index] ?? 0) & mask)) return false;
    remaining -= take;
  }
  return true;
}

function isZero(bytes: number[]): boolean {
  return bytes.every((value) => value === 0);
}

/**
 * Comprehensive central IP policy. Private-but-allowed families are returned
 * as "private" and require allowPrivateNetwork; link-local, metadata,
 * unspecified, multicast, documentation, benchmarking and transition ranges
 * are always "block" and can never be acknowledged away.
 */
export function classifyIp(address: string): IpClassification {
  const trimmed = address.trim().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(trimmed);
  } catch {
    return { action: "block", reason: "unparseable IP address" };
  }

  if (parsed.kind() === "ipv4") {
    return v4Action((parsed as ipaddr.IPv4).octets);
  }

  const v6 = parsed as ipaddr.IPv6;
  // Normalise IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) forms first.
  if (v6.isIPv4MappedAddress()) {
    return v4Action(v6.toIPv4Address().octets);
  }
  const bytes = v6.toByteArray();
  const first96Zero = isZero(bytes.slice(0, 12));
  if (first96Zero && !isZero(bytes)) {
    // ::1 is loopback; other ::/96 addresses are IPv4-compatible.
    if (bytes[12] === 0 && bytes[13] === 0 && bytes[14] === 0 && bytes[15] === 1) {
      return { action: "private", reason: "loopback address" };
    }
    return v4Action(bytes.slice(12, 16));
  }

  if (isZero(bytes)) return { action: "block", reason: "unspecified address" };
  if (inPrefix(bytes, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01], 128)) {
    return { action: "private", reason: "loopback address" };
  }
  // Cloud metadata endpoints (AWS IPv6 IMDS and Alibaba) are always blocked, even inside ULA.
  if (inPrefix(bytes, [0xfd, 0x00, 0x0e, 0xc2, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x54], 128)) {
    return { action: "block", reason: "cloud metadata address" };
  }
  if (inPrefix(bytes, [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 10)) {
    return { action: "block", reason: "link-local address" };
  }
  if (inPrefix(bytes, [0xfc, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 7)) {
    return { action: "private", reason: "unique local address" };
  }
  // Transition/tunnel forms are always blocked rather than mistaken for public IPv6.
  if (inPrefix(bytes, [0x20, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 32)) {
    return { action: "block", reason: "Teredo transition address" };
  }
  if (inPrefix(bytes, [0x20, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 16)) {
    return { action: "block", reason: "6to4 transition address" };
  }
  if (inPrefix(bytes, [0x00, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 96) ||
      inPrefix(bytes, [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 48)) {
    return { action: "block", reason: "NAT64 transition address" };
  }
  if (inPrefix(bytes, [0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 8)) {
    return { action: "block", reason: "multicast address" };
  }
  if (inPrefix(bytes, [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 32)) {
    return { action: "block", reason: "documentation address" };
  }
  if (inPrefix(bytes, [0x20, 0x01, 0x00, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 48)) {
    return { action: "block", reason: "benchmarking address" };
  }
  if (inPrefix(bytes, [0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 64)) {
    return { action: "block", reason: "discard address" };
  }
  // Global unicast is 2000::/3; everything outside it is reserved/special-purpose.
  if (inPrefix(bytes, [0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3)) {
    return { action: "allow", reason: "global unicast address" };
  }
  return { action: "block", reason: "reserved or special-purpose address" };
}

export function isBlockedIp(address: string, allowPrivateNetwork: boolean): IpClassification {
  const result = classifyIp(address);
  if (result.action === "block") return result;
  if (result.action === "private" && !allowPrivateNetwork) {
    return { action: "block", reason: `${result.reason} requires private network acknowledgement` };
  }
  return result;
}
