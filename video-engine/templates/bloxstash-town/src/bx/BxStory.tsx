// BloxStash story composition: one three.js world posed per frame by the Director, rendered inside Remotion with
// @remotion/three (same setup as roblox-reels hat-town/src/hat/HatTown.tsx). The plan arrives as input props.
import React, { useMemo } from "react";
import * as THREE from "three";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { ThreeCanvas } from "@remotion/three";
import { useThree } from "@react-three/fiber";
import { World } from "./world";
import { Director } from "./director";
import type { Plan } from "./plan";

const Inner: React.FC<{ plan: Plan }> = ({ plan }) => {
  const f = useCurrentFrame();
  const { camera, scene, gl } = useThree();
  const dir = useMemo(() => {
    gl.toneMapping = THREE.NeutralToneMapping; gl.toneMappingExposure = 1.06; // polished look (RENDER): a plan cannot switch to the old toon exposure
    gl.shadowMap.type = THREE.PCFShadowMap; // PCF honours shadow.radius: soft edges, shapes kept
    scene.fog = new THREE.Fog(plan.world.sky[1], 90, 340);
    return new Director(new World(plan), plan);
  }, [gl, scene, plan]);
  dir.update(f, camera as THREE.PerspectiveCamera);
  return <primitive object={dir.w.root} dispose={null} />;
};

// slightly warm grade from the preset (warmth), applied to the rendered frame
const grade = (plan: Plan) => { const w = plan.style?.warmth ?? 0.6; return `sepia(${(w * 0.09).toFixed(3)}) saturate(${(1 + w * 0.06).toFixed(3)}) contrast(1.03)`; };

export const BxStory: React.FC<{ plan: Plan }> = ({ plan }) => {
  const f = useCurrentFrame();
  const fl = plan.flash;
  const flash = fl != null && f >= fl && f < fl + 4 ? [0.9, 0.65, 0.4, 0.15][f - fl] : 0;
  return (
    <AbsoluteFill style={{ background: plan.world.sky[1], filter: grade(plan) }}>
      <ThreeCanvas width={plan.width} height={plan.height} shadows gl={{ antialias: true, preserveDrawingBuffer: true }} camera={{ fov: 50, near: 0.2, far: 1500 }}>
        <Inner plan={plan} />
      </ThreeCanvas>
      {flash > 0 && <AbsoluteFill style={{ background: "#ffffff", opacity: flash }} />}
    </AbsoluteFill>
  );
};
