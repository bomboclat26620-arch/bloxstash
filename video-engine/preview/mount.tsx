// Live preview for BloxStash: the actual BxStory composition (the same component `remotion render` uses) inside
// @remotion/player, with the project's mixed audio. Mounted into a plain DOM element by the BloxStash page.
import React, { createRef } from "react";
import { createRoot, Root } from "react-dom/client";
import { Player, PlayerRef } from "@remotion/player";
import { AbsoluteFill, Audio } from "remotion";
import { BxStory } from "../templates/bloxstash-town/src/bx/BxStory";
import type { Plan } from "../templates/bloxstash-town/src/bx/plan";

const WithAudio: React.FC<{ plan: Plan; audio?: string }> = ({ plan, audio }) => (
  <AbsoluteFill>
    <BxStory plan={plan} />
    {audio ? <Audio src={audio} /> : null}
  </AbsoluteFill>
);

export type PreviewController = {
  play(): void; pause(): void; stop(): void; seek(frame: number): void; fullscreen(): void;
  frame(): number; playing(): boolean; destroy(): void;
};

export function mountPreview(el: HTMLElement, plan: Plan, audio: string | undefined, onFrame?: (f: number) => void): PreviewController {
  const ref = createRef<PlayerRef>();
  const root: Root = createRoot(el);
  root.render(
    <Player
      ref={ref}
      component={WithAudio}
      inputProps={{ plan, audio }}
      durationInFrames={plan.totalFrames}
      fps={plan.fps}
      compositionWidth={plan.width}
      compositionHeight={plan.height}
      style={{ width: "100%", height: "100%" }}
      acknowledgeRemotionLicense
      clickToPlay={false}
      doubleClickToFullscreen
      spaceKeyToPlayOrPause={false}
    />,
  );
  let timer = 0;
  const tick = () => {
    const f = ref.current?.getCurrentFrame();
    if (f != null) onFrame?.(f);
    timer = requestAnimationFrame(tick);
  };
  timer = requestAnimationFrame(tick);
  return {
    play: () => ref.current?.play(),
    pause: () => ref.current?.pause(),
    stop: () => { ref.current?.pause(); ref.current?.seekTo(0); },
    seek: (f) => ref.current?.seekTo(Math.max(0, Math.min(plan.totalFrames - 1, Math.round(f)))),
    fullscreen: () => ref.current?.requestFullscreen(),
    frame: () => ref.current?.getCurrentFrame() ?? 0,
    playing: () => ref.current?.isPlaying() ?? false,
    destroy: () => { cancelAnimationFrame(timer); root.unmount(); },
  };
}
