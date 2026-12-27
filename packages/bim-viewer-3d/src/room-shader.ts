// SPDX-License-Identifier: Apache-2.0
/**
 * Gives every lit surface the even light of the room it is in, in place of the
 * one even light of the whole scene. three.js already hands each lit material
 * one picture and three vectors for a grid of light it keeps in the scene. What
 * is in them here is ours (`RoomMap`), and so are the lines that read it.
 */
import * as THREE from "three";
import { CELL_M, HEIGHT_STEP_M, MAP_HEIGHT, MAP_WIDTH, ROOM_TEXELS, SIDE, TABLE_ROW, type RoomMap } from "./room-map";

/** Looked up this far out from a surface, metres: past half a wall there would be the wrong room. */
const OUT_M = 0.15;

const f = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

const READ = /* glsl */ `
#if NUM_LIGHT_PROBE_GRIDS > 0

uniform highp sampler2D probesSH[ NUM_LIGHT_PROBE_GRIDS ];
// The first cell of the map and the height storeys are looked up from.
uniform vec3 probesMin[ NUM_LIGHT_PROBE_GRIDS ];
// x: 1 while rooms have a light of their own. y: how much of the surroundings' light and reflections stays in them.
uniform vec3 probesMax[ NUM_LIGHT_PROBE_GRIDS ];
uniform vec3 probesResolution[ NUM_LIGHT_PROBE_GRIDS ];

// three.js asks these for grids of its own.
bool isInsideLightProbeGrid( vec3 worldPos, vec3 worldNormal, vec3 lo, vec3 hi, vec3 res ) { return false; }
vec3 getLightProbeGridIrradiance( highp sampler2D sh, vec3 lo, vec3 hi, vec3 res, vec3 worldPos, vec3 worldNormal ) { return vec3( 0.0 ); }

vec3 roomLightOf( const in vec4 texel ) {
	return texel.rgb * exp2( floor( texel.a * 255.0 + 0.5 ) - 128.0 );
}

// The light from above and from below in the room at this place. False where there is none.
bool roomLightAt( const in vec3 at, const in float up, out vec3 above, out vec3 below ) {
	ivec2 cell = ivec2( floor( at.xz / ${f(CELL_M)} ) - probesMin[ 0 ].xz );
	int high = int( floor( ( at.y - probesMin[ 0 ].y ) / ${f(HEIGHT_STEP_M)} ) );
	if ( cell.x < 0 || cell.y < 0 || cell.x >= ${SIDE} || cell.y >= ${SIDE} || high < 0 || high >= ${MAP_WIDTH} ) return false;
	int storey = int( texelFetch( probesSH[ 0 ], ivec2( high, ${TABLE_ROW} ), 0 ).r * 255.0 + 0.5 ) - 1;
	if ( storey < 0 ) return false;
	vec2 id = floor( texelFetch( probesSH[ 0 ], cell + ivec2( storey % ${MAP_WIDTH / SIDE}, storey / ${MAP_WIDTH / SIDE} ) * ${SIDE}, 0 ).rg * 255.0 + 0.5 );
	int room = int( id.x + id.y * 256.0 );
	if ( room == 0 ) return false;
	ivec2 row = ivec2( ( room * ${ROOM_TEXELS} ) % ${MAP_WIDTH}, ${TABLE_ROW + 1} + ( room * ${ROOM_TEXELS} ) / ${MAP_WIDTH} );
	// What faces up is in the room only up to its ceiling: over that it is a roof.
	vec4 reach = floor( texelFetch( probesSH[ 0 ], row + ivec2( 2, 0 ), 0 ) * 255.0 + 0.5 );
	vec2 top = up > 0.5 ? reach.rg : reach.ba;
	if ( ( at.y - probesMin[ 0 ].y ) * 100.0 >= top.x + top.y * 256.0 ) return false;
	vec4 sky = texelFetch( probesSH[ 0 ], row, 0 );
	// It has no light of its own.
	if ( sky.a == 0.0 ) return false;
	above = roomLightOf( sky );
	below = roomLightOf( texelFetch( probesSH[ 0 ], row + ivec2( 1, 0 ), 0 ) );
	return true;
}

#endif
`;

/** Takes the place of the even light, never on top of it. Metal mirrors its room, where it would mirror the sky. */
const USE = /* glsl */ `
#if defined( RE_IndirectDiffuse ) && NUM_LIGHT_PROBE_GRIDS > 0
if ( probesMax[ 0 ].x > 0.0 ) {
	vec3 roomAbove, roomBelow;
	vec3 roomFacing = transformNormalByInverseViewMatrix( nonPerturbedNormal, viewMatrix );
	vec3 roomPlace = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz + roomFacing * ${f(OUT_M)};
	if ( roomLightAt( roomPlace, roomFacing.y, roomAbove, roomBelow ) ) {
		irradiance = mix( roomBelow, roomAbove, 0.5 + 0.5 * transformNormalByInverseViewMatrix( geometryNormal, viewMatrix ).y );
		iblIrradiance *= probesMax[ 0 ].y;
		#if defined( RE_IndirectSpecular ) && defined( STANDARD )
			#ifdef USE_ENVMAP
				radiance *= probesMax[ 0 ].y;
				clearcoatRadiance *= probesMax[ 0 ].y;
			#else
				radiance = vec3( 0.0 );
			#endif
			vec3 roomMirrored = transformNormalByInverseViewMatrix( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
			radiance += material.metalness * RECIPROCAL_PI * mix( roomBelow, roomAbove, 0.5 + 0.5 * roomMirrored.y );
		#endif
	}
}
#endif
`;

/** Teach three.js's lit materials to read it. Safe to call again; call it before anything is drawn. */
export function readRoomLight(): void {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  chunks.lightprobes_pars_fragment = READ;
  const maps = chunks.lights_fragment_maps;
  if (maps && !maps.includes("roomLightAt(")) chunks.lights_fragment_maps = maps + USE;
}

/**
 * The scene object three.js reads the picture and the vectors from. It is there
 * from the start, off, since adding it later would build every shader again.
 */
export class RoomLightGrid extends THREE.Light {
  readonly isLightProbeGrid = true;
  readonly priority = 0;
  readonly boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
  readonly resolution = new THREE.Vector3(1, 1, 1);
  readonly texture: THREE.DataTexture;
  /** The graphics card is still to get all of the picture, so sending parts of it would leave the rest behind. */
  private wholeDue = true;

  constructor(private readonly map: RoomMap) {
    super(0xffffff, 1);
    this.texture = new THREE.DataTexture(map.data, MAP_WIDTH, MAP_HEIGHT);
    this.texture.needsUpdate = true;
    this.texture.onUpdate = () => { this.wholeDue = false; };
    this.name = "room-light";
    this.userData.nonPickable = true;
  }

  get shown(): boolean {
    return this.boundingBox.max.x > 0;
  }

  set shown(on: boolean) {
    this.boundingBox.max.x = on ? 1 : 0;
  }

  /** How much of the surroundings' light and reflections is left in rooms, 0 to 1. */
  set keep(share: number) {
    this.boundingBox.max.y = share;
  }

  /** Have what is new in the map on the graphics card with the next picture. True when there was something. */
  send(): boolean {
    const { map: { news, originX, baseY, originZ }, texture } = this;
    this.boundingBox.min.set(originX, baseY, originZ);
    if (!news.whole && news.runs.length === 0) return false;
    if (news.whole) {
      this.wholeDue = true;
      texture.clearUpdateRanges();
    } else if (!this.wholeDue) {
      for (const { first, count } of news.runs) texture.addUpdateRange(first * 4, count * 4);
    }
    news.whole = false;
    news.runs.length = 0;
    texture.needsUpdate = true;
    return true;
  }

  override dispose(): void {
    super.dispose();
    this.texture.dispose();
  }
}
