import multicastDNS from "multicast-dns";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

export type Link = { address: string; netmask: string };
export type Endpoint = { address: string; local: string; port: number };
export type CastDevice = Endpoint & {
  id: string;
  name: string;
  kind: "cast";
  audioOnly: boolean;
};
const service = "_googlecast._tcp.local";
const privateV4 = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/;

export function localLinks() {
  return Object.values(networkInterfaces())
    .flatMap((group) => group ?? [])
    .filter(
      (link) =>
        link.family === "IPv4" &&
        !link.internal &&
        privateV4.test(link.address),
    );
}

export function localPeer(address: string, link: Link) {
  if (!isIPv4(address) || !privateV4.test(address) || address === link.address)
    return false;
  const local = link.address.split(".").map(Number);
  const mask = link.netmask.split(".").map(Number);
  const remote = address.split(".").map(Number);
  return (
    remote.every((octet, i) => ((octet ^ local[i]) & mask[i]) === 0) &&
    !remote.every((octet, i) => (octet & ~mask[i]) === 0) &&
    !remote.every((octet, i) => (octet | mask[i]) === 255)
  );
}

export function validName(name: string | undefined): name is string {
  return (
    !!name &&
    name.length <= 96 &&
    !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(name)
  );
}

export function castRecord(
  lines: string[],
  peer: Endpoint,
): CastDevice | undefined {
  const value = (key: string) =>
    lines.find((line) => line.startsWith(key + "="))?.slice(key.length + 1);
  const raw = value("id");
  const name = value("fn")?.trim();
  const id = raw?.replaceAll("-", "").toLowerCase();
  if (!validName(name) || !id || !/^[a-f0-9]{32}$/.test(id)) return;
  const capabilities = Number(value("ca"));
  return {
    ...peer,
    id: "cast:" + id,
    name,
    kind: "cast",
    audioOnly: !!(capabilities & 4) && !(capabilities & 1),
  };
}

export function findCast(links: Link[]) {
  return new Promise<CastDevice[]>((resolve) => {
    if (!links.length) {
      resolve([]);
      return;
    }
    const mdns = multicastDNS();
    const results = new Map<string, CastDevice>();
    const records = new Map<string, { port?: number; lines?: string[] }>();
    let closed = false;
    const query = () => mdns.query(service, "PTR");
    const repeat = setTimeout(query, 850);
    const timer = setTimeout(finish, 1900);
    function finish() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(repeat);
      mdns.destroy();
      resolve([...results.values()]);
    }
    mdns.on("error", finish);
    mdns.on("response", (packet, peer) => {
      const link = links.find((l) => localPeer(peer.address, l));
      if (!link || closed || peer.port !== 5353) return;
      for (const record of [
        ...(packet.answers ?? []),
        ...(packet.additionals ?? []),
      ]) {
        if (
          !record.name?.toLowerCase().endsWith("." + service) ||
          ("ttl" in record && record.ttl === 0)
        )
          continue;
        const key = peer.address + "|" + record.name.toLowerCase();
        if (records.size >= 80 && !records.has(key)) continue;
        if (!records.has(key)) records.set(key, {});
        const info = records.get(key)!;
        if (record.type === "TXT" && Array.isArray(record.data))
          info.lines = record.data.map((line) => String(line));
        if (record.type === "SRV") info.port = record.data.port;
        // Use the responder itself. Never follow host names supplied in a record.
        if (info.port && info.port >= 1024 && info.lines) {
          const device = castRecord(info.lines, {
            address: peer.address,
            local: link.address,
            port: info.port,
          });
          if (device) results.set(device.id, device);
        }
      }
    });
    query();
  });
}
