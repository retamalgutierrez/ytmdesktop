import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { request } from "node:http";
import { startCast } from "./cast";
import {
  findCast,
  localLinks,
  localPeer,
  validName,
  type Link,
  type Endpoint,
  type CastDevice,
} from "./discovery";

const target = "urn:dial-multiscreen-org:service:dial:1";
const search = Buffer.from(
  [
    "M-SEARCH * HTTP/1.1",
    "HOST: 239.255.255.250:1900",
    'MAN: "ssdp:discover"',
    "MX: 1",
    "ST: " + target,
    "",
    "",
  ].join("\r\n"),
);
type Descriptor = Endpoint & { path: string; id: string };
type DialDevice = Descriptor & {
  kind: "dial";
  name: string;
  appPort: number;
  audioOnly: boolean;
};
type Device = DialDevice | CastDevice;
type Choice = Pick<Device, "name" | "id" | "kind" | "audioOnly">;

// Never follow a redirect, a proxy, or a hostname supplied by a LAN peer.
function endpoint(url: string | undefined, address: string) {
  const match = /^http:\/\/([\d.]+):(\d{1,5})(\/[a-zA-Z0-9_./-]*)$/.exec(
    url ?? "",
  );
  if (
    !match ||
    match[1] !== address ||
    +match[2] < 1024 ||
    +match[2] > 65535 ||
    match[3].includes("..")
  )
    return;
  return { port: +match[2], path: match[3] };
}

export function dialResponse(
  packet: string,
  source: string,
  link: Link,
): Descriptor | undefined {
  if (
    packet.length > 4096 ||
    !localPeer(source, link) ||
    !/^HTTP\/1\.[01] 200 /i.test(packet)
  )
    return;
  const lines = packet.split("\r\n");
  const header = (name: string) =>
    lines
      .find((line) => line.toLowerCase().startsWith(name + ":"))
      ?.slice(name.length + 1)
      .trim();
  const location = endpoint(header("location"), source);
  if (
    header("st") !== target ||
    !location ||
    !/^\/(?:[\w/-]+\.xml)?$/i.test(location.path)
  )
    return;
  const [uuid, st] = header("usn")?.split("::") ?? [];
  if (
    st === target &&
    /^uuid:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid)
  ) {
    return {
      ...location,
      address: source,
      local: link.address,
      id: uuid.slice(5),
    };
  }
}

function tag(xml: string, key: string) {
  return new RegExp("<" + key + ">([^<>]+)</" + key + ">", "i")
    .exec(xml)?.[1]
    ?.trim()
    .replaceAll("&amp;", "&");
}

export function receiverName(xml: string, id: string) {
  if (tag(xml, "UDN")?.toLowerCase() !== "uuid:" + id.toLowerCase()) return;
  const name = tag(xml, "friendlyName");
  if (validName(name)) return name;
}

function dialHttp(peer: Endpoint, path: string, body?: string) {
  return new Promise<{ xml: string; appUrl?: string }>((resolve, reject) => {
    const req = request(
      {
        hostname: peer.address,
        port: peer.port,
        localAddress: peer.local,
        agent: false,
        method: body ? "POST" : "GET",
        path,
        signal: AbortSignal.timeout(body ? 4500 : 2100),
        headers: {
          Origin: "https://music.youtube.com",
          ...(body
            ? {
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Length": Buffer.byteLength(body),
              }
            : {}),
        },
      },
      (res) => {
        res.on("error", reject);
        if (!(body ? [200, 201, 202] : [200]).includes(res.statusCode ?? 0)) {
          res.destroy();
          reject(new Error("DIAL unavailable"));
          return;
        }
        let xml = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          xml += chunk;
          if (xml.length > 32768)
            res.destroy(new Error("DIAL response too large"));
        });
        res.on("end", () => {
          const app = res.headers["application-url"];
          resolve({ xml, appUrl: typeof app === "string" ? app : undefined });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

async function describe(peer: Descriptor): Promise<DialDevice | undefined> {
  const { xml, appUrl } = await dialHttp(peer, peer.path);
  const name = receiverName(xml, peer.id);
  const app = endpoint(appUrl, peer.address);
  if (!name || !app || !/^\/apps\/?$/.test(app.path)) return;
  const service = await dialHttp({ ...peer, port: app.port }, "/apps/YouTube");
  if (
    tag(service.xml, "name") !== "YouTube" ||
    tag(service.xml, "state") === "installable"
  )
    return;
  return {
    ...peer,
    name,
    kind: "dial",
    appPort: app.port,
    audioOnly: tag(xml, "manufacturer") === "ytcast-lite",
  };
}

function probe(link: Link) {
  return new Promise<DialDevice[]>((resolve) => {
    const socket = createSocket("udp4");
    const pending = new Map<string, Promise<DialDevice | undefined>>();
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(repeat);
      socket.close();
      void Promise.all(pending.values()).then((list) =>
        resolve(list.filter((d): d is DialDevice => !!d)),
      );
    };
    const timer = setTimeout(finish, 1900);
    const send = () => socket.send(search, 1900, "239.255.255.250");
    let repeat: ReturnType<typeof setTimeout>;
    socket.on("error", finish);
    socket.on("message", (data, peer) => {
      const descriptor = dialResponse(data.toString(), peer.address, link);
      if (!descriptor || pending.has(peer.address) || pending.size >= 16)
        return;
      pending.set(
        peer.address,
        describe(descriptor).catch(() => undefined),
      );
    });
    socket.bind(0, link.address, () => {
      if (closed) return;
      try {
        socket.setMulticastInterface(link.address);
        socket.setMulticastTTL(1);
        send();
        repeat = setTimeout(send, 850);
      } catch {
        finish();
      }
    });
  });
}

export function uniqueDevices(cast: CastDevice[], dial: DialDevice[]) {
  const devices = new Map<string, Device>();
  for (const peer of cast) devices.set(peer.id, peer);
  for (const peer of dial) {
    if (
      !cast.some(
        (other) => other.address === peer.address && other.name === peer.name,
      )
    )
      devices.set(peer.id, peer);
  }
  return devices;
}

export class DialDevices {
  private devices = new Map<string, Device>();
  private validUntil = 0;
  private searching?: Promise<Choice[]>;
  private async discover() {
    const links = localLinks();
    const [cast, dial] = await Promise.all([
      findCast(links),
      Promise.all(links.map(probe)),
    ]);
    this.devices = uniqueDevices(cast, dial.flat());
    this.validUntil = Date.now() + 60000;
    return Array.from(
      this.devices.values(),
      ({ id, name, kind, audioOnly }) => ({ id, name, kind, audioOnly }),
    ).sort((a, b) => a.name.localeCompare(b.name));
  }
  scan() {
    return (this.searching ??= this.discover().finally(() => {
      this.searching = undefined;
    }));
  }
  async launch(id: string) {
    const peer = this.devices.get(id);
    if (
      !peer ||
      Date.now() > this.validUntil ||
      !localLinks().some(
        (l) => l.address === peer.local && localPeer(peer.address, l),
      )
    )
      throw new Error("Receiver changed");
    if (peer.kind === "cast") {
      const screenId = await startCast(peer);
      return { screenId, id: peer.id.slice(5), name: peer.name };
    }
    const checked = await describe(peer);
    if (
      !checked ||
      checked.name !== peer.name ||
      checked.appPort !== peer.appPort
    )
      throw new Error("Receiver changed");
    const code = randomUUID();
    const body = new URLSearchParams({
      pairingCode: code,
      theme: "m",
    }).toString();
    await dialHttp({ ...peer, port: peer.appPort }, "/apps/YouTube", body);
    return { code, id, name: peer.name };
  }
}
