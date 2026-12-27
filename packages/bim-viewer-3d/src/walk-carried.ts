import * as THREE from "three";
import { CARRY_TRIGGER, leanOf, partInteractions, resolveDim, type PartLean } from "@permitzip/bim-kernel";
import type { HandHold, Held } from "./walk-grip";
import type { ClimbedPart } from "./walk-climb";
import { handGrip } from "./walk-hold";
import { dropMeshes, mounted, type WalkPlayHost } from "./walk-play";

/** Something no bigger than this lies on one hand (m). */
const ONE_HAND_M = 0.16;
/** A side lower than this is a rim: the hands go under it. So they do for what is wider than arms are apart. */
const RIM_M = 0.06;
const APART_M = 0.3;
/** What a walker holds begins this far in front of their eyes, and one hand holds a thing this far to its side. */
const AHEAD_M = 0.34;
const ASIDE_M = 0.2;
/** What one arm has, while the other has something too, stays this far to its own side. */
const INNER_M = 0.04;
/** Its top is this far below their eyes, so they see what they hold and where they go. */
const BELOW_EYES_M = 0.3;
/** What lies on one hand is small enough to be held higher without being in the way. */
const SMALL_BELOW_EYES_M = 0.2;
const SAME_M = 0.002;

/** A long thing goes along on its side, at the hip, with its front end this far ahead. */
const HIP_M = 0.95;
const FRONT_M = 1.6;
const LONG_ASIDE_M = 0.42;
/** The hands on it, this far ahead of the eyes: the right, then the left. */
const LONG_HANDS_M = [0.42, 0.72] as const;

const UP = new THREE.Vector3(0, 1, 0);
const ACROSS = new THREE.Vector3(1, 0, 0);
const TURN = new THREE.Quaternion();
/** A part's own frame has Z up. The scene has Y up. */
const Z_UP = new THREE.Quaternion().setFromAxisAngle(ACROSS, -Math.PI / 2);
/** Meshes are in metres, and a part's own frame is in millimetres. */
const IN_MM = new THREE.Vector3(1000, 1000, 1000);

/** To the right of someone who faces this way. */
const rightOf = (yaw: number) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

/** Where the walker stands and looks, in the scene. */
interface Eyes {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly eyeHeight: number;
}

/** A part people carry, drawn away from where the model has it. */
export class CarriedPart {
  /** Its own origin is the middle of its base, which is what stands on a table or rides in a hand. */
  readonly group = new THREE.Group();
  private readonly meshes: THREE.Mesh[];
  /** The part's own frame, millimetres, to the group's. */
  private readonly fromPart = new THREE.Matrix4();
  private restore: readonly (() => void)[] | null = null;
  private pickedYaw = 0;
  private hold: { readonly hands: Held; readonly nearM: number; readonly aside: number } | null = null;
  /** The one arm that has it, -1 the left, while the other has something else. 0: in front of them. */
  private arm: -1 | 0 | 1 = 0;
  readonly center = new THREE.Vector3();
  readonly size = new THREE.Vector3();
  /** How it stands against things, for one that does. */
  readonly lean: PartLean | null = null;
  /** What a walker meets of it where it leans: its whole face, so there is a hold at every height. */
  private face: THREE.Mesh | null = null;
  private readonly grasp = new THREE.Object3D();
  private stands: { readonly forward: THREE.Vector3; readonly perM: number } | null = null;

  constructor(private readonly host: WalkPlayHost, private readonly partId: string) {
    const part = host.part(partId)?.part;
    this.meshes = part ? host.solids(part).map((solid) => host.mesh(solid)) : [];
    const box = new THREE.Box3();
    const measure = () => {
      box.makeEmpty();
      for (const mesh of this.meshes) {
        mesh.updateMatrixWorld(true);
        box.expandByObject(mesh);
      }
    };
    for (const mesh of this.meshes) {
      mesh.castShadow = false;
      mesh.raycast = () => {};
    }
    measure();
    const [first] = this.meshes;
    if (!part || !first || box.isEmpty()) return;
    box.getCenter(this.center);
    this.lean = leanOf(host.part(partId)?.definition ?? {});
    if (this.lean) {
      // The model may have it lying down or turned any way. It is stood on its foot here, the way its type draws it.
      const upright = TURN.setFromRotationMatrix(new THREE.Matrix4().extractRotation(first.matrixWorld).multiply(mounted(part).scale(IN_MM))).invert().premultiply(Z_UP);
      for (const mesh of this.meshes) {
        mesh.position.applyQuaternion(upright);
        mesh.quaternion.premultiply(upright);
      }
      measure();
    }
    const middle = box.getCenter(new THREE.Vector3());
    box.getSize(this.size);
    for (const mesh of this.meshes) {
      mesh.position.sub(middle.setY(box.min.y));
      mesh.updateMatrix();
      this.group.add(mesh);
    }
    first.updateMatrixWorld(true);
    this.fromPart.copy(first.matrixWorld).multiply(mounted(part));
  }

  drawn(): boolean {
    return this.meshes.length > 0;
  }

  away(): boolean {
    return this.restore !== null;
  }

  /** Someone facing this way picks it up, so it keeps the way it lay before them. */
  lift(root: THREE.Object3D, yaw: number): void {
    this.pickedYaw = yaw - this.group.rotation.y;
    this.hold = null;
    this.stands = null;
    if (this.restore || !this.drawn()) return;
    this.restore = this.host.hide(this.partId);
    root.add(this.group);
    this.host.settled();
  }

  /** Turned to face `yaw`, tipped forward from upright and rolled on its own length, all from the way the part is drawn. */
  private turn(yaw: number, tip: number, roll: number): void {
    this.group.quaternion.setFromAxisAngle(UP, yaw)
      .multiply(TURN.setFromAxisAngle(ACROSS, -tip))
      .multiply(TURN.setFromAxisAngle(UP, roll));
  }

  private placed(): void {
    this.group.updateMatrixWorld(true);
    this.center.set(0, this.size.y / 2, 0).applyQuaternion(this.group.quaternion).add(this.group.position);
  }

  /** Lean it from here on its foot, for someone who climbs it facing `yaw`. */
  leans(x: number, y: number, z: number, yaw: number, tiltDeg: number): void {
    const tilt = THREE.MathUtils.degToRad(tiltDeg);
    this.group.position.set(x, y, z);
    this.turn(yaw, Math.PI / 2 - tilt, 0);
    this.placed();
    this.stands = { forward: new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), perM: 1 / Math.tan(tilt) };
  }

  /** Lay it on the floor where they stand, the way they face. */
  lay(x: number, y: number, z: number, yaw: number): void {
    this.group.position.set(x + Math.sin(yaw) * this.size.y / 2, y + this.thick() / 2, z + Math.cos(yaw) * this.size.y / 2);
    this.turn(yaw, Math.PI / 2, 0);
    this.placed();
  }

  /** Its measure through, the way it is climbed. */
  private thick(): number {
    return this.across().depth;
  }

  private girth: { readonly width: number; readonly depth: number } | undefined;
  /** Its width and depth as the part has them. Every corner is read once: a climber asks at each step. */
  private across(): { readonly width: number; readonly depth: number } {
    if (this.girth) return this.girth;
    const box = new THREE.Box3(), point = new THREE.Vector3();
    for (const { geometry, matrix } of this.meshes) {
      const at = geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) box.expandByPoint(point.fromBufferAttribute(at, i).applyMatrix4(matrix));
    }
    box.getSize(point);
    return (this.girth = { width: point.x, depth: point.z });
  }

  /** What a walker runs into and climbs while it leans somewhere. */
  collider(): THREE.Mesh | null {
    if (!this.stands || !this.drawn()) return null;
    if (!this.face) {
      const { width, depth } = this.across();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, this.size.y, depth), new THREE.MeshBasicMaterial());
      mesh.name = "Leans here";
      mesh.position.y = this.size.y / 2;
      mesh.visible = false;
      this.face = mesh;
      this.group.add(mesh);
    }
    this.face.updateWorldMatrix(true, false);
    return this.face;
  }

  /** How it is climbed, when that is what a ray hit. */
  climbed(object: THREE.Object3D): ClimbedPart | null {
    const { stands, face } = this;
    return stands && face && object === face ? { leans: { forward: stands.forward, perM: stands.perM, middle: this.group.position, halfWidth: this.across().width / 2, body: face } } : null;
  }

  put(x: number, y: number, z: number, yaw?: number): void {
    this.stands = null;
    this.group.position.set(x, y, z);
    if (yaw !== undefined) this.group.rotation.y = yaw - this.pickedYaw;
    this.center.set(x, y + this.size.y / 2, z);
  }

  /** In a pocket or on a belt: with whoever has it, and nothing to see. */
  stow(stowed: boolean): void {
    this.group.visible = !stowed;
  }

  /** Bring it along in front of the walker, or at the side of `arm`. What each of their hands holds of it, the same until it is picked up again. */
  carry({ x, y, z, yaw, eyeHeight }: Eyes, arm: -1 | 0 | 1 = 0): Held {
    if (arm !== this.arm) this.hold = null;
    this.arm = arm;
    if (this.lean) return this.shoulder(x, y, z, yaw);
    const { hands, nearM, aside } = (this.hold ??= this.held());
    const ahead = AHEAD_M + nearM;
    const right = rightOf(yaw).multiplyScalar(aside);
    this.put(x - Math.sin(yaw) * ahead + right.x, Math.max(y + 0.3, y + eyeHeight - (this.size.y <= ONE_HAND_M && aside !== 0 ? SMALL_BELOW_EYES_M : BELOW_EYES_M) - this.size.y), z - Math.cos(yaw) * ahead + right.z, yaw);
    return hands;
  }

  /** A long thing beside them on its side, with a hand under its upper edge ahead of the other. */
  private shoulder(x: number, y: number, z: number, yaw: number): Held {
    const right = rightOf(yaw).multiplyScalar(LONG_ASIDE_M);
    const back = this.size.y - FRONT_M;
    this.group.position.set(x + right.x + Math.sin(yaw) * back, y + HIP_M, z + right.z + Math.cos(yaw) * back);
    this.turn(yaw, Math.PI / 2, Math.PI / 2);
    this.placed();
    this.grasp.position.set(x + right.x, y + HIP_M, z + right.z);
    this.grasp.rotation.y = yaw;
    this.grasp.updateMatrixWorld(true);
    if (!this.hold) {
      const top = this.across().width / 2;
      const [one, two] = LONG_HANDS_M.map((ahead): HandHold => ({
        grip: { kind: "carry", at: new THREE.Vector3(0, top - 0.04, -ahead), out: new THREE.Vector3(0, -1, 0), along: new THREE.Vector3(0, 0, -1), radius: 0.02 }, frame: this.grasp, seconds: Infinity,
      }));
      this.hold = { hands: [two ?? null, one ?? null], nearM: 0, aside: LONG_ASIDE_M };
    }
    return this.hold.hands;
  }

  /** Stand where another drawing of the same part stood, after the model was drawn again. */
  follow(before: CarriedPart, root: THREE.Object3D): void {
    this.pickedYaw = before.pickedYaw;
    this.arm = before.arm;
    this.group.visible = before.group.visible;
    this.restore = this.host.hide(this.partId);
    this.group.position.copy(before.group.position);
    this.group.quaternion.copy(before.group.quaternion);
    this.stands = before.stands;
    this.center.copy(before.center);
    root.add(this.group);
  }

  dispose(restoreStill: boolean): void {
    if (restoreStill && this.restore) {
      for (const back of this.restore) back();
      this.host.settled();
    }
    this.restore = null;
    this.group.removeFromParent();
    if (this.face) dropMeshes([this.face]);
    dropMeshes(this.meshes);
  }

  /** How it is held: as its type says, or else as its shape suggests. It reads every corner once, when it is first held. */
  private held(): { readonly hands: Held; readonly nearM: number; readonly aside: number } {
    const right = rightOf(this.pickedYaw);
    const ahead = new THREE.Vector3(right.z, 0, -right.x);
    const point = new THREE.Vector3();
    const corners: { readonly side: number; readonly ahead: number; readonly up: number }[] = [];
    for (const { geometry, matrix } of this.meshes) {
      const at = geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) {
        point.fromBufferAttribute(at, i).applyMatrix4(matrix);
        corners.push({ side: point.dot(right), ahead: point.dot(ahead), up: point.y });
      }
    }
    const nearM = -corners.reduce((least, c) => Math.min(least, c.ahead), 0);
    const { x, y, z } = this.size;
    const small = Math.max(x, y, z) <= ONE_HAND_M;
    const said = this.said(right);
    const { arm } = this;
    const beside = arm * Math.max(ASIDE_M, INNER_M + corners.reduce((most, c) => Math.max(most, -c.side * arm), 0));
    const onArm = (hold: HandHold | null): Held => (arm < 0 ? [hold, null] : [null, hold]);
    if (said) return arm ? { hands: onArm(said[1] ?? said[0]), nearM, aside: beside } : { hands: said, nearM, aside: small ? ASIDE_M : 0 };
    const grip = (side: number, forward: number, up: number, out: THREE.Vector3): HandHold => ({
      grip: { kind: "carry", at: right.clone().multiplyScalar(side).addScaledVector(ahead, forward).setY(up), out, along: ahead, radius: 0.01 },
      frame: this.group, seconds: Infinity,
    });
    const down = () => new THREE.Vector3(0, -1, 0);
    if (small) return { hands: onArm(grip(0, 0, 0, down())), nearM, aside: arm ? beside : ASIDE_M };
    const hand = (to: -1 | 1): HandHold => {
      const far = corners.reduce((most, c) => Math.max(most, c.side * to), 0);
      const edge = corners.filter((c) => c.side * to > far - SAME_M);
      const [low, high] = edge.reduce(([a, b], { up }) => [Math.min(a, up), Math.max(b, up)], [Infinity, 0]);
      if (far > APART_M + 0.1 || high - low < RIM_M) return grip(to * Math.min(APART_M, Math.max(0.04, far - 0.04)), 0, low, down());
      return grip(to * far, edge.reduce((sum, c) => sum + c.ahead, 0) / edge.length, (low + high) / 2, right.clone().multiplyScalar(to));
    };
    if (arm) return { hands: onArm(hand(arm)), nearM, aside: beside };
    return { hands: [hand(-1), hand(1)] satisfies Held, nearM, aside: 0 };
  }

  /** The type's own word on it: up to two interactions set off by carrying it, each with a grip. One alone is the right hand's. */
  private said(right: THREE.Vector3): Held | null {
    const found = this.host.part(this.partId);
    if (!found) return null;
    const { definition, part } = found;
    const [one, two] = partInteractions(definition).flatMap(({ trigger, grip }): HandHold[] => (trigger === CARRY_TRIGGER && grip
      ? [{ grip: handGrip(grip, this.fromPart, (dim) => resolveDim(definition, part.values, dim)), frame: this.group, seconds: Infinity }] : []));
    if (!one) return null;
    if (!two) return [null, one];
    return one.grip.at.dot(right) <= two.grip.at.dot(right) ? [one, two] : [two, one];
  }
}
