const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const { EventEmitter } = require("node:events");
const tls = require("node:tls");

// Load the same TS modules that Forge bundles, without starting Electron.
require.extensions[".ts"] = (module, filename) => {
  const compilerOptions = {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  };
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions })
      .outputText,
    filename,
  );
};
const {
  DialDevices,
  dialResponse,
  receiverName,
  uniqueDevices,
} = require("../src/main/services/ytmviewmanager/dial.ts");
const {
  castRecord,
  localPeer,
} = require("../src/main/services/ytmviewmanager/discovery.ts");
const {
  frame,
  CastReader,
  startCast,
} = require("../src/main/services/ytmviewmanager/cast.ts");
const { dial } = require("../src/renderer/ytmview/scripts/dial.ts");
const hook = require("../src/renderer/ytmview/scripts/ytmhook.ts").default;
const link = { address: "10.0.0.2", netmask: "255.255.255.0" };
const address = "10.0.0.55";
const uuid = "11111111-2222-3333-4444-555555555555";
const st = "urn:dial-multiscreen-org:service:dial:1";
const location = "http://" + address + ":1818/";
const ssdp = [
  "HTTP/1.1 200 OK",
  "Location: " + location,
  "ST: " + st,
  "USN: uuid:" + uuid + "::" + st,
  "",
  "",
].join("\r\n");

test("DIAL accepts TVs and speakers, keeping HTTP requests on the responding LAN peer", () => {
  assert.equal(dialResponse(ssdp, address, link).port, 1818);
  assert.equal(
    dialResponse(
      ssdp.replace(":1818/", ":8008/ssdp/device-desc.xml"),
      address,
      link,
    ).id,
    uuid,
  );
  for (const bad of [
    "http://10.0.0.25:1818/",
    "http://example.com:8008/",
    "http://" + address + ":80/",
    "http://" + address + ":8008/../admin.xml",
  ]) {
    assert.equal(
      dialResponse(ssdp.replace(location, bad), address, link),
      undefined,
    );
  }
  for (const ip of [
    link.address,
    "10.0.0.255",
    "10.0.0.0",
    "127.0.0.1",
    "10.0.1.1",
  ])
    assert.equal(localPeer(ip, link), false);
  const xml =
    "<friendlyName>Kitchen &amp; Hall</friendlyName><UDN>uuid:" +
    uuid +
    "</UDN>";
  assert.equal(receiverName(xml, uuid), "Kitchen & Hall");
  assert.equal(receiverName(xml, "bad-id"), undefined);
});
test("discovery merges dual advertisements and preserves audio-only devices and groups", () => {
  const cast = castRecord(["fn=Kitchen", "ca=5", "id=" + uuid], {
    address,
    port: 8009,
  });
  assert.equal(cast.audioOnly, false);
  const group = castRecord(["fn=Music", "ca=4", "id=" + "a".repeat(32)], {
    address,
    port: 32123,
  });
  assert.equal(group.audioOnly, true);
  assert.equal(
    uniqueDevices([cast, group], [{ address, id: uuid, name: "Kitchen" }]).size,
    2,
  );
  assert.equal(castRecord(["fn=No ID"], { address }), undefined);
});
test("only recently discovered receivers can be launched", async () => {
  const devices = new DialDevices();
  await assert.rejects(devices.launch("arbitrary"), /changed/);
  devices.devices.set(uuid, { id: uuid, address });
  await assert.rejects(devices.launch(uuid), /changed/);
});
test("Cast V2 handles fragmented and batched frames with a bounded decoder", () => {
  const reader = new CastReader();
  const one = frame("receiver-0", "*", "channel", { type: "PING" });
  assert.deepEqual([...reader.read(one.subarray(0, 5))], []);
  const messages = [...reader.read(Buffer.concat([one.subarray(5), one]))];
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0].body, { type: "PING" });
  assert.throws(() => [...reader.read(Buffer.from([1, 0, 0, 0]))], /size/);
});
test("a native Cast receiver offers Music, responds to MDX and supplies the screen ID", async (t) => {
  const socket = new EventEmitter();
  const decoder = new CastReader();
  socket.destroy = () => socket.emit("close");
  const launches = [];
  socket.write = (data) => {
    const [{ to, from, channel, body }] = [...decoder.read(data)];
    const reply = (message) =>
      queueMicrotask(() =>
        socket.emit("data", frame(to, from, channel, message)),
      );
    if (body.type === "GET_APP_AVAILABILITY")
      reply({
        requestId: body.requestId,
        availability: {
          "2DB7CC49": "APP_AVAILABLE",
          "233637DE": "APP_AVAILABLE",
        },
      });
    if (body.type === "LAUNCH") {
      launches.push(body.appId);
      reply({
        type: "RECEIVER_STATUS",
        status: { applications: [{ appId: body.appId, transportId: "music" }] },
      });
    }
    if (body.type === "getMdxSessionStatus")
      reply({ type: "mdxSessionStatus", data: { screenId: "example-screen" } });
  };
  t.mock.method(tls, "connect", () => {
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  assert.equal(await startCast({ address, port: 8009 }), "example-screen");
  assert.deepEqual(launches, ["2DB7CC49"]);
});

function musicPage(t) {
  const messages = [];
  const bus = { publish: (...args) => messages.push(args) };
  const remote = {
    screenService_: {
      $_gsppc: (_code, id, name, _short, ok) => ok({ id, name }),
    },
  };
  const items = Array.from({ length: 150 }, (_, i) => ({
    playlistPanelVideoRenderer: { videoId: "song-" + i, selected: i === 104 },
  }));
  hook._ytmStateStore = {
    store: { getState: () => ({ queue: { items }, player: {} }) },
  };
  hook._ytmPlayerController = {
    playerApi: {
      getPlayerResponse: () => ({ videoDetails: { videoId: "song-104" } }),
      getCurrentTime: () => 35,
      getPlaylistId: () => "album",
    },
  };
  global.window = { yt: { mdx: { remote } }, ytPubsubPubsubInstance: bus };
  t.after(() => {
    delete global.window;
  });
  return { messages, remote };
}

test("DIAL hands off the selected song and queue position, then stops before detaching", async (t) => {
  const { messages, remote } = musicPage(t);
  await dial.connect({ id: uuid, name: "Kitchen", code: "example" });
  const queue = remote.connectData_;
  assert.equal(queue.videoIds[queue.index], queue.videoId);
  assert.equal(queue.currentTime, 35);
  assert.ok(queue.videoIds.length <= 100);
  assert.equal(messages[0][1].name, "Kitchen");
  remote.connection_ = {
    getProxyState: () => 1,
    sendMessageWithUserAction_: (cmd) => messages.push([cmd]),
  };
  await dial.disconnect();
  assert.deepEqual(messages.slice(1), [
    ["stopVideo"],
    ["yt-remote-cast2-session-change", null],
  ]);
});
test("Cast pairs through Music and rejects a different screen", async (t) => {
  const { messages } = musicPage(t);
  let screenId = "wrong";
  t.mock.method(global, "fetch", async (url) => {
    assert.equal(url, "/api/lounge/pairing/get_lounge_token_batch");
    return {
      ok: true,
      json: async () => ({ screens: [{ screenId, loungeToken: "test-only" }] }),
    };
  });
  const entry = { name: "Living room", screenId: "example-screen", id: uuid };
  await assert.rejects(dial.connect(entry), /Pairing failed/);
  assert.equal(messages.length, 0);
  screenId = entry.screenId;
  await dial.connect(entry);
  assert.equal(messages[0][1].id, screenId);
});

const { CastVolume } = require("../src/renderer/ytmview/cast-volume.ts");

test("volume follows the receiver and rejects invalid levels or another session", (t) => {
  const { remote, messages } = musicPage(t);
  let level = 48;
  const connection = {
    getProxyState: () => 1,
    getPlayerContextData: () => ({ volume: level, muted: false }),
    sendMessageWithUserAction_: (cmd, data) => messages.push([cmd, data]),
  };
  assert.equal(dial.volume("read"), null);
  remote.connection_ = connection;
  const value = dial.volume("refresh");
  assert.equal(value.level, 48);
  assert.deepEqual(messages, [["getVolume", {}]]);
  level = 37;
  assert.equal(dial.volume("read").level, 37);
  for (const bad of [-1, 101, 3.2, NaN, "7"])
    assert.equal(dial.volume("set", { ...value, level: bad }), null);
  for (const amount of [0, 100])
    dial.volume("set", { ...value, level: amount });
  dial.volume("set", { ...value, muted: true });
  assert.deepEqual(messages.slice(1), [
    ["setVolume", { volume: 0, muted: false }],
    ["setVolume", { volume: 100, muted: false }],
    ["setVolume", { volume: 48, muted: true }],
  ]);
  remote.connection_ = { ...connection };
  assert.equal(dial.volume("set", value), null);
  assert.equal(messages.length, 4);
  level = -1;
  assert.equal(dial.volume("read"), null);
});

test("dragging writes immediately, keeps the final level and ignores delayed reports", async () => {
  const commands = [];
  let view;
  const state = { session: 1, level: 27, muted: false };
  const control = new CastVolume(
    async (action, change) => {
      if (action === "set") commands.push(change);
      return state;
    },
    (v) => (view = v),
  );
  await control.read(true);
  for (let n = 20; n <= 60; n++) control.change(n);
  assert.equal(view.level, 60);
  assert.deepEqual(
    commands.map((c) => c.level),
    [20],
  );
  control.flush();
  await control.read();
  assert.equal(view.level, 60);
  assert.deepEqual(
    commands.map((c) => c.level),
    [20, 60],
  );
  control.change();
  assert.deepEqual(commands.at(-1), { ...state, level: 60, muted: true });
  control.change();
  assert.deepEqual(commands.at(-1), { ...state, level: 60, muted: false });
  control.change(40);
  control.reset();
  control.flush();
  assert.equal(commands.length, 4);
  assert.equal(view, null);
});

test("external changes refresh the menu without writing a volume or reviving a closed session", async () => {
  const levels = [
    { level: 0, muted: false, session: 1 },
    { level: 38, muted: true, session: 1 },
  ];
  const calls = [];
  let current;
  let finish;
  const control = new CastVolume(
    (action) => {
      calls.push(action);
      return levels.length
        ? Promise.resolve(levels.shift())
        : new Promise((resolve) => (finish = resolve));
    },
    (state) => (current = state),
  );
  await control.read(true);
  assert.equal(current.level, 0);
  await control.read();
  assert.equal(current.level, 38);
  assert.equal(current.muted, true);
  const pending = control.read();
  control.reset();
  finish({ level: 10, muted: false, session: 1 });
  await pending;
  assert.equal(current, null);
  assert.deepEqual(calls, ["refresh", "read", "read"]);
});
