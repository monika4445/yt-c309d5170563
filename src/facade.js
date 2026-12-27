import { Color, MeshStandardMaterial, ShaderChunk } from 'three';
import { patchShader } from './shaderpatch.js';

const VERTEX_HEADER = `#include <common>
#ifndef USE_UV1
attribute vec2 uv1;
#endif
varying vec2 vFcUv;
flat varying vec4 vFcShape;
flat varying vec4 vFcWin;
flat varying vec4 vFcZone;
flat varying vec4 vFcKind;
float fcRand( float s, float k ) {
  return fract( sin( s * 157.31 + k * 11.13 ) * 43758.5453 );
}`;

const VERTEX_BODY = `#include <begin_vertex>
vFcUv = uv;
float fcHq = floor( uv1.x / 8192.0 );
float fcH = fcHq * 0.25;
float fcLen = ( uv1.x - fcHq * 8192.0 ) * 0.25;
float fcFlags = floor( uv1.y );
float fcSeed = uv1.y - fcFlags;
float fcShop = mod( fcFlags, 2.0 );
float fcStyle = floor( fcFlags * 0.5 );
float r1 = fcRand( fcSeed, 1.0 );
float r2 = fcRand( fcSeed, 2.0 );
float r3 = fcRand( fcSeed, 3.0 );
float r4 = fcRand( fcSeed, 4.0 );
float r5 = fcRand( fcSeed, 5.0 );
float r6 = fcRand( fcSeed, 6.0 );
float r7 = fcRand( fcSeed, 7.0 );
float fcFloorH = 3.0;
float fcSpacing = 3.2;
float fcWinW = 1.4;
float fcWinH = 1.6;
float fcSill = 0.85;
float fcGround = 0.8;
float fcCorn = 0.6;
float fcPair = 0.0;
float fcDepth = 0.2;
if ( fcStyle < 0.5 ) {
  fcFloorH = 3.5 + 0.45 * r1;
  fcSpacing = 3.0 + 0.9 * r2;
  fcWinW = 1.2 + 0.35 * r3;
  fcWinH = 1.95 + 0.35 * r4;
  fcSill = 0.8 + 0.1 * r5;
  fcGround = 4.3 + 0.6 * r5;
  fcCorn = 0.95 + 0.4 * r6;
  fcPair = step( r7, 0.28 );
  fcDepth = 0.3;
} else if ( fcStyle < 1.5 ) {
  fcFloorH = 3.0 + 0.3 * r1;
  fcSpacing = 2.8 + 1.0 * r2;
  fcWinW = 1.45 + 0.55 * r3;
  fcWinH = 1.5 + 0.3 * r4;
  fcGround = 3.8 + 0.6 * r5;
  fcCorn = 0.5 + 0.3 * r6;
  fcPair = step( r7, 0.18 );
  fcDepth = 0.22;
} else if ( fcStyle < 2.5 ) {
  fcFloorH = 2.8 + 0.12 * r1;
  fcSpacing = 3.0 + 0.6 * r2;
  fcWinW = 1.35 + 0.35 * r3;
  fcWinH = 1.45;
  fcGround = fcShop > 0.5 ? 4.0 : 1.0;
  fcCorn = 0.6;
  fcDepth = 0.16;
} else {
  fcFloorH = 3.0 + 0.3 * r1;
  fcSpacing = 3.0 + 1.5 * r2;
  fcWinW = 1.05 + 0.35 * r3;
  fcWinH = 1.4 + 0.25 * r4;
  fcSill = 0.9;
  fcGround = fcShop > 0.5 ? 3.8 : 0.5;
  fcCorn = 0.35;
  fcDepth = 0.18;
}
if ( fcH < 0.1 ) {
  fcH = 1000.0;
}
float fcAvail = fcH - fcCorn - fcGround;
float fcNF = floor( fcAvail / fcFloorH + 0.35 );
if ( fcNF < 1.0 ) {
  fcNF = 0.0;
  fcGround = max( fcH - fcCorn, 0.5 );
} else {
  fcFloorH = fcAvail / fcNF;
}
fcSill = min( fcSill, fcFloorH * 0.3 );
fcWinH = min( fcWinH, fcFloorH - fcSill - 0.32 );
float fcNB = fcLen > 1.8 ? max( 1.0, floor( fcLen / ( fcPair > 0.5 ? fcSpacing * 1.35 : fcSpacing ) + 0.3 ) ) : 0.0;
float fcBay = fcNB > 0.5 ? fcLen / fcNB : fcSpacing;
if ( fcLen < 0.1 ) {
  fcNB = 100000.0;
}
float fcOff = 0.0;
if ( fcPair > 0.5 ) {
  fcWinW *= 0.72;
  fcOff = fcWinW * 0.5 + 0.24;
}
fcWinW = min( fcWinW, fcBay - 0.7 );
vFcShape = vec4( fcH, fcLen, fcBay, fcNB );
vFcWin = vec4( fcWinW, fcWinH, fcSill, fcFloorH );
vFcZone = vec4( fcGround, fcNF, fcCorn, fcSeed );
vFcKind = vec4( fcStyle, fcShop, fcOff, fcDepth );`;

const FRAGMENT_HEADER = `#include <common>
uniform sampler2D uFcStone;
uniform sampler2D uFcDetail;
varying vec2 vFcUv;
flat varying vec4 vFcShape;
flat varying vec4 vFcWin;
flat varying vec4 vFcZone;
flat varying vec4 vFcKind;
float fcHash( vec3 p ) {
  return fract( sin( dot( p, vec3( 12.9898, 78.233, 37.719 ) ) ) * 43758.5453 );
}
float fcBox( vec2 p, vec2 h, float w ) {
  vec2 d = clamp( ( h - abs( p ) ) / w + 0.5, 0.0, 1.0 );
  return d.x * d.y;
}
float fcIbox( float x, float p, float a, float b ) {
  float k = floor( x / p );
  return k * ( b - a ) + clamp( x - k * p - a, 0.0, b - a );
}
float fcCover( float x, float w, float p, float a, float b ) {
  float h = max( w, 1e-3 ) * 0.5;
  return ( fcIbox( x + h, p, a, b ) - fcIbox( x - h, p, a, b ) ) / ( 2.0 * h );
}
float fcBand( float x, float a, float b, float w ) {
  return clamp( ( x - a ) / w + 0.5, 0.0, 1.0 ) * clamp( ( b - x ) / w + 0.5, 0.0, 1.0 );
}
vec3 fcRoom( vec2 q, vec2 room, vec3 r, float h, float shop, out float lamp ) {
  vec3 p = vec3( clamp( q / room, 0.02, 0.98 ), 0.0 );
  vec3 d = vec3( r.x / room.x, r.y / room.y, r.z / 4.5 );
  vec3 sg = vec3( d.x >= 0.0 ? 1.0 : - 1.0, d.y >= 0.0 ? 1.0 : - 1.0, 1.0 );
  vec3 da = max( abs( d ), vec3( 1e-4 ) );
  vec3 t = ( step( vec3( 0.0 ), sg ) - p ) * sg / da;
  float tm = min( min( t.x, t.y ), t.z );
  vec3 hp = p + d * tm;
  vec3 wall = mix( vec3( 0.66, 0.6, 0.52 ), vec3( 0.56, 0.6, 0.6 ), step( 0.6, h ) ) * ( 0.75 + 0.35 * fract( h * 7.31 ) );
  vec3 col = wall * 0.8;
  float shade = 0.62;
  lamp = 0.0;
  if ( tm == t.z ) {
    col = wall;
    shade = 0.5;
    float f = 0.2 + 0.6 * fract( h * 13.7 );
    col *= 1.0 - 0.55 * step( abs( hp.x - f ), 0.16 + 0.1 * fract( h * 3.3 ) ) * step( hp.y, 0.62 );
    col *= 1.0 - 0.3 * step( 0.5, fract( h * 5.1 ) ) * step( abs( hp.x - 1.0 + f ), 0.12 ) * step( abs( hp.y - 0.62 ), 0.12 );
    if ( shop > 0.5 ) {
      vec2 cell = floor( vec2( hp.x * 14.0, hp.y * 6.0 ) );
      float item = fract( sin( dot( cell, vec2( 12.9898, 78.233 ) ) + h * 17.0 ) * 43758.5453 );
      vec3 goods = mix( vec3( 0.7, 0.25, 0.15 ), vec3( 0.2, 0.35, 0.6 ), fract( item * 3.7 ) ) * ( 0.4 + 0.8 * fract( item * 7.3 ) );
      float shelf = step( 0.88, fract( hp.y * 6.0 ) );
      col = mix( goods, vec3( 0.85 ), shelf ) * step( hp.y, 0.85 ) + col * step( 0.85, hp.y );
      shade = 0.8;
    }
  } else if ( tm == t.y ) {
    if ( sg.y > 0.0 ) {
      col = vec3( 0.8, 0.78, 0.74 );
      shade = 0.72;
      lamp = 1.0 - smoothstep( 0.0, 0.35, length( hp.xz - vec2( 0.5, 0.45 ) ) );
    } else {
      col = mix( vec3( 0.3, 0.19, 0.11 ), vec3( 0.42, 0.4, 0.37 ), step( 0.5, fract( h * 3.1 ) ) );
      shade = 0.55;
    }
  }
  return col * shade * mix( 1.0, 0.32, hp.z );
}`;

const FRAGMENT_BODY = `vec3 fcN = normalize( vNormal );
vec3 fcB = normalize( viewMatrix[ 1 ].xyz );
vec3 fcT = normalize( cross( fcB, fcN ) );
vec3 fcV = normalize( - vViewPosition );
vec3 fcR = vec3( dot( fcV, fcT ), dot( fcV, fcB ), max( - dot( fcV, fcN ), 0.03 ) );
vec3 fcL = vec3( 0.0, 0.7, 0.7 );
#if NUM_DIR_LIGHTS > 0
fcL = vec3( dot( directionalLights[ 0 ].direction, fcT ), dot( directionalLights[ 0 ].direction, fcB ), dot( directionalLights[ 0 ].direction, fcN ) );
#endif
vec2 fcLs = fcL.xy / max( fcL.z, 0.05 );
float fcLit = smoothstep( 0.0, 0.05, fcL.z );
vec2 fcP = vFcUv;
float fcPx = max( max( fwidth( fcP.x ), fwidth( fcP.y ) ), 1e-4 );
float fcHgt = vFcShape.x;
float fcBay = vFcShape.z;
float fcNB = vFcShape.w;
float fcWinW = vFcWin.x;
float fcWinH = vFcWin.y;
float fcSill = vFcWin.z;
float fcFloor = vFcWin.w;
float fcGround = vFcZone.x;
float fcNF = vFcZone.y;
float fcCorn = vFcZone.z;
float fcSeed = vFcZone.w;
float fcStyle = vFcKind.x;
float fcShop = vFcKind.y;
float fcPair = vFcKind.z;
float fcDepth = vFcKind.w;
bool fcClassic = fcStyle < 0.5;
bool fcModern = fcStyle > 0.5 && fcStyle < 1.5;
bool fcPanel = fcStyle > 1.5 && fcStyle < 2.5;
bool fcHouse = fcStyle > 2.5;
bool fcTall = fcGround > 2.5;
float fcDet = 1.0 - smoothstep( 0.035, 0.09, fcPx );
float fcVis = 1.0 - smoothstep( 0.13, 0.3, fcPx );
float fcTop = fcHgt - fcCorn;
bool fcBase = fcP.y < fcGround && fcTall;
vec2 fcSt = vec2( fcP.x + fcSeed * 41.0, fcP.y ) / ( fcBase ? vec2( 9.0, 9.6 ) : vec2( 6.0, 6.4 ) );
vec4 fcS = texture2D( uFcStone, fcSt );
vec4 fcD = texture2D( uFcDetail, fcSt );
float fcMacro = texture2D( uFcDetail, fcP * vec2( 0.023, 0.031 ) + fcSeed * 3.0 ).a;
float fcVal = fcS.r * 2.0;
float fcHue = ( fcS.g - 0.5 ) * 2.0;
vec3 fcTint = vColor.rgb;
vec3 fcAlbedo = fcTint * fcVal * ( 1.0 + vec3( 0.045, 0.0, - 0.055 ) * fcHue );
float fcRough = fcS.b;
vec3 fcNf = vec3( ( fcD.rg * 2.0 - 1.0 ) * 0.85 * ( 1.0 - smoothstep( 0.012, 0.05, fcPx ) ), 1.0 );
float fcSun = 1.0;
vec3 fcEmit = vec3( 0.0 );
float fcGlass = 0.0;
float fcBasalt = step( 0.55, fract( fcSeed * 17.3 ) );
if ( fcPanel ) {
  float grit = ( fcD.b - 0.5 ) * 0.16;
  fcAlbedo = fcTint * ( 0.97 + grit + 0.04 * ( fcVal - 1.0 ) );
  fcRough = 0.9;
  fcNf = vec3( ( fcD.rg * 2.0 - 1.0 ) * 0.12, 1.0 );
}
if ( fcBase ) {
  vec3 dark = mix( fcTint * 0.6, vec3( 0.11, 0.105, 0.1 ) * fcVal, fcBasalt );
  fcAlbedo = dark * ( 1.0 + vec3( 0.03, 0.0, - 0.03 ) * fcHue );
  fcRough = 0.66 + 0.2 * fcS.b;
  fcNf.xy *= 1.4;
} else if ( fcP.y < fcGround ) {
  fcAlbedo *= 0.72;
}
fcAlbedo *= 0.88 + 0.24 * fcMacro;
float fcRain = texture2D( uFcDetail, vec2( fcP.x * 0.31 + fcSeed * 5.0, fcP.y * 0.017 ) ).a;
fcAlbedo *= 1.0 - 0.1 * smoothstep( 0.45, 0.75, fcRain ) * fcVis;
fcAlbedo *= 1.0 - 0.18 * ( 1.0 - smoothstep( -0.2, 0.9, fcP.y ) );
float fcBi = floor( fcP.x / fcBay );
float fcBu = fcP.x - ( fcBi + 0.5 ) * fcBay;
bool fcBayOk = fcBi >= 0.0 && fcBi < fcNB;
float fcUpper = fcP.y - fcGround;
float fcFi = floor( fcUpper / fcFloor );
float fcFv = fcUpper - fcFi * fcFloor;
float fcKind = 0.0;
vec2 fcC = vec2( 0.0 );
vec2 fcHalf = vec2( 0.0 );
float fcZy = 0.0;
float fcRoomH = fcFloor;
float fcCol = fcHash( vec3( fcBi, 7.0, fcSeed * 71.0 ) );
if ( fcBayOk && fcP.y < fcTop ) {
  if ( fcUpper >= 0.0 && fcFi < fcNF ) {
    fcZy = fcFv;
    if ( ( fcPanel && fcCol < 0.4 ) || ( fcModern && fcCol < 0.34 && fract( fcSeed * 5.3 ) < 0.45 ) ) {
      fcKind = 4.0;
      fcC = vec2( 0.0, ( 1.0 + fcFloor - 0.24 ) * 0.5 );
      fcHalf = vec2( fcBay * 0.5 - 0.2, ( fcFloor - 1.24 ) * 0.5 );
    } else {
      fcKind = 1.0;
      fcC = vec2( fcPair > 0.0 ? ( fcBu < 0.0 ? - fcPair : fcPair ) : 0.0, fcSill + fcWinH * 0.5 );
      fcHalf = vec2( fcWinW * 0.5, fcWinH * 0.5 );
    }
  } else if ( fcUpper < 0.0 && fcTall ) {
    fcZy = fcP.y;
    fcRoomH = fcGround;
    fcFi = - 1.0;
    if ( fcShop > 0.5 ) {
      fcKind = 2.0;
      fcC = vec2( 0.0, ( 0.3 + fcGround - 1.0 ) * 0.5 );
      fcHalf = vec2( max( fcBay * 0.5 - 0.42, 0.5 ), ( fcGround - 1.3 ) * 0.5 );
    } else if ( fcCol < 0.14 ) {
      fcKind = 3.0;
      fcC = vec2( 0.0, 1.3 );
      fcHalf = vec2( 0.75, 1.3 );
    } else {
      fcKind = 1.0;
      fcC = vec2( 0.0, ( 1.1 + fcGround - 0.8 ) * 0.5 );
      fcHalf = vec2( fcWinW * 0.5, ( fcGround - 1.9 ) * 0.5 );
    }
  }
}
float fcCell = fcHash( vec3( fcBi, fcFi, fcSeed * 113.0 ) );
vec2 fcLoc = vec2( fcBu, fcZy ) - fcC;
if ( fcKind > 0.5 && fcKind < 1.5 && ! fcPanel && fcVis > 0.0 ) {
  float sx = fcHalf.x + 0.09;
  float sill = fcBand( fcLoc.y, - fcHalf.y - 0.08, - fcHalf.y, fcPx ) * fcBand( fcLoc.x, - sx, sx, fcPx );
  float drip = fcBand( fcLoc.y, - fcHalf.y - 0.08 - 0.1 * max( fcLs.y, 0.3 ), - fcHalf.y - 0.08, fcPx ) * fcBand( fcLoc.x, - sx, sx, fcPx );
  fcAlbedo = mix( fcAlbedo, fcTint * 1.08, sill );
  fcNf = mix( fcNf, vec3( 0.0, 0.5, 0.86 ), sill );
  fcSun *= 1.0 - 0.85 * drip * fcLit;
  float streak = fcBand( fcLoc.x, - fcHalf.x, fcHalf.x, 0.25 ) * fcBand( fcLoc.y, - fcHalf.y - 1.4, - fcHalf.y - 0.1, 0.6 ) * ( 0.5 + fcMacro );
  fcAlbedo *= 1.0 - 0.07 * streak;
  if ( fcClassic ) {
    float sw = 0.14;
    float ring = fcBox( fcLoc, fcHalf + sw, fcPx ) * ( 1.0 - fcBox( fcLoc, fcHalf, fcPx ) ) * ( 1.0 - sill );
    float groove = fcBox( fcLoc, fcHalf + sw, fcPx ) * ( 1.0 - fcBox( fcLoc, fcHalf + sw - 0.025, fcPx ) );
    fcAlbedo = mix( fcAlbedo, fcTint * mix( fcVal, 1.0, 0.6 ) * 1.05, ring );
    fcNf.xy = mix( fcNf.xy, vec2( 0.0 ), ring * 0.7 );
    fcAlbedo *= 1.0 - 0.3 * groove;
    if ( fract( fcSeed * 23.1 ) < 0.6 && fcKind == 1.0 ) {
      float hy0 = fcHalf.y + sw;
      float hood = fcBand( fcLoc.y, hy0, hy0 + 0.16, fcPx ) * fcBand( fcLoc.x, - fcHalf.x - 0.26, fcHalf.x + 0.26, fcPx );
      float hoodShade = fcBand( fcLoc.y, hy0 - 0.18 * max( fcLs.y, 0.0 ), hy0, fcPx ) * fcBand( fcLoc.x, - fcHalf.x - 0.26, fcHalf.x + 0.26, fcPx );
      fcAlbedo = mix( fcAlbedo, fcTint * 1.1, hood );
      fcNf = mix( fcNf, vec3( 0.0, 0.35, 0.94 ), hood );
      fcSun *= 1.0 - 0.9 * hoodShade * fcLit;
    }
  }
}
if ( fcPanel && fcBayOk && fcP.y < fcTop ) {
  fcAlbedo *= 0.95 + 0.1 * fcHash( vec3( fcBi, fcFi, fcSeed * 17.0 + 5.0 ) );
  if ( fcKind == 1.0 ) {
    fcAlbedo *= 1.0 - 0.12 * fcBand( fcLoc.x, - fcHalf.x, fcHalf.x, 0.3 ) * fcBand( fcLoc.y, - fcHalf.y - 1.2, - fcHalf.y, 0.5 ) * ( 0.4 + fcMacro );
  }
  float seamU = abs( fcP.x - floor( fcP.x / fcBay + 0.5 ) * fcBay );
  float seamV = fcUpper >= 0.0 ? min( fcFv, fcFloor - fcFv ) : 1.0;
  float seam = 1.0 - smoothstep( 0.012, 0.012 + fcPx, min( seamU, seamV ) );
  fcAlbedo *= 1.0 - 0.45 * seam * fcVis;
}
if ( fcKind == 4.0 && fcFv < 1.0 ) {
  float rib = step( 0.5, fract( fcBu / 0.12 ) ) * ( fcPanel ? 1.0 : 0.0 );
  float par = fcBand( fcBu, - fcHalf.x, fcHalf.x, fcPx );
  vec3 parCol = mix( fcTint * mix( fcVal, 1.0, 0.5 ) * 1.06, vec3( 0.42, 0.44, 0.46 ), step( 0.6, fract( fcSeed * 9.7 ) ) * ( fcPanel ? 1.0 : 0.0 ) );
  fcAlbedo = mix( fcAlbedo, parCol * ( 0.94 + 0.1 * rib * fcVis ), par );
  fcAlbedo *= 1.0 - 0.5 * par * fcBand( fcFv, 0.93, 1.0, fcPx );
}
if ( fcKind == 1.0 && fcFi >= 0.0 && fcVis > 0.0 ) {
  float acPick = fcHash( vec3( fcBi, fcFi, fcSeed * 29.0 + 11.0 ) );
  float acRate = fcClassic ? 0.12 : fcPanel ? 0.3 : fcHouse ? 0.15 : 0.24;
  if ( acPick < acRate && fcPair == 0.0 ) {
    bool side = fcBay * 0.5 - fcHalf.x > 1.1 && acPick < acRate * 0.6;
    vec2 acC = side ? vec2( fcHalf.x + 0.55, - fcHalf.y + 0.4 ) : vec2( 0.0, - fcHalf.y - 0.55 );
    vec2 acH = vec2( 0.4, 0.27 );
    vec2 ac = fcLoc - acC;
    float box = fcBox( ac, acH, fcPx ) * fcVis;
    float fan = 1.0 - smoothstep( 0.15, 0.15 + fcPx, length( ac - vec2( 0.12, 0.0 ) ) );
    float grille = fan * step( 0.5, fract( ( ac.y + 0.3 ) * 18.0 ) );
    vec3 acCol = vec3( 0.68, 0.68, 0.66 ) * ( 1.0 - 0.45 * fan - 0.25 * grille ) * ( 1.0 - 0.25 * smoothstep( 0.1, 0.27, - ac.y ) );
    fcAlbedo = mix( fcAlbedo, acCol, box );
    fcNf = mix( fcNf, vec3( 0.0, 0.0, 1.0 ), box );
    fcRough = mix( fcRough, 0.5, box );
    float acShade = fcBox( ac + vec2( 0.0, acH.y + 0.15 * max( fcLs.y, 0.0 ) ), vec2( acH.x, 0.15 * max( fcLs.y, 0.0 ) ), fcPx ) * ( 1.0 - box );
    fcSun *= 1.0 - 0.85 * acShade * fcLit;
    fcAlbedo *= 1.0 - 0.25 * acShade;
  }
}
if ( fcTall && fcP.y < fcTop ) {
  float belt = fcBand( fcP.y, fcGround - 0.05, fcGround + 0.2, fcPx );
  float beltShade = fcBand( fcP.y, fcGround - 0.05 - 0.14 * max( fcLs.y, 0.0 ), fcGround - 0.05, fcPx );
  fcAlbedo = mix( fcAlbedo, fcTint * mix( fcVal, 1.0, 0.5 ) * 1.04, belt );
  fcNf = mix( fcNf, vec3( 0.0, 0.25, 0.97 ), belt );
  fcRough = mix( fcRough, 0.8, belt );
  fcSun *= 1.0 - 0.9 * beltShade * fcLit;
  if ( fcShop > 0.5 && fcKind == 2.0 ) {
    float signY0 = fcC.y + fcHalf.y + 0.12;
    float board = fcBand( fcZy, signY0, fcGround - 0.18, fcPx ) * fcBand( fcBu, - fcHalf.x, fcHalf.x, fcPx ) * step( 0.35, fcCol );
    float sh = fract( fcCol * 13.1 );
    vec3 signCol = sh < 0.25 ? vec3( 0.03, 0.03, 0.035 ) : sh < 0.45 ? vec3( 0.25, 0.03, 0.02 ) : sh < 0.6 ? vec3( 0.02, 0.07, 0.16 ) : sh < 0.75 ? vec3( 0.03, 0.12, 0.05 ) : vec3( 0.55, 0.53, 0.5 );
    float gw = 0.17 + 0.06 * fract( fcCol * 5.7 );
    float gi = floor( fcBu / gw );
    float signMid = ( signY0 + fcGround - 0.18 ) * 0.5;
    float gh = fcHash( vec3( gi, fcBi, fcSeed * 7.0 ) );
    vec2 ga = vec2( fract( fcBu / gw ), ( fcZy - signMid ) / 0.26 + 0.5 );
    float gpx = fcPx / gw;
    float strokes = max( max( fcBand( ga.x, 0.12, 0.3, gpx ), fcBand( ga.x, 0.7, 0.88, gpx ) * step( 0.3, fract( gh * 3.1 ) ) ), max( fcBand( ga.y, 0.0, 0.16, gpx ) * step( 0.45, fract( gh * 5.7 ) ), max( fcBand( ga.y, 0.84, 1.0, gpx ) * step( fract( gh * 5.7 ), 0.55 ), fcBand( ga.y, 0.44, 0.58, gpx ) * step( 0.75, fract( gh * 9.3 ) ) ) ) );
    float glyph = step( 0.14, gh ) * step( abs( fcBu ), fcHalf.x * ( 0.45 + 0.3 * fract( fcCol * 9.3 ) ) ) * fcBand( ga.x, 0.12, 0.88, gpx ) * fcBand( ga.y, 0.0, 1.0, fcPx / 0.26 ) * strokes * fcVis;
    vec3 inkCol = sh < 0.6 ? mix( vec3( 0.85, 0.8, 0.66 ), vec3( 0.95, 0.62, 0.08 ), step( 0.5, fract( fcCol * 3.3 ) ) ) : vec3( 0.12, 0.05, 0.04 );
    signCol = mix( signCol, inkCol, glyph );
    fcAlbedo = mix( fcAlbedo, signCol, board );
    fcRough = mix( fcRough, 0.35, board );
    fcNf = mix( fcNf, vec3( 0.0, 0.0, 1.0 ), board );
    fcEmit += board * signCol * ( 2.0 + 4.0 * glyph );
  }
}
if ( fcP.y >= fcTop && fcHgt < 999.0 ) {
  float c = ( fcP.y - fcTop ) / fcCorn;
  vec3 smoothStone = fcTint * mix( fcVal, 1.0, 0.55 );
  if ( fcClassic ) {
    float dent = step( fract( ( fcP.x + fcSeed * 7.0 ) / 0.28 ), 0.55 );
    float wDent = fcBand( c, 0.14, 0.42, fcPx / fcCorn );
    float wSoffit = fcBand( c, 0.42, 0.52, fcPx / fcCorn );
    float wCrown = fcBand( c, 0.9, 1.01, fcPx / fcCorn );
    fcAlbedo = smoothStone * ( 1.05 - wDent * ( 1.0 - dent ) * 0.45 * fcVis - 0.1 * wSoffit );
    fcNf = vec3( 0.0, 0.0, 1.0 );
    fcNf = mix( fcNf, vec3( 0.0, - 0.85, 0.53 ), wSoffit );
    fcNf = mix( fcNf, vec3( 0.0, 0.6, 0.8 ), wCrown );
    fcSun *= 1.0 - wDent * ( 1.0 - dent ) * 0.8 * fcVis;
    fcSun *= 1.0 - 0.9 * fcBand( c, 0.14, 0.14 + 0.3 * max( fcLs.y, 0.0 ) / fcCorn, fcPx / fcCorn );
  } else if ( fcModern ) {
    float wShadow = fcBand( c, 0.0, 0.22, fcPx / fcCorn );
    fcAlbedo = smoothStone * ( 1.04 - 0.05 * wShadow );
    fcNf = mix( vec3( 0.0, 0.0, 1.0 ), vec3( 0.0, - 0.8, 0.6 ), wShadow );
  } else if ( fcPanel ) {
    float cap = fcBand( c, 0.86, 1.01, fcPx / fcCorn );
    fcAlbedo = mix( fcAlbedo * 1.03, vec3( 0.25, 0.26, 0.27 ), cap );
    fcNf = mix( fcNf, vec3( 0.0, 0.5, 0.86 ), cap );
    fcAlbedo *= 1.0 - 0.4 * fcBand( c, 0.0, 0.05, fcPx / fcCorn );
  } else {
    fcAlbedo = mix( smoothStone * 1.04, vec3( 0.2, 0.16, 0.13 ), fcBand( c, 0.0, 0.4, fcPx / fcCorn ) );
    fcNf = mix( vec3( 0.0, 0.0, 1.0 ), vec3( 0.0, - 0.9, 0.44 ), fcBand( c, 0.0, 0.4, fcPx / fcCorn ) );
  }
  fcRough = 0.8;
} else if ( fcHgt < 999.0 ) {
  float proj = fcClassic ? 0.5 : fcModern ? 0.22 : fcPanel ? 0.06 : 0.45;
  float below = fcTop - fcP.y;
  fcSun *= mix( 1.0, smoothstep( - 0.04, 0.04, below - proj * max( fcLs.y, 0.0 ) ), fcLit );
  fcAlbedo *= 1.0 - 0.12 * ( 1.0 - smoothstep( 0.0, 0.9, below ) );
}
float fcOpen = fcKind > 0.5 ? fcBox( fcLoc, fcHalf, fcPx ) * fcVis : 0.0;
if ( fcOpen > 0.0 ) {
  float depth = fcKind == 4.0 ? 1.25 : fcKind == 2.0 ? 0.24 : fcDepth;
  vec2 s = fcR.xy / fcR.z * fcDet;
  vec2 g = fcLoc + s * depth;
  vec2 inner = fcHalf - abs( g );
  vec3 oAlb;
  vec3 oN = vec3( 0.0, 0.0, 1.0 );
  float oRough = 0.8;
  float oSun = 1.0;
  float oGlass = 0.0;
  vec3 oEmit = vec3( 0.0 );
  float lit = step( fcHash( vec3( fcBi, fcFi, fcSeed * 59.0 + 3.0 ) ), fcKind == 2.0 ? 0.88 : 0.34 );
  vec3 litCol = mix( vec3( 1.0, 0.62, 0.3 ), vec3( 1.0, 0.86, 0.66 ), fract( fcCell * 9.1 ) );
  if ( min( inner.x, inner.y ) >= 0.0 ) {
    oSun = fcBox( g + fcLs * depth, fcHalf, 0.03 ) * fcLit;
    if ( fcKind == 4.0 ) {
      vec2 bw = vec2( fcHalf.x - 0.55, 0.72 );
      vec2 bc = vec2( 0.25, 1.62 - fcC.y );
      float win = fcBox( g - bc, bw, fcPx );
      float lampR;
      vec3 room = fcRoom( vec2( g.x + fcBay * 0.5, fcC.y + g.y ), vec2( fcBay, fcFloor ), fcR, fcCell, 0.0, lampR );
      vec3 wallC = fcTint * 0.9 + 0.08;
      oAlb = mix( wallC, room * 0.3, win );
      oRough = mix( 0.85, 0.05, win );
      oGlass = win;
      oEmit = litCol * ( room * 1.05 + lampR * 0.45 ) * lit * win;
      float glazed = step( fract( fcCell * 3.7 ), 0.4 );
      float mul = 1.0 - smoothstep( 0.03, 0.03 + fcPx, abs( fract( fcLoc.x / 0.75 ) - 0.5 ) * 0.75 );
      oAlb = mix( oAlb, oAlb * 0.7, glazed );
      oGlass = mix( oGlass, 0.75, glazed );
      oRough = mix( oRough, 0.06, glazed );
      oAlb = mix( oAlb, vec3( 0.75, 0.75, 0.72 ), glazed * mul );
      oGlass *= 1.0 - glazed * mul;
    } else {
      float edge = min( inner.x, inner.y );
      float fw = fcKind == 2.0 ? 0.055 : 0.065;
      float frame = 1.0 - smoothstep( fw, fw + fcPx, edge );
      if ( fcKind == 1.0 && fcHalf.x > 0.5 ) {
        frame = max( frame, 1.0 - smoothstep( 0.032, 0.032 + fcPx, abs( g.x ) ) );
      }
      if ( fcKind == 1.0 && fcHalf.y > 0.85 ) {
        frame = max( frame, 1.0 - smoothstep( 0.03, 0.03 + fcPx, abs( g.y - fcHalf.y * 0.42 ) ) );
      }
      if ( fcKind == 2.0 ) {
        float span = fcHalf.x * 2.0;
        float m = span / max( 1.0, floor( span / 1.7 ) );
        float gx = mod( g.x + fcHalf.x, m );
        frame = max( frame, 1.0 - smoothstep( 0.035, 0.035 + fcPx, min( gx, m - gx ) ) );
        frame = max( frame, 1.0 - smoothstep( 0.035, 0.035 + fcPx, abs( g.y - fcHalf.y * 0.62 ) ) );
      }
      float fsel = fract( fcSeed * 31.7 );
      vec3 frameCol = fsel < 0.35 ? vec3( 0.78, 0.78, 0.76 ) : fsel < 0.6 ? vec3( 0.1, 0.06, 0.035 ) : fsel < 0.78 ? vec3( 0.3, 0.17, 0.08 ) : fsel < 0.9 ? vec3( 0.36, 0.38, 0.4 ) : vec3( 0.06, 0.06, 0.065 );
      frameCol = fcKind == 2.0 ? vec3( 0.07, 0.07, 0.075 ) : mix( frameCol, vec3( 0.8, 0.8, 0.78 ), step( fract( fcCell * 5.7 ), 0.3 ) );
      float lampR;
      vec2 room = fcKind == 2.0 ? vec2( fcBay, fcGround ) : vec2( fcBay, fcRoomH );
      vec3 inside = fcRoom( vec2( fcC.x + g.x + fcBay * 0.5, fcC.y + g.y ), room, fcR, fcCell, fcKind == 2.0 ? 1.0 : 0.0, lampR );
      vec3 interior = inside * ( fcKind == 2.0 ? 0.3 : 0.28 );
      vec3 glow = litCol * ( inside * 1.05 + lampR * 0.45 );
      if ( fcKind == 1.0 ) {
        float cur = fract( fcCell * 7.13 );
        float cw = fcHalf.x * ( 0.3 + 0.35 * fract( fcCell * 3.7 ) );
        vec3 curCol = mix( vec3( 0.86, 0.82, 0.74 ), vec3( 0.72, 0.6, 0.46 ), fract( fcCell * 5.3 ) );
        float sheer = 0.55 + 0.3 * smoothstep( 0.2, 1.0, fract( g.x * 6.0 + g.y * 0.3 ) );
        float curtain = cur < 0.3 ? step( fcHalf.x - cw, abs( g.x ) ) * 0.95 : cur < 0.62 ? sheer : cur < 0.7 ? 0.15 + 0.75 * step( 0.45, fract( g.y * 11.0 ) ) : 0.0;
        interior = mix( interior, curCol * 0.6, curtain );
        glow = mix( glow, litCol * curCol * 0.85, curtain );
      }
      if ( fcKind == 3.0 ) {
        float panelLine = 1.0 - smoothstep( 0.02, 0.02 + fcPx, min( abs( abs( g.x ) - fcHalf.x * 0.5 ), abs( abs( g.y ) - fcHalf.y * 0.5 ) ) );
        float glassDoor = step( 0.5, fract( fcSeed * 41.3 ) );
        interior = mix( vec3( 0.16, 0.09, 0.05 ) * ( 1.0 - 0.35 * panelLine ), interior, glassDoor );
        frame = max( frame, panelLine * glassDoor );
        glow *= glassDoor;
        frameCol = mix( frameCol, vec3( 0.1, 0.06, 0.035 ), 1.0 - glassDoor );
      }
      oAlb = mix( interior, frameCol, frame );
      oRough = mix( fcKind == 3.0 ? 0.5 : 0.05, 0.45, frame );
      oGlass = ( 1.0 - frame ) * ( fcKind == 3.0 ? step( 0.5, fract( fcSeed * 41.3 ) ) : 1.0 );
      oEmit = glow * lit * ( 1.0 - frame );
      float gap = 1.0 - smoothstep( 0.0, 0.012 + fcPx, abs( edge - fw ) );
      oAlb *= 1.0 - 0.4 * gap;
    }
  } else {
    vec2 sa = max( abs( s ), vec2( 1e-4 ) );
    vec2 sg = vec2( s.x >= 0.0 ? 1.0 : - 1.0, s.y >= 0.0 ? 1.0 : - 1.0 );
    vec2 te = ( fcHalf - sg * fcLoc ) / sa;
    float t = clamp( min( te.x, te.y ), 0.0, depth );
    vec2 pos = fcLoc + s * t;
    if ( te.x < te.y ) {
      oN = vec3( - sg.x, 0.0, 0.0 );
    } else {
      oN = vec3( 0.0, - sg.y, 0.0 );
    }
    float ao = ( 1.0 - ( fcKind == 4.0 ? 0.55 : 0.4 ) * t / depth ) * ( oN.y < - 0.5 ? 0.55 : 1.0 );
    vec3 rev = fcKind == 4.0 ? fcTint * 0.85 + 0.05 : fcTint * mix( fcVal, 1.0, 0.5 );
    if ( fcKind == 2.0 ) {
      rev = mix( vec3( 0.08, 0.08, 0.085 ), rev, 0.3 );
    }
    oAlb = rev * ao;
    oRough = 0.85;
    oSun = fcBox( pos + fcLs * t, fcHalf, 0.02 ) * fcLit;
  }
  if ( fcKind == 2.0 ) {
    float shut = fcHash( vec3( fcBi, 3.0, fcSeed * 13.0 ) );
    float down = fcHalf.y * 2.0 * ( 0.25 + 0.75 * fract( shut * 37.0 ) );
    float cover = step( shut, 0.13 ) * step( fcHalf.y - down, fcLoc.y );
    vec3 metal = vec3( 0.38, 0.39, 0.4 ) * ( 0.85 + 0.25 * step( 0.5, fract( fcLoc.y * 12.0 ) ) * fcVis );
    oAlb = mix( oAlb, metal, cover );
    oN = mix( oN, vec3( 0.0, 0.0, 1.0 ), cover );
    oRough = mix( oRough, 0.5, cover );
    oGlass *= 1.0 - cover;
    oEmit *= 1.0 - cover;
    oSun = mix( oSun, 1.0, cover );
  }
  fcAlbedo = mix( fcAlbedo, oAlb, fcOpen );
  fcNf = mix( fcNf, oN, fcOpen );
  fcRough = mix( fcRough, oRough, fcOpen );
  fcSun = mix( fcSun, oSun * fcSun, fcOpen );
  fcGlass = oGlass * fcOpen;
  fcEmit = mix( fcEmit, oEmit, fcOpen );
}
float fcFar = 0.0;
float fcFarLit = 0.0;
if ( fcVis < 1.0 && fcNB > 0.5 && fcP.y < fcTop && fcP.y > 0.0 ) {
  float pu = max( fwidth( fcP.x ), 1e-3 );
  float pv = max( fwidth( fcP.y ), 1e-3 );
  float wt = fcPair > 0.0 ? 2.0 * fcWinW : fcWinW;
  float cu = fcCover( fcP.x, pu, fcBay, ( fcBay - wt ) * 0.5, ( fcBay + wt ) * 0.5 );
  float cv = 0.0;
  if ( fcUpper >= 0.0 ) {
    cv = fcCover( fcUpper, pv, fcFloor, fcSill, fcSill + fcWinH ) * ( 1.0 - smoothstep( fcNF * fcFloor - pv, fcNF * fcFloor, fcUpper ) );
  } else if ( fcTall ) {
    if ( fcShop > 0.5 ) {
      cu = fcCover( fcP.x, pu, fcBay, 0.42, fcBay - 0.42 );
      cv = fcBand( fcP.y, 0.3, fcGround - 1.0, pv );
    } else {
      cv = fcBand( fcP.y, 1.1, fcGround - 0.8, pv ) * 0.85;
    }
  }
  fcFar = cu * cv * ( 1.0 - fcVis );
  float resolved = 1.0 - smoothstep( 0.25, 0.6, max( pu / fcBay, pv / fcFloor ) );
  fcFarLit = mix( fcP.y < fcGround && fcShop > 0.5 ? 0.85 : 0.34, step( fcHash( vec3( fcBi, fcFi, fcSeed * 59.0 + 3.0 ) ), fcP.y < fcGround && fcShop > 0.5 ? 0.88 : 0.34 ), resolved );
}
fcAlbedo = mix( fcAlbedo, vec3( 0.075, 0.075, 0.072 ), fcFar );
fcNf = mix( fcNf, vec3( 0.0, 0.0, 1.0 ), fcFar );
fcRough = mix( fcRough, 0.12, fcFar );
fcGlass = max( fcGlass, fcFar );
fcEmit += fcFar * fcFarLit * vec3( 1.0, 0.72, 0.42 ) * 0.75;
vec3 fcNormal = normalize( fcT * fcNf.x + fcB * fcNf.y + fcN * fcNf.z );
vec3 fcRefl = reflect( fcV, fcNormal );
float fcRy = dot( fcRefl, fcB );
vec3 fcReflect = mix( vec3( 0.7, 0.6, 0.52 ), vec3( 1.0 ), smoothstep( - 0.05, 0.25, fcRy ) ) * 2.6;
diffuseColor.rgb = fcAlbedo;`;

const LIGHT_MASK = 'getDirectionalLightInfo( directionalLight, directLight );';

export function createFacadeMaterial(textures) {
  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    emissive: new Color(1, 1, 1),
    emissiveIntensity: 0
  });
  material.name = 'facade';
  material.userData = { castShadow: true, receiveShadow: true };
  const lights = patchShader(ShaderChunk.lights_fragment_begin, [[LIGHT_MASK, `${LIGHT_MASK}\ndirectLight.color *= fcSun;`]], 'facade lights');
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFcStone = { value: textures.stone };
    shader.uniforms.uFcDetail = { value: textures.detail };
    shader.vertexShader = patchShader(shader.vertexShader, [
      ['#include <common>', VERTEX_HEADER],
      ['#include <begin_vertex>', VERTEX_BODY]
    ], 'facade vertex');
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ['#include <common>', FRAGMENT_HEADER],
      ['#include <color_fragment>', FRAGMENT_BODY],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = fcRough;'],
      ['#include <normal_fragment_maps>', 'normal = fcNormal;'],
      ['#include <emissivemap_fragment>', 'totalEmissiveRadiance *= fcEmit;'],
      ['#include <lights_fragment_begin>', lights],
      ['#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#if defined( RE_IndirectSpecular )\nradiance *= mix( vec3( 1.0 ), fcReflect, fcGlass );\n#endif']
    ], 'facade fragment');
  };
  material.customProgramCacheKey = () => 'facade-tuff-v1';
  return material;
}
