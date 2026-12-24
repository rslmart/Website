import * as Deck from "@deck.gl/core";
import { Geometry, Model } from "@luma.gl/engine";

const uniformBlock = `\
uniform tideUniforms {
  float verticalExaggeration;
  float opacity;
  float globe;
  vec2 m2;
  vec2 s2;
  vec2 n2;
  vec2 k1;
  vec2 o1;
  vec2 p1;
} tide;
`;

const tideUniforms = {
    name: "tide",
    vs: uniformBlock,
    fs: uniformBlock,
    uniformTypes: {
        verticalExaggeration: "f32",
        opacity: "f32",
        globe: "f32",
        m2: "vec2<f32>",
        s2: "vec2<f32>",
        n2: "vec2<f32>",
        k1: "vec2<f32>",
        o1: "vec2<f32>",
        p1: "vec2<f32>",
    },
};

const harmonicGLSL = `\
uniform sampler2D m2Texture;
uniform sampler2D s2Texture;
uniform sampler2D n2Texture;
uniform sampler2D k1Texture;
uniform sampler2D o1Texture;
uniform sampler2D p1Texture;
uniform sampler2D maskTexture;

float constituent(sampler2D tex, vec2 uv, vec2 state) {
  vec4 packed = textureLod(tex, uv, 0.0);
  float amplitudeCm = (packed.r * 65280.0 + packed.g * 255.0) / 65535.0 * 2000.0;
  vec2 phase = packed.ba * 2.0 - 1.0;
  phase /= max(length(phase), 0.0001);
  return state.y * amplitudeCm * (cos(state.x) * phase.x + sin(state.x) * phase.y) / 100.0;
}

float elevationAt(vec2 uv) {
  return constituent(m2Texture, uv, tide.m2) +
    constituent(s2Texture, uv, tide.s2) +
    constituent(n2Texture, uv, tide.n2) +
    constituent(k1Texture, uv, tide.k1) +
    constituent(o1Texture, uv, tide.o1) +
    constituent(p1Texture, uv, tide.p1);
}
`;

const vs = `\
#version 300 es
#define SHADER_NAME tide-surface-vertex
precision highp float;
in vec3 positions;
in vec2 texCoords;
out vec2 vUv;
out vec3 vPosition;
${harmonicGLSL}
void main(void) {
  geometry.worldPosition = positions;
  geometry.uv = texCoords;
  vUv = texCoords;
  float ocean = textureLod(maskTexture, texCoords, 0.0).r;
  float elevation = ocean > 0.5 ? elevationAt(texCoords) : 0.0;
  // Geographic z is meters; the optional offset argument is already in
  // common units, so elevation belongs in the position (as in ColumnLayer).
  vec3 elevated = vec3(positions.xy, elevation * tide.verticalExaggeration);
  gl_Position = project_position_to_clipspace(elevated, vec3(0.0), vec3(0.0), geometry.position);
  vPosition = geometry.position.xyz;
  DECKGL_FILTER_GL_POSITION(gl_Position, geometry);
}
`;

const fs = `\
#version 300 es
#define SHADER_NAME tide-surface-fragment
precision highp float;
in vec2 vUv;
in vec3 vPosition;
out vec4 fragColor;
${harmonicGLSL}
vec3 ramp(float h) {
  float t = clamp(h / 2.0, -1.0, 1.0);
  vec3 low = vec3(0.137, 0.275, 0.627);
  vec3 midNegative = vec3(0.145, 0.616, 0.678);
  vec3 zero = vec3(0.863, 0.937, 0.886);
  vec3 midPositive = vec3(0.957, 0.682, 0.369);
  vec3 high = vec3(0.745, 0.216, 0.216);
  if (t < -0.5) return mix(low, midNegative, (t + 1.0) * 2.0);
  if (t < 0.0) return mix(midNegative, zero, (t + 0.5) * 2.0);
  if (t < 0.5) return mix(zero, midPositive, t * 2.0);
  return mix(midPositive, high, (t - 0.5) * 2.0);
}
// The height at a coastal point, smoothly from the ocean cells within three of
// it, nearest weighing most. On the globe the finer coastline is drawn over this
// surface, so water the coarse mask calls land still needs a height, and the
// plain sample is pale wherever it blends with land's zeros.
bool nearbyElevation(vec2 uv, out float h) {
  vec2 size = vec2(textureSize(maskTexture, 0));
  vec2 point = uv * size - 0.5;
  float sum = 0.0;
  float total = 0.0;
  for (int y = -2; y <= 3; y++) {
    for (int x = -2; x <= 3; x++) {
      vec2 cell = floor(point) + vec2(x, y);
      float away = distance(cell, point);
      vec2 at = (cell + 0.5) / size;
      if (away >= 3.0 || textureLod(maskTexture, at, 0.0).r < 0.5) continue;
      float weight = pow(1.0 - away / 3.0, 3.0) / (away * away + 0.05);
      sum += weight * elevationAt(at);
      total += weight;
    }
  }
  h = sum / max(total, 1e-6);
  return total > 0.0;
}
void main(void) {
  float ocean = textureLod(maskTexture, vUv, 0.0).r;
  float h;
  if (tide.globe < 0.5 || ocean >= 0.99 || !nearbyElevation(vUv, h)) {
    if (ocean < 0.5) discard;
    h = elevationAt(vUv);
  }
  vec3 normal = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
  // Up is +z on the flat map and away from the centre on the globe.
  vec3 up = tide.globe > 0.5 ? normalize(vPosition) : vec3(0.0, 0.0, 1.0);
  float shade = 0.82 + 0.18 * abs(dot(normal, up));
  fragColor = vec4(ramp(h) * shade, tide.opacity);
  geometry.uv = vUv;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

// Web Mercator is infinite at the poles; Mapbox ends here. The globe runs to 90.
const MERCATOR_LATITUDE = 85.051129;

/** A two-degree mesh; fragments retain 0.25-degree detail. */
export function createTideMesh(stepDegrees = 2, maxLatitude = MERCATOR_LATITUDE) {
    const columns = Math.round(360 / stepDegrees) + 1;
    const rows = Math.round(180 / stepDegrees) + 1;
    const positions = new Float32Array(columns * rows * 3);
    const texCoords = new Float32Array(columns * rows * 2);
    const indices = new Uint32Array((columns - 1) * (rows - 1) * 6);
    let index = 0;
    for (let y = 0; y < rows; y += 1) {
        const lat = -maxLatitude + y * ((2 * maxLatitude) / (rows - 1));
        for (let x = 0; x < columns; x += 1) {
            const vertex = y * columns + x;
            const lon = -180 + x * stepDegrees;
            positions[vertex * 3] = lon;
            positions[vertex * 3 + 1] = lat;
            texCoords[vertex * 2] = x / (columns - 1);
            texCoords[vertex * 2 + 1] = (90 - lat) / 180;
            if (x < columns - 1 && y < rows - 1) {
                const next = vertex + columns;
                indices[index++] = vertex;
                indices[index++] = next;
                indices[index++] = vertex + 1;
                indices[index++] = vertex + 1;
                indices[index++] = next;
                indices[index++] = next + 1;
            }
        }
    }
    return { positions, texCoords, indices, vertexCount: indices.length };
}

export default class TideSurfaceLayer extends Deck.Layer {
    static layerName = "TideSurfaceLayer";

    getShaders() {
        return super.getShaders({ vs, fs, modules: [Deck.project32, tideUniforms] });
    }

    initializeState() {
        this.setState({ model: this._getModel() });
    }

    _getModel() {
        const mesh = createTideMesh(2, this.props.globe ? 90 : MERCATOR_LATITUDE);
        return new Model(this.context.device, {
            ...this.getShaders(),
            id: this.props.id,
            geometry: new Geometry({
                topology: "triangle-list",
                vertexCount: mesh.vertexCount,
                indices: mesh.indices,
                attributes: {
                    positions: { size: 3, value: mesh.positions },
                    texCoords: { size: 2, value: mesh.texCoords },
                },
            }),
            isInstanced: false,
            parameters: { depthWriteEnabled: true, depthCompare: "less-equal" },
        });
    }

    draw() {
        const { model } = this.state;
        const { states, verticalExaggeration, opacity, globe } = this.props;
        const textureNames = ["m2Texture", "s2Texture", "n2Texture", "k1Texture", "o1Texture", "p1Texture", "maskTexture"];
        if (!model || !states || textureNames.some((name) => !this.props[name])) return;
        const props = { verticalExaggeration, opacity, globe: globe ? 1 : 0 };
        ["m2", "s2", "n2", "k1", "o1", "p1"].forEach((name, i) => {
            props[name] = states[i];
            props[`${name}Texture`] = this.props[`${name}Texture`];
        });
        props.maskTexture = this.props.maskTexture;
        model.shaderInputs.setProps({ tide: props });
        model.draw(this.context.renderPass);
    }
}

const image = { type: "image", value: null, async: true };
TideSurfaceLayer.defaultProps = {
    m2Texture: image,
    s2Texture: image,
    n2Texture: image,
    k1Texture: image,
    o1Texture: image,
    p1Texture: image,
    maskTexture: image,
    textureParameters: { type: "object", value: null, ignore: true },
    states: { type: "array", value: null, compare: true },
    verticalExaggeration: { type: "number", value: 2000, min: 0 },
    opacity: { type: "number", value: 0.9, min: 0, max: 1 },
    globe: false,
};
