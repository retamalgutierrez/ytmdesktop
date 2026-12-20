import { ipcRenderer, webFrame } from "electron";
import styles from "./dial.css?raw";
import { CastVolume } from "./cast-volume";

type Receiver = {
  id: string;
  name: string;
  kind: "dial" | "cast";
  audioOnly: boolean;
};
type Launch = Pick<Receiver, "id" | "name"> & {
  code?: string;
  screenId?: string;
};
type Status = { state: string; name: string };
const svg = "http://www.w3.org/2000/svg";

function icon(path: string) {
  const img = document.createElementNS(svg, "svg");
  img.setAttribute("viewBox", "0 0 24 24");
  img.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(svg, "path");
  shape.setAttribute("d", path);
  img.append(shape);
  return img;
}
const cast =
  "M1 18v3h3a3 3 0 0 0-3-3Zm0-4v2a5 5 0 0 1 5 5h2a7 7 0 0 0-7-7Zm0-4v2a9 9 0 0 1 9 9h2A11 11 0 0 0 1 10Zm2-7a2 2 0 0 0-2 2v3h2V5h18v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z";
const television =
  "M3 3h18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5v2H8v-2H3a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v12h18V5Z";
const speaker =
  "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 2v16h10V4Zm5 1a1.7 1.7 0 1 1 0 3.4A1.7 1.7 0 0 1 12 5Zm0 5a4.4 4.4 0 1 1 0 8.8A4.4 4.4 0 0 1 12 10Z";
const refresh =
  "M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.93 9h-2.02a6 6 0 1 1-1.67-5.24L13 11h7V4Z";
const sound =
  "M3 9v6h4l5 5V4L7 9H3zm11.5-1.5v9a5 5 0 0 0 0-9zM14.5 3v2a7.3 7.3 0 0 1 0 14v2a9.25 9.25 0 0 0 0-18z";
const silent =
  "M3 9v6h4l5 5V4L7 9H3zm12.4-.8-1.4 1.4 2.4 2.4-2.4 2.4 1.4 1.4 2.4-2.4 2.4 2.4 1.4-1.4-2.4-2.4 2.4-2.4-1.4-1.4-2.4 2.4z";
const stop = "M5 5h14v14H5z";

function button(text: string, path: string) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.title = text;
  btn.setAttribute("aria-label", text);
  btn.append(icon(path));
  return btn;
}

function request(action: "scan" | "launch", id?: string) {
  return new Promise<Receiver[] | Launch>((resolve, reject) => {
    const receive = (
      _event: Electron.IpcRendererEvent | null,
      data: Receiver[] | Launch | null,
    ) => {
      clearTimeout(timer);
      ipcRenderer.off("ytmView:dialResult", receive);
      if (data) resolve(data);
      else reject(new Error("DIAL request failed"));
    };
    const timer = setTimeout(
      () => receive(null, null),
      action === "launch" ? 19500 : 8000,
    );
    ipcRenderer.once("ytmView:dialResult", receive);
    ipcRenderer.send("ytmView:dial", action, id);
  });
}

function music(action: "status" | "connect" | "disconnect", args?: Launch) {
  return webFrame.executeJavaScript(
    "(()=>window.__YTMD_HOOK__.dial." +
      action +
      "(" +
      (args ? JSON.stringify(args) : "") +
      "))()",
  );
}

let installed = false;
export function installDialButton() {
  if (installed || window.top !== window) return;
  installed = true;
  const es = /^es/i.test(document.documentElement.lang || navigator.language);
  const t = (spanish: string, english: string) => (es ? spanish : english);
  const host = document.createElement("div");
  host.id = "ytmd-dial";
  host.classList.add("ytmd-player-bar-control", "ytmusic-player-bar");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = styles;
  const label = t("Transmitir", "Cast");
  const toggle = button(label, cast);
  toggle.setAttribute("aria-haspopup", "dialog");
  toggle.setAttribute("aria-expanded", "false");
  const dialog = document.createElement("section");
  dialog.popover = "auto";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", label);
  const header = document.createElement("header");
  const reload = button(t("Volver a buscar", "Refresh"), refresh);
  const message = document.createElement("div");
  message.setAttribute("role", "status");
  const devices = document.createElement("div");
  const heading = document.createElement("span");
  heading.textContent = t("Reproducir en", "Play on");
  header.append(heading, reload);
  dialog.append(header, message, devices);
  root.append(style, toggle, dialog);
  let busy = false;
  let active = "";
  let shown = false;
  const controls = document.createElement("div");
  controls.className = "speaker-volume";
  const mute = button(t("Silenciar", "Mute"), sound);
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "100";
  slider.step = "1";
  const amount = document.createElement("output");
  controls.append(mute, slider, amount);
  const volume = new CastVolume(
    (action, change) =>
      webFrame.executeJavaScript(
        "(()=>window.__YTMD_HOOK__.dial.volume(" +
          JSON.stringify(action) +
          "," +
          JSON.stringify(change ?? null) +
          "))()",
      ),
    (value) => {
      slider.disabled = mute.disabled = !value;
      slider.value = String(value?.level ?? 0);
      slider.style.setProperty("--level", slider.value + "%");
      amount.textContent = value ? value.level + " %" : "—";
      slider.setAttribute("aria-valuetext", amount.textContent);
      mute.title = value?.muted
        ? t("Activar sonido", "Unmute")
        : t("Silenciar", "Mute");
      mute.setAttribute("aria-label", mute.title);
      mute.setAttribute("aria-pressed", String(!!value?.muted));
      mute.replaceChildren(
        icon(value?.muted || value?.level === 0 ? silent : sound),
      );
      controls.toggleAttribute("muted", !!value?.muted);
    },
  );
  slider.oninput = (e) => {
    if (e.isTrusted && !busy) volume.change(slider.valueAsNumber);
  };
  slider.onchange = (e) => {
    if (e.isTrusted) volume.flush();
  };
  slider.onkeydown = (e) => e.stopPropagation();
  slider.onkeyup = (e) => e.stopPropagation();
  mute.onclick = (e) => {
    if (e.isTrusted && !busy) volume.change();
  };
  let volumeTimer: ReturnType<typeof setInterval> | undefined;
  function watchVolume() {
    clearInterval(volumeTimer);
    if (!shown || !active) return;
    void volume.read(true);
    volumeTimer = setInterval(() => {
      if (!busy) void volume.read();
    }, 500);
  }

  function position() {
    const rect = toggle.getBoundingClientRect();
    dialog.style.right =
      Math.max(
        8,
        Math.min(innerWidth - dialog.offsetWidth - 8, innerWidth - rect.right),
      ) + "px";
    dialog.style.bottom =
      Math.max(
        8,
        Math.min(
          innerHeight - dialog.offsetHeight - 8,
          innerHeight - rect.top + 10,
        ),
      ) + "px";
  }
  function row(
    name: string,
    sub: string,
    run: () => Promise<void>,
    path = cast,
  ) {
    const item = button(name, path);
    const title = document.createElement("span");
    const caption = document.createElement("small");
    caption.textContent = sub;
    title.append(name, caption);
    item.append(title);
    item.onclick = (e) => {
      if (e.isTrusted && !busy) void run();
    };
    devices.append(item);
  }
  function update(name: string) {
    volume.reset();
    active = name;
    host.toggleAttribute("connected", !!name);
    toggle.title = name ? t("Transmitiendo a ", "Casting to ") + name : label;
    toggle.setAttribute("aria-label", toggle.title);
    reload.hidden = !!name;
    devices.replaceChildren();
    message.textContent = "";
    heading.textContent = name
      ? t("Transmitiendo a", "Casting to")
      : t("Reproducir en", "Play on");
    if (name) {
      const title = document.createElement("div");
      title.className = "receiver";
      title.append(icon(cast), name);
      slider.setAttribute("aria-label", t("Volumen de ", "Volume of ") + name);
      const stopText = t("Detener transmisión", "Stop casting");
      const end = button(stopText, stop);
      end.className = "stop";
      end.append(stopText);
      end.onclick = (e) => {
        if (!e.isTrusted || busy) return;
        volume.reset();
        void perform(async () => {
          await music("disconnect");
          await confirm(false);
          dialog.hidePopover();
          toggle.focus();
        });
      };
      devices.append(title, controls, end);
    }
    watchVolume();
    position();
  }
  async function confirm(connecting: boolean) {
    for (let i = 0; i < 40; i++) {
      const status: Status = await music("status");
      if (
        connecting
          ? status.state === "CONNECTED"
          : status.state === "DISCONNECTED"
      ) {
        update(connecting ? status.name || label : "");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("No MDX confirmation");
  }
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    busy = reload.disabled = true;
    host.toggleAttribute("busy", true);
    try {
      await task();
    } catch {
      message.textContent = t(
        "No se pudo conectar. Actualiza la lista e inténtalo de nuevo.",
        "Could not connect. Refresh and try again.",
      );
    } finally {
      busy = reload.disabled = false;
      host.toggleAttribute("busy", false);
      position();
    }
  }
  const scan = () =>
    perform(async () => {
      if (active) return;
      devices.replaceChildren();
      message.textContent = t(
        "Buscando en la red local…",
        "Searching the local network…",
      );
      const results = (await request("scan")) as Receiver[];
      message.textContent = results.length
        ? ""
        : t(
            "No se encontraron dispositivos. Comprueba el Wi-Fi y vuelve a buscar.",
            "No devices found. Check Wi-Fi and refresh.",
          );
      for (const device of results) {
        row(
          device.name,
          device.kind === "cast"
            ? "Google Cast"
            : device.audioOnly
              ? "YouTube Music · Wi-Fi"
              : "YouTube · Wi-Fi",
          () =>
            perform(async () => {
              devices.replaceChildren();
              message.textContent =
                t("Conectando a ", "Connecting to ") + device.name + "…";
              const launch = (await request("launch", device.id)) as Launch;
              await music("connect", launch);
              await confirm(true);
              dialog.hidePopover();
              toggle.focus();
            }),
          device.audioOnly ? speaker : television,
        );
      }
    });
  async function sync() {
    if (busy) return;
    try {
      const s: Status = await music("status");
      const name = s.state === "CONNECTED" ? s.name || label : "";
      if (!busy && active !== name) {
        update(name);
        if (!name && shown) void scan();
      }
    } catch {
      /* Music may be navigating. */
    }
  }
  toggle.onclick = (e) => {
    if (!e.isTrusted) return;
    if (shown) dialog.hidePopover();
    else {
      dialog.showPopover();
      position();
    }
  };
  reload.onclick = (e) => {
    if (e.isTrusted) void scan();
  };
  dialog.ontoggle = () => {
    shown = dialog.matches(":popover-open");
    toggle.setAttribute("aria-expanded", String(shown));
    if (!shown) volume.flush();
    watchVolume();
    if (shown) {
      position();
      if (!active) void scan();
      (
        devices.querySelector<HTMLButtonElement>("button:not(:disabled)") ||
        reload
      ).focus();
    }
  };
  host.onclick = (e) => e.stopPropagation();
  window.addEventListener("resize", () => {
    if (shown) position();
  });
  function attach() {
    // Music can show a persistent onboarding hint over the transport controls.
    for (const hint of document.querySelectorAll<HTMLElement>(
      "ytmusic-popup-container yt-bubble-hint-renderer",
    )) {
      const start =
        /^(iniciar reproducción|start playback|start playing)$/i.test(
          hint.textContent?.trim() ?? "",
        );
      hint.toggleAttribute("data-ytmd-start-hint", start);
    }
    if (host.isConnected) return;
    const mini = document.querySelector(
      "ytmusic-miniplayer .ytMusicMiniPlayerRightSection",
    );
    if (mini) {
      host.setAttribute("compact", "");
      mini.insertBefore(host, mini.lastElementChild);
      return;
    }
    host.removeAttribute("compact");
    const bar = document.querySelector("ytmusic-player-bar");
    const area =
      bar?.querySelector(".right-controls-buttons") ??
      bar?.querySelector("#right-controls");
    area?.append(host);
  }
  const hintStyle = document.createElement("style");
  hintStyle.textContent =
    "yt-bubble-hint-renderer[data-ytmd-start-hint]{visibility:hidden!important;pointer-events:none!important}";
  document.head.append(hintStyle);
  attach();
  const polling = setInterval(() => {
    attach();
    void sync();
  }, 1500);
  window.addEventListener(
    "pagehide",
    () => {
      clearInterval(polling);
      clearInterval(volumeTimer);
      volume.reset();
    },
    {
      once: true,
    },
  );
}
