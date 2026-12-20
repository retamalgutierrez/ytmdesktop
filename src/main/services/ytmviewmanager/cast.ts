import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { randomUUID } from "node:crypto";
import { connect } from "node:tls";

const receiver = "urn:x-cast:com.google.cast.receiver";
const connection = "urn:x-cast:com.google.cast.tp.connection";
const heartbeat = "urn:x-cast:com.google.cast.tp.heartbeat";
const youtube = "urn:x-cast:com.google.youtube.mdx";
const receiverId = "receiver-0";
const musicApp = "2DB7CC49";
const videoApp = "233637DE";
const maxFrame = 65536;

// Cast V2's CastMessage envelope, with the string payload variant only.
export function frame(from: string, to: string, channel: string, body: object) {
  const data = new BinaryWriter()
    .tag(1, WireType.Varint)
    .uint32(0)
    .tag(2, WireType.LengthDelimited)
    .string(from)
    .tag(3, WireType.LengthDelimited)
    .string(to)
    .tag(4, WireType.LengthDelimited)
    .string(channel)
    .tag(5, WireType.Varint)
    .uint32(0)
    .tag(6, WireType.LengthDelimited)
    .string(JSON.stringify(body))
    .finish();
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, data]);
}

export class CastReader {
  private pending = Buffer.alloc(0);
  *read(data: Buffer) {
    this.pending = Buffer.concat([this.pending, data]);
    while (this.pending.length >= 4) {
      const length = this.pending.readUInt32BE(0);
      if (!length || length > maxFrame)
        throw new Error("Invalid Cast message size");
      if (this.pending.length < length + 4) return;
      const reader = new BinaryReader(this.pending.subarray(4, length + 4));
      this.pending = this.pending.subarray(length + 4);
      const fields: Record<number, string> = {};
      while (reader.pos < reader.len) {
        const [number, type] = reader.tag();
        if (type === WireType.LengthDelimited && [2, 3, 4, 6].includes(number))
          fields[number] = reader.string();
        else reader.skip(type, number);
      }
      if (fields[6])
        yield {
          from: fields[2],
          to: fields[3],
          channel: fields[4],
          body: JSON.parse(fields[6]),
        };
    }
  }
}

function applications(availability: Record<string, string>) {
  return [musicApp, videoApp].filter(
    (app) => availability?.[app] === "APP_AVAILABLE",
  );
}

// Receivers present local, self-signed certificates. Send only Cast protocol
// messages here. No URLs, account credentials or audio cross this socket.
export function startCast(peer: {
  address: string;
  local: string;
  port: number;
}) {
  return new Promise<string>((resolve, reject) => {
    const sender = "sender-" + randomUUID();
    const reader = new CastReader();
    const options = {
      host: peer.address,
      port: peer.port,
      localAddress: peer.local,
      rejectUnauthorized: false,
    };
    const socket = connect(options);
    let pending: string[] = [];
    let app = "",
      transport = "";
    let requestId = 0;
    const send = (to: string, channel: string, body: object) =>
      socket.write(frame(sender, to, channel, body));
    const control = (body: object) =>
      send(receiverId, receiver, { ...body, requestId: ++requestId });
    let poll: ReturnType<typeof setInterval> | undefined;
    let done = false;
    function finish(value?: string) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      clearInterval(poll);
      socket.destroy();
      if (value) resolve(value);
      else reject(new Error("YouTube unavailable on Cast receiver"));
    }
    const timeout = setTimeout(() => finish(), 16500);
    function launch() {
      app = pending.shift() || "";
      if (app) control({ type: "LAUNCH", appId: app });
      else finish();
    }
    socket.on("error", () => finish());
    socket.on("close", () => finish());
    socket.once("secureConnect", () => {
      send(receiverId, connection, { type: "CONNECT" });
      control({ type: "GET_APP_AVAILABILITY", appId: [musicApp, videoApp] });
    });
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const { from, to, channel, body } of reader.read(chunk)) {
          if (done || (to !== sender && to !== "*")) continue;
          if (channel === heartbeat && body.type === "PING")
            send(from, heartbeat, { type: "PONG" });
          if (channel === receiver && from === receiverId) {
            if (body.availability && !app && body.requestId === requestId) {
              pending = applications(body.availability);
              launch();
            } else if (
              body.type === "LAUNCH_ERROR" &&
              body.requestId === requestId
            )
              launch();
            else if (!transport && app && body.type === "RECEIVER_STATUS") {
              const session = body.status?.applications?.find(
                (entry) => entry.appId === app,
              );
              if (!session || typeof session.transportId !== "string") continue;
              transport = session.transportId;
              send(transport, connection, { type: "CONNECT" });
              const ask = () =>
                send(transport, youtube, { type: "getMdxSessionStatus" });
              ask();
              poll = setInterval(ask, 1200);
            }
          }
          if (
            channel === youtube &&
            transport &&
            from === transport &&
            body.type === "mdxSessionStatus"
          ) {
            const id = body.data?.screenId;
            if (typeof id === "string" && id.length > 0 && id.length <= 256)
              finish(id);
          }
        }
      } catch {
        finish();
      }
    });
  });
}
