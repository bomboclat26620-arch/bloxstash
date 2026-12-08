import React from "react";
import { Composition } from "remotion";
import { BxStory } from "./bx/BxStory";
import plan from "./bx/plan.json";
import type { Plan } from "./bx/plan";

// Duration, size and fps come from the plan (totalFrames = ceil(audio seconds * fps)), never a fixed frame count.
export const Root: React.FC = () => (
  <Composition
    id="BxStory"
    component={BxStory}
    defaultProps={{ plan: plan as unknown as Plan }}
    durationInFrames={(plan as unknown as Plan).totalFrames}
    fps={(plan as unknown as Plan).fps}
    width={(plan as unknown as Plan).width}
    height={(plan as unknown as Plan).height}
    calculateMetadata={({ props }) => ({ durationInFrames: props.plan.totalFrames, fps: props.plan.fps, width: props.plan.width, height: props.plan.height })}
  />
);
