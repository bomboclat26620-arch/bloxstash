// The production plan every BloxStash video is rendered from. Written by the local worker's shot planner
// (local-worker/planner.js) from script + word times + cast + world, and passed to the composition as input
// props, so the same component renders final frames (remotion render --props) and the live preview (@remotion/player).
import type { Look, Expr } from "./chars";
import type { Style } from "./kit";

export type V3 = [number, number, number];
export type CamKey = { f: number; p: V3; l: V3; fov: number };
export type PlanShot = { a: number; name: string; why: string; subject?: string; keys: CamKey[]; creep?: number; words?: string };
export type Pose = "idle" | "wave" | "point" | "armsUp" | "shrug" | "facepalm" | "cross" | "cheer" | "think" | "walk" | "run" | "jump" | "sit";
export type Beat = {
  id: string; from: number; to: number;
  at?: [number, number]; walkTo?: [number, number];
  faceTo?: [number, number]; yaw?: number;
  expr?: Expr; talk?: [number, number][]; pose?: Pose; headUp?: number;
};
export type PlanSticker = { text: string; color: string; size: number; at: number; dur: number; on?: string; pos?: V3 };
export type CastMember = { id: string; name: string; role: string; look: Look; home: [number, number] };
export type Building = { x: number; z: number; w: number; h: number; d: number; wall: string; roof: string; face: number; sign?: [string, string, string]; kind?: "hall" | "house" | "shop" | "apartment" | "school"; base?: string; awning?: string };
export type WorldPlan = {
  id: string; name: string; layout: "square" | "street";
  sky: [string, string]; ground: "cobble" | "asphalt" | "grass";
  buildings: Building[]; trees: [number, number][]; lamps: [number, number][]; benches: [number, number, number][];
  sun?: { color: string; intensity: number; pos: V3 }; hemi?: number;
};
export type Prop = { kind: string; at: [number, number]; yaw?: number; color?: string; collar?: boolean };
export type LookAt = { from: number; to: number; at: [number, number] };
export type Extra = { look: Look; at: [number, number]; faceTo?: [number, number]; loop?: number; seed: number; expr?: Expr };
export type Plan = {
  version: 1; title: string; fps: number; totalFrames: number; width: number; height: number;
  world: WorldPlan; cast: CastMember[]; extras: Extra[];
  shots: PlanShot[]; beats: Beat[]; stickers: PlanSticker[];
  kicks: number[]; flash: number | null; quiet: [number, number] | null;
  props?: Prop[]; looks?: LookAt[];
  /** visual preset knobs (Classic Roblox Story Cinematic by default) */
  style?: Partial<Style>;
};
