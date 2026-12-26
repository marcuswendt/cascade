/**
 * A scene drawn on the graphics card, matching the picture `render.ts` and
 * `shade.ts` make. It takes a device and a texture to draw to, and knows
 * nothing of the DOM. The picture is premultiplied, over nothing.
 *
 * Every layer's faces come first, averaged from two by two samples. Then each
 * layer's lines and dots are drawn over them, hidden where a face is nearer.
 */
import type { Camera, Light } from '@cascade/contracts';
import { projectionMatrix, viewMatrix } from '../../camera/index.js';
import { AMBIENT, LIGHT, SUPERSAMPLE_LIMIT } from '../shade.js';
import { createFacePass, type FaceDraw, type FaceMesh } from './drawFaces.js';
import { createLinePass, type LineDraw, type LineMesh } from './drawLines.js';
import type { CopyPack } from './packCopies.js';
import type { FacePack } from './packFaces.js';
import type { LinePack } from './packLines.js';
import { LIGHT_FLOATS, packLights } from './lights.js';
import { BUFFER, FRAGMENT, SCENE_BYTES, store, UNMOVED, VERTEX, type Held } from './scene.js';

/** One geometry of the scene. The grid is one like any other, and goes first. */
export interface ViewLayer {
  readonly faces?: FaceDraw;
  readonly lines?: LineDraw;
  /** Its packed copies, drawn after what else it holds. */
  readonly copies?: CopyDraws;
}

/** A shape on the card, shared by every copy of it. */
export interface ShapeMesh {
  readonly faces?: FaceMesh;
  readonly lines?: LineMesh;
}

/** One geometry's packed copies: their places, and what is drawn at them. */
export interface CopyDraws extends Held {
  readonly draws: readonly ViewLayer[];
}

export interface ViewRenderer {
  uploadFaces(pack: FacePack): FaceMesh;
  uploadLines(pack: LinePack): LineMesh;
  /** `shapes` are the geometry's own, in its order. They must outlast the copies. */
  uploadCopies(pack: CopyPack, shapes: readonly ShapeMesh[]): CopyDraws;
  /** Clears the target, then draws every layer and submits. With no `lights` the one on the camera shines. */
  draw(camera: Camera, layers: readonly ViewLayer[], target: GPUTexture, opacity?: number, lights?: readonly Light[]): void;
  /** Gives back what a picture of the last size took. The next one makes it again. */
  release(): void;
  destroy(): void;
}

// As in scene.ts: numbers, because Dawn has no such global.
const TEXTURE = { TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 } as const;

const AVERAGE = /* wgsl */ `
override SAMPLES: u32;
@group(0) @binding(0) var source: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1) * 4 - 1, f32(i >> 1) * 4 - 1, 0, 1);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let corner = vec2u(at.xy) * SAMPLES;
  var sum = vec4f(0);
  for (var i = 0u; i < SAMPLES * SAMPLES; i++) {
    sum += textureLoad(source, corner + vec2u(i % SAMPLES, i / SAMPLES), 0);
  }
  return sum / f32(SAMPLES * SAMPLES);
}
`;

/** `format` is that of the textures it will draw to. */
export async function createViewRenderer(device: GPUDevice, format: GPUTextureFormat): Promise<ViewRenderer> {
  const sceneLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } }] });
  const module = device.createShaderModule({ code: AVERAGE });
  const averaging = (samples: number) =>
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format }], constants: { SAMPLES: samples } },
    });
  const unmoved = store(device, UNMOVED);
  const [faces, lines, one, four] = await Promise.all([
    createFacePass(device, sceneLayout, unmoved),
    createLinePass(device, sceneLayout, format, unmoved),
    averaging(1),
    averaging(2),
  ]);
  const sceneUniform = device.createBuffer({ size: SCENE_BYTES, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  const sceneBind = device.createBindGroup({ layout: sceneLayout, entries: [{ binding: 0, resource: { buffer: sceneUniform } }] });
  let samples: Samples | undefined;
  const release = () => {
    samples?.destroy();
    samples = undefined;
  };

  return {
    uploadFaces: faces.upload,
    uploadLines: lines.upload,

    uploadCopies({ origin, radius, places, groups, materials }, shapes) {
      const buffer = store(device, places);
      const made = materials && store(device, materials);
      const draws: ViewLayer[] = [];
      const dots: ViewLayer[] = [];
      for (const group of groups) {
        const { faces, lines } = shapes[group.shape]!;
        const strokes = lines?.at(buffer, group, origin);
        draws.push({ faces: faces?.at(buffer, group, { origin, radius }, made), lines: strokes?.lines });
        if (strokes?.dots) dots.push({ lines: strokes.dots });
      }
      draws.push(...dots);
      const held = [buffer, ...(made ? [made] : []), ...draws.flatMap((draw) => [draw.faces ?? [], draw.lines ?? []].flat())];
      return {
        draws,
        bytes: buffer.size + (made?.size ?? 0) + draws.reduce((sum, draw) => sum + (draw.faces?.bytes ?? 0) + (draw.lines?.bytes ?? 0), 0),
        destroy: () => held.forEach((one) => one.destroy()),
      };
    },

    draw(camera, layers, target, opacity = 1, lights = []) {
      const { width, height } = target;
      if (!samples?.fits(width, height)) {
        samples?.destroy();
        samples = createSamples(device, width, height);
      }
      const all = layers.flatMap((layer) => [layer, ...(layer.copies?.draws ?? [])]);
      const surfaces = all.flatMap((layer) => layer.faces ?? []);
      const strokes = all.flatMap((layer) => layer.lines ?? []);
      const view = viewMatrix(camera);
      const perspective = camera.projection !== 'orthographic';
      const [near, far] = faces.place(surfaces, view);
      lines.place(strokes, view);
      const scene = new Float32Array(SCENE_BYTES / 4);
      scene.set(projectionMatrix(camera));
      scene.set(LIGHT, 16);
      if (!perspective && near > far) {
        // A little to spare at each end: software cuts nothing here.
        const scale = 0.98 / (near - far);
        scene.set([scale, 0.01 - far * scale], 20);
      }
      scene[22] = AMBIENT;
      scene.set([width, height], 24);
      scene[27] = opacity;
      const whole = new Uint32Array(scene.buffer);
      whole[23] = perspective ? 1 : 0;
      whole[26] = samples.each;
      const lamps = packLights(lights, view);
      whole[28] = lamps.length / LIGHT_FLOATS;
      scene.set(lamps, 32);
      device.queue.writeBuffer(sceneUniform, 0, scene);

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: samples.colour.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        depthStencilAttachment: { view: samples.depth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
      });
      pass.setBindGroup(0, sceneBind);
      faces.draw(pass, surfaces);
      pass.end();
      const average = samples.each === 1 ? one : four;
      const flat = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      flat.setPipeline(average);
      flat.setBindGroup(0, device.createBindGroup({ layout: average.getBindGroupLayout(0), entries: [{ binding: 0, resource: samples.colour.createView() }] }));
      flat.draw(3);
      flat.setBindGroup(0, sceneBind);
      lines.draw(flat, strokes, samples.depth);
      flat.end();
      device.queue.submit([encoder.finish()]);
    },

    release,

    destroy() {
      release();
      sceneUniform.destroy();
      unmoved.destroy();
      faces.destroy();
    },
  };
}

type Samples = ReturnType<typeof createSamples>;

/** What the faces are drawn to: two by two samples a pixel, or one where that is too many. */
function createSamples(device: GPUDevice, width: number, height: number) {
  const each = width * height > SUPERSAMPLE_LIMIT || Math.max(width, height) * 2 > device.limits.maxTextureDimension2D ? 1 : 2;
  const texture = (format: GPUTextureFormat) =>
    device.createTexture({ size: [width * each, height * each], format, usage: TEXTURE.RENDER_ATTACHMENT | TEXTURE.TEXTURE_BINDING });
  const colour = texture('rgba8unorm');
  const depth = texture('depth32float');
  return {
    each,
    colour,
    depth,
    fits: (w: number, h: number) => w === width && h === height,
    destroy() {
      colour.destroy();
      depth.destroy();
    },
  };
}
