import * as THREE from "three";

/**
 * The soft dark patch under whoever is in a walk, so they stand on the floor
 * and don't float before it. A patch is where a body keeps the even light of a
 * room or a sky off the ground. It is not the shadow of one lamp: where there
 * is little even light it is faint. Everyone's are one draw.
 */

/** The patch takes at most this much of the light, right under the middle. */
const DARKEST = 0.55;
/** With the floor this far below them it is gone, and it has grown by this share. */
export const GONE_M = 1;
const GROWS = 0.8;
/** Clear of the floor it lies on, metres. */
const CLEAR_M = 0.006;
/** A body dims the ground this far past its own edge, metres. */
const SOFT_M = 0.2;
/** Even light this strong gives most of a full patch. */
const EVEN_LIGHT = 0.12;

/** The ground a body covers, metres: half of it across, half from front to back, and how far its middle is before its feet's. */
export interface Spread {
  readonly across: number;
  readonly along: number;
  readonly ahead: number;
}

/** Someone's own patch. */
export interface FootShadow {
  /** Lay it on the floor at `floorY`, under feet at `feet` that face `yaw`. A null floor: none in reach. */
  lay(feet: THREE.Vector3, floorY: number | null, yaw: number, spread: Spread): void;
  hide(): void;
  dispose(): void;
}

const at = new THREE.Vector3();
const size = new THREE.Vector3();
const turn = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const matrix = new THREE.Matrix4();

const VERTEX = /* glsl */ `
attribute float strength;
varying float vStrength;
varying vec2 vAt;
#include <fog_pars_vertex>
void main() {
  vStrength = strength;
  vAt = position.xz;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAGMENT = /* glsl */ `
uniform float light;
varying float vStrength;
varying vec2 vAt;
#include <fog_pars_fragment>
void main() {
  float near = max(0.0, 1.0 - dot(vAt, vAt));
  float shade = light * vStrength * near * near;
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      shade *= exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
    #else
      shade *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
    #endif
  #endif
  gl_FragColor = vec4(0.0, 0.0, 0.0, shade);
}`;

export class FootShadows {
  /** Not there until someone has a patch. */
  readonly group = new THREE.Group();
  private readonly geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  private readonly material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), light: { value: DARKEST } },
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  private mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private strength = new THREE.InstancedBufferAttribute(new Float32Array(0), 1);
  /** Places nobody has now. */
  private readonly free: number[] = [];
  private used = 0;

  constructor() {
    this.group.name = "Foot shadows";
  }

  /** How bright the even light is now, as it falls on a floor: what a patch keeps off. */
  setEvenLight(brightness: number): void {
    const { light } = this.material.uniforms;
    if (light) light.value = DARKEST * (1 - Math.exp(-Math.max(0, brightness) / EVEN_LIGHT));
  }

  /** A patch for one more. */
  add(): FootShadow {
    const place = this.free.pop() ?? this.used++;
    this.room(this.used);
    const show = (strength: number) => {
      if (this.strength.getX(place) === strength) return;
      this.strength.setX(place, strength);
      this.strength.needsUpdate = true;
    };
    show(0);
    let gone = false;
    return {
      lay: (feet, floorY, yaw, { across, along, ahead }) => {
        const above = floorY === null ? GONE_M : Math.max(0, feet.y - floorY) / GONE_M;
        const strength = Math.max(0, 1 - above) ** 1.5;
        show(strength);
        if (strength === 0 || floorY === null || !this.mesh) return;
        const grown = 1 + GROWS * above;
        this.mesh.setMatrixAt(place, matrix.compose(at.set(feet.x - Math.sin(yaw) * ahead, floorY + CLEAR_M, feet.z - Math.cos(yaw) * ahead), turn.setFromAxisAngle(UP, yaw), size.set(across * grown, 1, along * grown)));
        this.mesh.instanceMatrix.needsUpdate = true;
      },
      hide: () => show(0),
      dispose: () => {
        if (gone) return;
        gone = true;
        show(0);
        this.free.push(place);
      },
    };
  }

  /** Twice the room each time it runs out, so a crowd costs no more a head than one person. */
  private room(count: number): void {
    const had = this.mesh;
    if (had && had.instanceMatrix.count >= count) {
      had.count = count;
      return;
    }
    const most = Math.max(8, count * 2);
    const mesh = new THREE.InstancedMesh(this.geometry.clone(), this.material, most);
    const strength = new THREE.InstancedBufferAttribute(new Float32Array(most), 1);
    strength.set(this.strength.array);
    if (had) mesh.instanceMatrix.set(had.instanceMatrix.array);
    mesh.count = count;
    mesh.geometry.setAttribute("strength", strength);
    // Spread over the whole walk, and small: looking for who is in sight costs more than drawing them.
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.strength = strength;
    this.mesh = mesh;
    this.drop(had);
    this.group.add(mesh);
  }

  private drop(mesh: FootShadows["mesh"]): void {
    mesh?.removeFromParent();
    mesh?.geometry.dispose();
    mesh?.dispose();
  }

  dispose(): void {
    this.drop(this.mesh);
    this.mesh = null;
    this.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}

/** How far these points spread over the ground, given as x and z in the figure's own frame (it looks along -Z). A thin tail or a wing counts for little. */
export function spreadOf(points: Iterable<readonly [x: number, z: number]>): Spread {
  let [n, x1, z1, x2, z2] = [0, 0, 0, 0, 0];
  for (const [x, z] of points) {
    n++;
    x1 += x;
    z1 += z;
    x2 += x * x;
    z2 += z * z;
  }
  if (n === 0) return { across: SOFT_M, along: SOFT_M, ahead: 0 };
  const half = (sum: number, squares: number) => SOFT_M + 2 * Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  return { across: half(x1, x2), along: half(z1, z2), ahead: -z1 / n };
}
