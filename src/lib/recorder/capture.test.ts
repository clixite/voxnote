import { afterEach, describe, expect, it, vi } from "vitest";

import { detectSystemAudioSupport, MIC_GAIN, openCapture, SYSTEM_GAIN } from "./capture";
import {
  createFakeDisplayStream,
  createFakeMediaStream,
  createFakeTrack,
  FakeAudioContext,
  installFakeMediaDevices,
} from "./test-utils";

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
});

function share(options?: { audio?: boolean }) {
  const display = createFakeDisplayStream(options);
  restore = installFakeMediaDevices({ getDisplayMedia: async () => display.stream });
  return display;
}

function deps() {
  const micTrack = createFakeTrack();
  const mic = createFakeMediaStream([micTrack]);
  const context = new FakeAudioContext();
  return {
    micTrack,
    mic,
    context,
    getUserMedia: vi.fn(async () => mic),
    createAudioContext: () => context as unknown as AudioContext,
  };
}

describe("detectSystemAudioSupport", () => {
  it("faux sans getDisplayMedia (iPhone)", () => {
    restore = installFakeMediaDevices({});
    expect(detectSystemAudioSupport()).toBe(false);
  });

  it("faux si le partage ne sait pas transmettre de son (Safari, Firefox)", () => {
    restore = installFakeMediaDevices({
      getDisplayMedia: async () => createFakeMediaStream(),
      displayAudio: false,
    });
    expect(detectSystemAudioSupport()).toBe(false);
  });

  it("faux sur un écran tactile sans survol (téléphone)", () => {
    share();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    expect(detectSystemAudioSupport()).toBe(false);
  });

  it("vrai sur un ordinateur dont le navigateur capte le son d'un partage", () => {
    share();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(detectSystemAudioSupport()).toBe(true);
  });
});

describe("openCapture", () => {
  it("micro : le flux du micro, sans partage d'écran", async () => {
    const d = deps();
    const session = await openCapture("mic", d);
    expect(session.stream).toBe(d.mic);
    session.release();
    expect(d.micTrack.readyState).toBe("ended");
  });

  it("ordinateur : seulement la piste audio, vidéo gardée ouverte puis coupée", async () => {
    const display = share();
    const d = deps();
    const session = await openCapture("system", d);
    expect(session.stream.getTracks()).toEqual([display.audio]);
    expect(d.getUserMedia).not.toHaveBeenCalled();
    expect(display.video.readyState).toBe("live");
    session.release();
    expect(display.video.readyState).toBe("ended");
    expect(display.audio.readyState).toBe("ended");
  });

  it("les deux : un seul flux, issu des deux entrées avec un gain fixe", async () => {
    const display = share();
    const d = deps();
    const session = await openCapture("both", d);
    expect(session.stream).toBe(d.context.destination);
    expect(session.stream.getAudioTracks()).toHaveLength(1);
    expect(d.context.sources).toEqual([d.mic, display.stream]);
    expect(d.context.gainValues()).toEqual([MIC_GAIN, SYSTEM_GAIN]);
    session.release();
    expect(d.micTrack.readyState).toBe("ended");
    expect(display.audio.readyState).toBe("ended");
    expect(d.context.state).toBe("closed");
  });

  it.each(["system", "both"] as const)("%s : partage sans son refusé, rien ne reste ouvert", async (source) => {
    const display = share({ audio: false });
    const d = deps();
    await expect(openCapture(source, d)).rejects.toMatchObject({ code: "no-system-audio" });
    expect(display.video.readyState).toBe("ended");
    expect(d.getUserMedia).not.toHaveBeenCalled();
  });

  it("partage annulé : message propre au partage, pas au micro", async () => {
    restore = installFakeMediaDevices({
      getDisplayMedia: async () => {
        throw new DOMException("non", "NotAllowedError");
      },
    });
    await expect(openCapture("system", deps())).rejects.toMatchObject({ code: "share-cancelled" });
  });

  it("les deux avec micro refusé : le partage est refermé", async () => {
    const display = share();
    const d = deps();
    d.getUserMedia.mockRejectedValue(new DOMException("non", "NotAllowedError"));
    await expect(openCapture("both", d)).rejects.toMatchObject({ code: "permission-denied" });
    expect(display.audio.readyState).toBe("ended");
    expect(d.context.state).toBe("closed");
  });

  it("les deux avec un AudioContext bloqué : échec plutôt qu'un fichier muet", async () => {
    share();
    const d = deps();
    d.context.state = "suspended";
    d.context.resume = async () => {};
    await expect(openCapture("both", d)).rejects.toMatchObject({ code: "share-failed" });
  });

  it("signale chaque entrée coupée et ce qui reste, même avant l'abonnement", async () => {
    const display = share();
    const d = deps();
    const session = await openCapture("both", d);
    display.audio.end();
    const listener = vi.fn();
    session.onInputLost(listener);
    expect(listener).toHaveBeenLastCalledWith("system", ["mic"]);
    d.micTrack.end();
    expect(listener).toHaveBeenLastCalledWith("mic", []);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
