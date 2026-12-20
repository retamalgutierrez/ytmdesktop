import ytmhook from "./ytmhook";

type Receiver = { name: string; id: string; code?: string; screenId?: string };

function client() {
  const site = window as any;
  const remote = site.yt?.mdx?.remote;
  const screens = remote?.screenService_;
  const bus = site.ytPubsubPubsubInstance;
  if (!screens?.$_gsppc || !bus?.publish) throw new Error("MDX unavailable");
  return { remote, screens, bus };
}

function currentQueue() {
  const store = ytmhook.ytmStateStore.store.getState();
  const api = ytmhook.ytmPlayerController.playerApi;
  if (!api) return null;
  const videoId = api.getPlayerResponse()?.videoDetails?.videoId;
  if (!videoId || store.player?.adPlaying) return null;
  const tracks = (store.queue?.items ?? [])
    .map(
      (item) =>
        item.playlistPanelVideoRenderer ??
        item.playlistPanelVideoWrapperRenderer?.primaryRenderer
          ?.playlistPanelVideoRenderer,
    )
    .filter((item) => item?.videoId);
  let index = tracks.findIndex(
    (item) => item.selected && item.videoId === videoId,
  );
  if (index < 0) index = tracks.findIndex((item) => item.videoId === videoId);
  const first = Math.max(0, index - 10);
  const endpoint = tracks[index]?.navigationEndpoint;
  return {
    videoId,
    videoIds:
      index < 0
        ? [videoId]
        : tracks.slice(first, first + 100).map((item) => item.videoId),
    index: Math.max(0, index - first),
    currentTime: api.getCurrentTime() || 0,
    listId: api.getPlaylistId() || undefined,
    playerParams: endpoint?.watchEndpoint?.playerParams,
    clickTrackingParams: endpoint?.clickTrackingParams,
  };
}

// A Cast receiver returns a screen ID rather than a DIAL pairing code.
// Keep the short-lived screen session in the Music page, never in the app store.
async function castScreen({ id, name, screenId }: Receiver) {
  if (!screenId) throw new Error("Missing receiver");
  const response = await fetch("/api/lounge/pairing/get_lounge_token_batch", {
    method: "POST",
    body: new URLSearchParams({ screen_ids: screenId }),
    signal: AbortSignal.timeout(5000),
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Pairing failed");
  const data = await response.json();
  const screen = data?.screens?.find((entry) => entry?.screenId === screenId);
  if (!screen?.loungeToken) throw new Error("Pairing failed");
  return {
    id: screenId,
    uuid: id,
    name,
    idType: "normal",
    secret: "",
    token: screen.loungeToken,
  };
}

let selectedName = "";
let nextSession = 0;
const volumeSessions = new WeakMap<object, number>();

export type SpeakerVolume = { session: number; level: number; muted: boolean };

export const dial = {
  // Use the receiver's MDX channel only. playerApi.setVolume would also
  // change local playback if the connection disappeared during a drag.
  volume(action: "read" | "refresh" | "set", change?: SpeakerVolume) {
    const connection = (window as any).yt?.mdx?.remote?.connection_;
    if (
      connection?.getProxyState?.() !== 1 ||
      typeof connection.sendMessageWithUserAction_ !== "function"
    )
      return null;
    if (!volumeSessions.has(connection))
      volumeSessions.set(connection, ++nextSession);
    const volumeSession = volumeSessions.get(connection)!;
    const send = (name: string, args: object) =>
      connection.sendMessageWithUserAction_(name, args);
    if (action === "refresh") send("getVolume", {});
    const context = connection.getPlayerContextData?.();
    const level = context?.volume;
    if (!Number.isInteger(level) || level < 0 || level > 100) return null;
    if (action === "set") {
      if (
        !change ||
        change.session !== volumeSession ||
        !Number.isInteger(change.level) ||
        change.level < 0 ||
        change.level > 100 ||
        typeof change.muted !== "boolean"
      )
        return null;
      send("setVolume", { volume: change.level, muted: change.muted });
    }
    return { session: volumeSession, level, muted: context.muted === true };
  },
  status() {
    const state =
      ytmhook.ytmStateStore.store.getState().castStatus?.castConnectionData;
    const connection = (window as any).yt?.mdx?.remote?.connection_;
    const connecting =
      state?.castConnectionState === "CONNECTED" &&
      connection?.getProxyState?.() === 0;
    return {
      state: connecting
        ? "CONNECTING"
        : (state?.castConnectionState ?? "DISCONNECTED"),
      name: state?.castReceiverName || selectedName,
    };
  },
  async connect(receiver: Receiver) {
    const { remote, screens, bus } = client();
    if (remote.connection_) throw new Error("Already connected");
    // Ask Music's own screen service to redeem the temporary DIAL code.
    // The session, account and per-track authorization stay inside Music.
    const screen = receiver.screenId
      ? await castScreen(receiver)
      : await new Promise<unknown>((resolve, reject) => {
          let cancel: (() => void) | undefined;
          const timer = setTimeout(() => {
            cancel?.();
            reject(new Error("Pairing timed out"));
          }, 14000);
          cancel = screens.$_gsppc(
            receiver.code,
            receiver.id,
            receiver.name,
            false,
            (result) => {
              clearTimeout(timer);
              resolve(result);
            },
            () => {
              clearTimeout(timer);
              reject(new Error("Pairing failed"));
            },
          );
        });
    remote.enableConnectWithInitialState_ = false;
    remote.connectData_ = currentQueue();
    selectedName = receiver.name;
    bus.publish("yt-remote-cast2-session-change", screen);
  },
  async disconnect() {
    const { remote, bus } = client();
    const connection = remote.connection_;
    if (connection?.getProxyState?.() === 1) {
      // Detaching the sender alone can leave the receiver playing indefinitely.
      if (typeof connection.sendMessageWithUserAction_ === "function") {
        connection.sendMessageWithUserAction_("stopVideo", {});
      } else {
        ytmhook.ytmPlayerController.playerApi.stopVideo();
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (remote.connection_ !== connection) return;
    }
    selectedName = "";
    bus.publish("yt-remote-cast2-session-change", null);
  },
};
