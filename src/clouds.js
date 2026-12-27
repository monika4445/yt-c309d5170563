import { BufferGeometry, Color, Data3DTexture, Float32BufferAttribute, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NoBlending, OrthographicCamera, RedFormat, RepeatWrapping, RGBAFormat, ShaderMaterial, UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderTarget } from 'three';
import { Sky } from './vendor/Sky.js';
import { patchShader } from './shaderpatch.js';
import { hashUnit } from './rng.js';

const CLOUD_COVERAGE = 0.5;
const CLOUD_BASE = 4100;
const CLOUD_DEPTH = 1500;
const CLOUD_SHIFT = [0, -5000];
const CLOUD_SCALE = 0.5;
const CLOUD_CUT = 250;
const CLOUD_JITTER = [[0, 0], [1, 1], [1, 0], [0, 1]];
const WEATHER_SIZE = 1024;
const CITY_GLOW = new Color(0.036, 0.022, 0.011);
const WARM_CLOUD = new Color(1.4, 0.82, 0.58);
const WHITE = new Color(1, 1, 1);
const DETAIL_SIZE = 64;
const DETAIL_OCTAVES = [
  { cells: 4, weight: 0.58, seed: 101 },
  { cells: 8, weight: 0.28, seed: 202 },
  { cells: 16, weight: 0.14, seed: 303 }
];
let detailTexture = null;

const TRIANGLE_VERTEX = `varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}`;

const WEATHER_FRAGMENT = `varying vec2 vUv;
const float MAIN_CELLS = 26.0;
const float SUB_CELLS = 64.0;
vec2 hash2( vec2 p ) {
  vec3 q = fract( vec3( p.xyx ) * vec3( 0.1031, 0.1030, 0.0973 ) );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.xx + q.yz ) * q.zy );
}
float hash1( vec2 p ) {
  vec3 q = fract( vec3( p.xyx ) * 0.1031 );
  q += dot( q, q.yzx + 33.33 );
  return fract( ( q.x + q.y ) * q.z );
}
float gnoise( vec2 p, float period ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
  float a = dot( hash2( mod( i, period ) ) * 2.0 - 1.0, f );
  float b = dot( hash2( mod( i + vec2( 1.0, 0.0 ), period ) ) * 2.0 - 1.0, f - vec2( 1.0, 0.0 ) );
  float c = dot( hash2( mod( i + vec2( 0.0, 1.0 ), period ) ) * 2.0 - 1.0, f - vec2( 0.0, 1.0 ) );
  float d = dot( hash2( mod( i + vec2( 1.0, 1.0 ), period ) ) * 2.0 - 1.0, f - vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ) * 1.6;
}
float fbm( vec2 uv, float period ) {
  float s = 0.0;
  float a = 0.5;
  for ( int k = 0; k < 4; k++ ) {
    s += a * gnoise( uv * period, period );
    period *= 2.0;
    a *= 0.5;
  }
  return s;
}
float smax( float a, float b, float k ) {
  float h = clamp( 0.5 + 0.5 * ( b - a ) / k, 0.0, 1.0 );
  return mix( a, b, h ) + k * h * ( 1.0 - h );
}
vec2 blobs( vec2 uv, float cells, vec2 warp, float chance, vec2 radius, vec2 tall, float salt ) {
  float metres = 64.0 / cells;
  vec2 p = uv * cells + warp;
  vec2 i = floor( p );
  vec2 f = fract( p );
  float field = -4.0;
  float top = 0.0;
  for ( int y = -2; y <= 2; y++ ) {
    for ( int x = -2; x <= 2; x++ ) {
      vec2 o = vec2( float( x ), float( y ) );
      vec2 c = mod( i + o, cells );
      float region = clamp( 0.5 + 0.8 * gnoise( c / cells * 3.0, 3.0 ), 0.0, 1.0 );
      if ( hash1( c + salt + 7.1 ) > chance * mix( 0.35, 1.6, region ) ) continue;
      vec2 jit = hash2( c + salt );
      float r = mix( radius.x, radius.y, hash1( c + salt + 3.7 ) );
      float ang = ( hash1( c + salt + 5.3 ) - 0.5 ) * 1.4;
      vec2 ax = vec2( cos( ang ), sin( ang ) );
      vec2 d = o + 0.1 + 0.8 * jit - f;
      float el = mix( 1.0, 1.6, hash1( c + salt + 9.9 ) );
      float dist = length( vec2( dot( d, ax ) / el, dot( d, vec2( -ax.y, ax.x ) ) ) );
      field = max( field, ( r - dist ) * metres );
      float k = clamp( 1.0 - dist / r, 0.0, 1.0 );
      top = max( top, sqrt( k * ( 2.0 - k ) ) * mix( tall.x, tall.y, hash1( c + salt + 2.3 ) ) );
    }
  }
  return vec2( field, top );
}
void main() {
  vec2 uv = vUv;
  vec2 warp = vec2( fbm( uv, 6.0 ), fbm( uv + vec2( 0.37, 0.71 ), 6.0 ) ) * 0.6;
  vec2 m = blobs( uv, MAIN_CELLS, warp, 0.25, vec2( 0.24, 0.5 ), vec2( 0.4, 1.0 ), 0.0 );
  vec2 warp2 = vec2( fbm( uv + vec2( 0.13, 0.29 ), 16.0 ), fbm( uv + vec2( 0.53, 0.19 ), 16.0 ) ) * 0.5;
  vec2 s = blobs( uv, SUB_CELLS, warp2, 0.8, vec2( 0.3, 0.62 ), vec2( 0.25, 0.6 ), 41.0 );
  float near = clamp( ( m.x + 0.35 ) / 0.35, 0.0, 1.0 );
  float field = smax( m.x, s.x - ( 1.0 - near ) * 2.0, 0.1 );
  float top = max( m.y, s.y * near * clamp( m.y * 3.0 + near * 0.3, 0.0, 1.0 ) );
  top *= mix( 0.8, 1.1, clamp( 0.5 + fbm( uv + 0.61, 8.0 ), 0.0, 1.0 ) );
  gl_FragColor = vec4( clamp( field, -4.0, 2.0 ), clamp( top, 0.0, 1.0 ), 0.0, 1.0 );
}`;

const RESOLVE_FRAGMENT = `uniform sampler2D uMarch;
uniform sampler2D uHistory;
uniform mat4 uCloudInvProj;
uniform mat4 uCloudCamera;
uniform mat4 uPrevViewProj;
uniform vec2 uOffset;
uniform float uValid;
varying vec2 vUv;
void main() {
  ivec2 px = ivec2( gl_FragCoord.xy );
  ivec2 cell = px / 2;
  ivec2 parity = px - cell * 2;
  if ( parity == ivec2( uOffset ) ) {
    gl_FragColor = texelFetch( uMarch, cell, 0 );
    return;
  }
  vec4 view = uCloudInvProj * vec4( vUv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 dir = mat3( uCloudCamera ) * ( view.xyz / view.w );
  vec4 clip = uPrevViewProj * vec4( dir, 0.0 );
  vec2 prev = clip.xy / max( clip.w, 1e-6 ) * 0.5 + 0.5;
  bool inside = clip.w > 0.0 && prev.x >= 0.0 && prev.y >= 0.0 && prev.x <= 1.0 && prev.y <= 1.0;
  gl_FragColor = uValid > 0.5 && inside ? texture2D( uHistory, prev ) : texture2D( uMarch, vUv );
}`;

const CLOUD_HEADER = `uniform float uCumulus;
uniform float uCloudBase;
uniform float uCloudDepth;
uniform vec2 uCloudShift;
uniform vec3 uCloudNight;
uniform vec3 uCloudWarm;
uniform vec3 uCloudAmbient;
uniform float uCloudPixel;
uniform sampler2D uCloudWeather;
uniform sampler3D uCloudDetail;
#ifndef CLOUD_PASS
uniform sampler2D uCloudMap;
uniform vec4 uCloudView;
#endif
const float CU_SPAN = 64000.0;
const float CU_TEXEL = 62.5;
const float CU_DETAIL = 1400.0;
const float CU_DETAIL_TEXEL = 16.8;
const float CU_EARTH = 6371000.0;
const float CU_SIGMA = 0.014;
const float CU_FAR = 80000.0;
const float CU_SOFT = 120.0;
const float CU_SOFT_BASE = 60.0;
const float CU_ROUND = 220.0;
const float CU_BILLOW = 260.0;
const float CU_TUCK = 180.0;
const vec2 CU_WIND = vec2( 3.0, 1.2 );
const float SUN_CLAMP = 24.0;
float cuAlt( float t, float dy ) {
  return t * dy + t * t / ( 2.0 * CU_EARTH );
}
float cuDistance( float a, float dy ) {
  return 2.0 * a / ( sqrt( dy * dy + 2.0 * a / CU_EARTH ) + dy );
}
vec2 cuWeather( vec2 world, float lod ) {
  return textureLod( uCloudWeather, world / CU_SPAN, max( lod, 0.0 ) ).rg;
}
float cuTop( vec2 w ) {
  return w.y * uCumulus * 2.0;
}
float cuInside( vec2 w, float h ) {
  float dl = w.x * 1000.0 - CU_TUCK * ( 1.0 - smoothstep( 0.0, 380.0, h * uCloudDepth ) );
  float dv = ( cuTop( w ) - h ) * uCloudDepth;
  float k = clamp( 0.5 + 0.5 * ( dv - dl ) / CU_ROUND, 0.0, 1.0 );
  return mix( dv, dl, k ) - CU_ROUND * k * ( 1.0 - k );
}
float cuShape( vec2 w, float h ) {
  return clamp( cuInside( w, h ) / CU_SOFT, 0.0, 1.0 ) * clamp( h * uCloudDepth / CU_SOFT_BASE, 0.0, 1.0 );
}
float cuDensity( vec3 p, vec2 w, float h, float lod ) {
  float inside = cuInside( w, h );
  if ( inside < -CU_BILLOW * 0.6 || h <= 0.0 ) return 0.0;
  vec3 q = p / CU_DETAIL;
  float big = textureLod( uCloudDetail, q * 0.55, lod - 1.25 ).r;
  float top = cuTop( w );
  inside += CU_BILLOW * 2.0 * ( big - 0.45 ) * smoothstep( 0.05, 0.3, top );
  float foot = exp2( lod ) * CU_DETAIL_TEXEL;
  float s = clamp( inside / max( CU_SOFT, foot * 3.0 ), 0.0, 1.0 ) * clamp( ( h * uCloudDepth + 60.0 * ( big - 0.45 ) ) / max( CU_SOFT_BASE, foot * 2.5 ), 0.0, 1.0 );
  if ( s <= 0.0 ) return 0.0;
  float fine = textureLod( uCloudDetail, q * 1.15 + vec3( 0.37, 0.11, 0.73 ), lod + 1.0 ).r;
  float e = mix( 0.2, 0.38, clamp( h / max( top, 1e-3 ), 0.0, 1.0 ) ) * ( 1.0 - fine );
  return clamp( ( s - e ) / ( 1.0 - e ), 0.0, 1.0 );
}
float cuPhase( float c, float g ) {
  float g2 = g * g;
  return ( 1.0 - g2 ) / pow( 1.0 + g2 - 2.0 * g * c, 1.5 );
}
float cuHeight( float t, float dy ) {
  return ( cuAlt( t, dy ) + cameraPosition.y - uCloudBase ) / uCloudDepth;
}
float cuDensityAt( vec2 origin, vec3 dir, float t, float lodW, float lodD ) {
  vec2 world = origin + dir.xz * t;
  float h = cuHeight( t, dir.y );
  return cuDensity( vec3( world.x, h * uCloudDepth + uCloudBase, world.y ), cuWeather( world, lodW ), h, lodD );
}
#ifdef CLOUD_PASS
vec4 yerevanCumulus( vec3 dir, vec3 skyColor ) {
  vec4 none = vec4( 0.0, 0.0, 0.0, 1.0 );
  if ( uCumulus <= 0.0 || dir.y <= 0.008 ) return none;
  float aBase = uCloudBase - cameraPosition.y;
  if ( aBase <= 1.0 ) return none;
  float tBase = cuDistance( aBase, dir.y );
  float tTop = min( cuDistance( aBase + uCloudDepth, dir.y ), CU_FAR );
  if ( tBase >= tTop ) return none;
  vec2 origin = cameraPosition.xz + uCloudShift + CU_WIND * time;
  float horiz = max( length( dir.xz ), 0.05 );
  float lodW0 = log2( uCloudPixel / sqrt( max( dir.y, 0.03 ) ) / CU_TEXEL );
  float lodD0 = log2( uCloudPixel / CU_DETAIL_TEXEL );
  vec3 sunDir = vSunDirection;
  float cosV = dot( dir, sunDir );
  float ph0 = mix( cuPhase( cosV, 0.72 ), cuPhase( cosV, -0.2 ), 0.42 );
  float ph1 = mix( cuPhase( cosV, 0.36 ), cuPhase( cosV, -0.1 ), 0.42 );
  float ph2 = mix( cuPhase( cosV, 0.18 ), cuPhase( cosV, -0.05 ), 0.42 );
  float sunHigh = clamp( sunDir.y, 0.0, 1.0 );
  vec3 sunC = vSunE * vSunFex * 0.034 * uCloudWarm;
  vec3 night = uCloudNight / uSkyGain;
  vec3 skyBehind = skyColor + yerevanNightSky( dir ) / uSkyGain;
  vec3 bounce = sunC * vec3( 0.12, 0.1, 0.08 ) * sunHigh;
  float t = tBase;
  float tPrev = t;
  float T = 1.0;
  vec3 acc = vec3( 0.0 );
  float tSum = 0.0;
  float wSum = 0.0;
  float settled = 0.0;
  float run = 0.0;
  for ( int i = 0; i < 72; i++ ) {
    if ( t > tTop || T < 0.02 ) break;
    float lt = log2( t );
    float lodW = lodW0 + lt;
    float lodD = lodD0 + lt;
    float fine = clamp( t * 0.008, 30.0, 300.0 );
    vec2 world = origin + dir.xz * t;
    float h = cuHeight( t, dir.y );
    vec2 w = cuWeather( world, lodW );
    float top = cuTop( w );
    float inside = cuInside( w, h );
    if ( inside < -CU_BILLOW * 0.6 ) {
      float skip = ( -w.x * 1000.0 - CU_BILLOW * 0.6 ) * 0.8 / horiz;
      tPrev = t;
      t += max( fine * 1.5, skip );
      continue;
    }
    vec3 p = vec3( world.x, h * uCloudDepth + uCloudBase, world.y );
    float dens = cuDensity( p, w, h, lodD );
    if ( dens <= 0.0 ) {
      tPrev = t;
      t += fine;
      continue;
    }
    if ( t > settled && tPrev >= 0.0 ) {
      settled = t + 1.0;
      float lo = max( tPrev, t - fine * 2.0 );
      float hi = t;
      for ( int k = 0; k < 4; k++ ) {
        float tm = 0.5 * ( lo + hi );
        if ( cuDensityAt( origin, dir, tm, lodW, lodD ) > 0.0 ) {
          hi = tm;
        } else {
          lo = tm;
        }
      }
      run = 0.0;
      if ( hi < t - 1.0 ) {
        tPrev = lo;
        t = hi;
        continue;
      }
    }
    float dt = fine * min( 1.0, 0.3 + 0.25 * run );
    run += 1.0;
    float hr = clamp( h / max( top, 1e-3 ), 0.0, 1.0 );
    if ( dens > 0.003 ) {
      float tau = 0.0;
      float reach = 0.0;
      float len = 60.0;
      int taps = t < 24000.0 ? 4 : 3;
      for ( int k = 0; k < 4; k++ ) {
        if ( k >= taps ) break;
        reach += len * 0.5;
        vec3 q = p + sunDir * reach;
        float hq = ( q.y - uCloudBase ) / uCloudDepth;
        vec2 wq = cuWeather( q.xz, lodW + 0.5 );
        tau += ( k == 0 ? cuDensity( q, wq, hq, lodD + 0.5 ) : cuShape( wq, hq ) * 0.8 ) * len;
        reach += len * 0.5;
        len *= 2.0;
      }
      tau *= CU_SIGMA * 1.8;
      float direct = ph0 * exp( -tau ) + 0.5 * ph1 * exp( -0.4 * tau ) + 0.25 * ph2 * exp( -0.16 * tau );
      float powder = 1.0 - 0.45 * exp( -dens * 6.0 ) * ( 0.5 - 0.5 * cosV );
      float above = max( top - h, 0.0 ) * uCloudDepth;
      float skyAccess = exp( -above * 0.0012 );
      float low = 1.0 - hr;
      vec3 light = sunC * direct * powder + uCloudAmbient * ( 0.3 + 0.85 * skyAccess ) * ( 1.0 - 0.6 * uNight ) + bounce * low * low;
      light += skyBehind * uNight * ( 0.85 + 0.15 * low ) + night * ( 0.2 + 0.8 * low * low );
      float stepT = exp( -dens * CU_SIGMA * dt );
      float wgt = T * ( 1.0 - stepT );
      acc += light * wgt;
      tSum += t * wgt;
      wSum += wgt;
      T *= stepT;
    }
    tPrev = -1.0;
    t += dt;
  }
  float alpha = 1.0 - T;
  if ( alpha <= 0.003 ) return none;
  vec3 cloud = acc / alpha;
  float tHit = tSum / max( wSum, 1e-5 );
  float air = 1.0 - exp( -tHit / 32000.0 );
  cloud = mix( cloud, skyBehind * 1.03, air );
  alpha *= smoothstep( 0.008, 0.05, dir.y );
  return vec4( cloud * alpha, 1.0 - alpha );
}
#else
vec4 cuUpsample( vec2 uv ) {
  vec2 size = vec2( textureSize( uCloudMap, 0 ) );
  vec2 pos = uv * size;
  vec2 p1 = floor( pos - 0.5 ) + 0.5;
  vec2 f = pos - p1;
  vec2 w0 = f * ( -0.5 + f * ( 1.0 - 0.5 * f ) );
  vec2 w1 = 1.0 + f * f * ( -2.5 + 1.5 * f );
  vec2 w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) );
  vec2 w3 = f * f * ( -0.5 + 0.5 * f );
  vec2 w12 = w1 + w2;
  vec2 q0 = ( p1 - 1.0 ) / size;
  vec2 q3 = ( p1 + 2.0 ) / size;
  vec2 q12 = ( p1 + w2 / w12 ) / size;
  vec4 c = texture2D( uCloudMap, vec2( q12.x, q0.y ) ) * ( w12.x * w0.y );
  c += texture2D( uCloudMap, vec2( q0.x, q12.y ) ) * ( w0.x * w12.y );
  c += texture2D( uCloudMap, q12 ) * ( w12.x * w12.y );
  c += texture2D( uCloudMap, vec2( q3.x, q12.y ) ) * ( w3.x * w12.y );
  c += texture2D( uCloudMap, vec2( q12.x, q3.y ) ) * ( w12.x * w3.y );
  return c / ( w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y );
}
vec3 yerevanCumulus( vec3 color ) {
  if ( uCumulus <= 0.0 ) return color;
  vec4 c = cuUpsample( ( gl_FragCoord.xy - uCloudView.xy ) * uCloudView.zw );
  return color * clamp( c.a, 0.0, 1.0 ) + max( c.rgb, vec3( 0.0 ) );
}
#endif
void main() {`;

const CLOUD_PATCHES = [
  [/void main\(\) \{/, CLOUD_HEADER],
  ['gl_FragColor = vec4( texColor * uSkyGain, 1.0 );', `#ifdef CLOUD_PASS
gl_FragColor = yerevanCumulus( direction, skyInscatter + L0 * 0.04 );
#else
texColor = yerevanCumulus( texColor );
gl_FragColor = vec4( min( texColor * uSkyGain, vec3( SUN_CLAMP ) ), 1.0 );
#endif`]
];

const CLAMP_PATCHES = [
  ['gl_FragColor = vec4( texColor * uSkyGain, 1.0 );', 'gl_FragColor = vec4( min( texColor * uSkyGain, vec3( 24.0 ) ), 1.0 );']
];

const PASS_VERTEX_PATCHES = [
  [/void main\(\) \{/, 'uniform mat4 uCloudInvProj;\nuniform mat4 uCloudCamera;\nuniform vec2 uCloudJitter;\nvoid main() {'],
  ['vec4 worldPosition = modelMatrix * vec4( position, 1.0 );', 'vec4 cloudView = uCloudInvProj * vec4( position.xy + uCloudJitter, 1.0, 1.0 );\n\t\t\tvec4 worldPosition = vec4( cameraPosition + mat3( uCloudCamera ) * ( cloudView.xyz / cloudView.w ), 1.0 );'],
  ['gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );', 'gl_Position = vec4( position.xy, 0.0, 1.0 );']
];

function worleyOctave(out, size, cells, seed, weight) {
  const points = new Float32Array(cells * cells * cells * 3);
  for (let z = 0; z < cells; z++) {
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const i = ((z * cells + y) * cells + x) * 3;
        points[i] = x + hashUnit(x + y * 31, z, seed);
        points[i + 1] = y + hashUnit(x + y * 31, z, seed + 1);
        points[i + 2] = z + hashUnit(x + y * 31, z, seed + 2);
      }
    }
  }
  const scale = cells / size;
  for (let z = 0; z < size; z++) {
    const pz = (z + 0.5) * scale;
    const cz = Math.floor(pz);
    for (let y = 0; y < size; y++) {
      const py = (y + 0.5) * scale;
      const cy = Math.floor(py);
      for (let x = 0; x < size; x++) {
        const px = (x + 0.5) * scale;
        const cx = Math.floor(px);
        let best = 9;
        for (let dz = -1; dz <= 1; dz++) {
          const nz = cz + dz;
          const wz = ((nz % cells) + cells) % cells;
          const oz = nz - wz;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            const wy = ((ny % cells) + cells) % cells;
            const oy = ny - wy;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx;
              const wx = ((nx % cells) + cells) % cells;
              const ox = nx - wx;
              const j = ((wz * cells + wy) * cells + wx) * 3;
              const ex = points[j] + ox - px;
              const ey = points[j + 1] + oy - py;
              const ez = points[j + 2] + oz - pz;
              const d = ex * ex + ey * ey + ez * ez;
              if (d < best) {
                best = d;
              }
            }
          }
        }
        out[(z * size + y) * size + x] += weight * Math.max(0, 1 - Math.sqrt(best));
      }
    }
  }
}

function cloudDetailTexture() {
  if (detailTexture) {
    return detailTexture;
  }
  const size = DETAIL_SIZE;
  const field = new Float32Array(size * size * size);
  for (const octave of DETAIL_OCTAVES) {
    worleyOctave(field, size, octave.cells, octave.seed, octave.weight);
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of field) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const data = new Uint8Array(field.length);
  for (let i = 0; i < field.length; i++) {
    data[i] = Math.round(((field[i] - lo) / (hi - lo)) * 255);
  }
  const texture = new Data3DTexture(data, size, size, size);
  texture.format = RedFormat;
  texture.type = UnsignedByteType;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.wrapR = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  detailTexture = texture;
  return texture;
}

function fullScreenTriangle() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return geometry;
}

function cloudTarget() {
  return new WebGLRenderTarget(1, 1, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
}

class CloudLayer {
  constructor(sky) {
    this.uniforms = sky.material.uniforms;
    this.size = new Vector2();
    this.baked = false;
    this.valid = false;
    this.frame = 0;
    this.current = 0;
    this.lastPosition = new Vector3();
    this.march = cloudTarget();
    this.history = [cloudTarget(), cloudTarget()];
    this.weather = new WebGLRenderTarget(WEATHER_SIZE, WEATHER_SIZE, {
      type: HalfFloatType,
      format: RGBAFormat,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping
    });
    this.uniforms.uCloudWeather.value = this.weather.texture;
    this.uniforms.uCloudMap.value = this.history[0].texture;
    const geometry = fullScreenTriangle();
    this.material = new ShaderMaterial({
      uniforms: this.uniforms,
      defines: { CLOUD_PASS: '' },
      vertexShader: patchShader(Sky.SkyShader.vertexShader, PASS_VERTEX_PATCHES, 'Cloud pass'),
      fragmentShader: sky.material.fragmentShader,
      depthTest: false,
      depthWrite: false,
      blending: NoBlending,
      toneMapped: false
    });
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.resolveUniforms = {
      uMarch: { value: this.march.texture },
      uHistory: { value: this.history[1].texture },
      uCloudInvProj: this.uniforms.uCloudInvProj,
      uCloudCamera: this.uniforms.uCloudCamera,
      uPrevViewProj: { value: new Matrix4() },
      uOffset: { value: new Vector2() },
      uValid: { value: 0 }
    };
    this.resolveMesh = new Mesh(geometry, new ShaderMaterial({ uniforms: this.resolveUniforms, vertexShader: TRIANGLE_VERTEX, fragmentShader: RESOLVE_FRAGMENT, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false }));
    this.resolveMesh.frustumCulled = false;
    this.bakeMesh = new Mesh(geometry, new ShaderMaterial({ vertexShader: TRIANGLE_VERTEX, fragmentShader: WEATHER_FRAGMENT, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false }));
    this.bakeMesh.frustumCulled = false;
    this.flatCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  bake(renderer) {
    renderer.setRenderTarget(this.weather);
    renderer.render(this.bakeMesh, this.flatCamera);
    this.baked = true;
  }

  resize(width, height) {
    if (width === this.history[0].width && height === this.history[0].height) {
      return;
    }
    this.history[0].setSize(width, height);
    this.history[1].setSize(width, height);
    this.march.setSize(width / 2, height / 2);
    this.valid = false;
  }

  render(renderer, camera) {
    if (this.uniforms.uCumulus.value <= 0) {
      this.valid = false;
      return;
    }
    const previous = renderer.getRenderTarget();
    if (!this.baked) {
      this.bake(renderer);
    }
    renderer.getDrawingBufferSize(this.size);
    const width = 2 * Math.max(1, Math.ceil(this.size.x * CLOUD_SCALE * 0.5));
    const height = 2 * Math.max(1, Math.ceil(this.size.y * CLOUD_SCALE * 0.5));
    this.resize(width, height);
    if (this.lastPosition.distanceToSquared(camera.position) > CLOUD_CUT * CLOUD_CUT) {
      this.valid = false;
    }
    this.lastPosition.copy(camera.position);
    const offset = CLOUD_JITTER[this.frame % CLOUD_JITTER.length];
    this.uniforms.uCloudJitter.value.set((offset[0] - 0.5) * 2 / width, (offset[1] - 0.5) * 2 / height);
    this.uniforms.uCloudPixel.value = 2 / (camera.projectionMatrix.elements[5] * height);
    this.uniforms.uCloudInvProj.value.copy(camera.projectionMatrixInverse);
    this.uniforms.uCloudCamera.value.copy(camera.matrixWorld);
    renderer.setRenderTarget(this.march);
    renderer.render(this.mesh, camera);
    const target = this.history[this.current];
    this.resolveUniforms.uHistory.value = this.history[1 - this.current].texture;
    this.resolveUniforms.uOffset.value.set(offset[0], offset[1]);
    this.resolveUniforms.uValid.value = this.valid ? 1 : 0;
    renderer.setRenderTarget(target);
    renderer.render(this.resolveMesh, this.flatCamera);
    renderer.setRenderTarget(previous);
    this.uniforms.uCloudMap.value = target.texture;
    this.resolveUniforms.uPrevViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.current = 1 - this.current;
    this.frame++;
    this.valid = true;
  }
}

function addCloudUniforms(uniforms) {
  uniforms.cloudCoverage.value = 0;
  uniforms.uCumulus = { value: 0 };
  uniforms.uCloudBase = { value: CLOUD_BASE };
  uniforms.uCloudDepth = { value: CLOUD_DEPTH };
  uniforms.uCloudShift = { value: new Vector2(CLOUD_SHIFT[0], CLOUD_SHIFT[1]) };
  uniforms.uCloudNight = { value: new Color(0, 0, 0) };
  uniforms.uCloudWarm = { value: new Color(1, 1, 1) };
  uniforms.uCloudAmbient = { value: new Color(0, 0, 0) };
  uniforms.uCloudPixel = { value: 0.001 };
  uniforms.uCloudWeather = { value: null };
  uniforms.uCloudDetail = { value: cloudDetailTexture() };
  uniforms.uCloudMap = { value: null };
  uniforms.uCloudView = { value: new Vector4(0, 0, 1, 1) };
  uniforms.uCloudInvProj = { value: new Matrix4() };
  uniforms.uCloudCamera = { value: new Matrix4() };
  uniforms.uCloudJitter = { value: new Vector2() };
}

function trackViewport(material) {
  const viewport = new Vector4();
  const view = material.uniforms.uCloudView.value;
  const base = material.onBeforeRender;
  material.onBeforeRender = function onBeforeRender(renderer, scene, camera, geometry, object, group) {
    base.call(this, renderer, scene, camera, geometry, object, group);
    renderer.getCurrentViewport(viewport);
    view.set(viewport.x, viewport.y, 1 / Math.max(1, viewport.z), 1 / Math.max(1, viewport.w));
  };
}

export function configureSkyClouds(sky, visible) {
  const material = sky.material;
  if (!visible) {
    material.uniforms.cloudCoverage.value = 0;
    material.fragmentShader = patchShader(material.fragmentShader, CLAMP_PATCHES, 'Cloud');
    return;
  }
  addCloudUniforms(material.uniforms);
  material.fragmentShader = patchShader(material.fragmentShader, CLOUD_PATCHES, 'Cloud');
  trackViewport(material);
  sky.userData.cloudLayer = new CloudLayer(sky);
  setSkyCloudsEnabled(sky, true);
}

export function setSkyCloudsEnabled(sky, on) {
  if (sky.material.uniforms.uCumulus) {
    sky.material.uniforms.uCumulus.value = on ? CLOUD_COVERAGE : 0;
  }
}

export function renderSkyClouds(sky, renderer, camera) {
  const layer = sky.userData.cloudLayer;
  if (!layer) {
    return;
  }
  if (sky.visible) {
    layer.render(renderer, camera);
  } else {
    layer.valid = false;
  }
}

export function setCloudLight(sky, night, warm, ambient, gain) {
  const uniforms = sky.material.uniforms;
  uniforms.uCloudNight.value.copy(CITY_GLOW).multiplyScalar(night);
  uniforms.uCloudWarm.value.copy(WHITE).lerp(WARM_CLOUD, warm);
  if (ambient) {
    uniforms.uCloudAmbient.value.copy(ambient).multiplyScalar(1 / gain);
  }
}
