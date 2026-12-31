/**
 * "Do we have a node for this already?" in plain words. The requests and their
 * right nodes were written before they were run; a miss stays in the list
 * and in MISSES, so the score is what it is.
 */
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import { commonsListings } from '@/cli/commonsNodes';
import { filterNodes, listNodes } from '@/cli/helpCommand';

const REQUESTS: readonly (readonly [string, ...string[]])[] = [
  ['scatter dots over a surface', 'cascade.geo.Scatter'],
  ['put words on a picture', 'cascade.image.Text'],
  ['make a photo brighter', 'cascade.image.Levels', 'cascade.image.Curves'],
  ['soften a photo', 'cascade.image.Blur'],
  ['fade from one clip into another', 'cascade.video.Crossfade'],
  ['slow down a movie', 'cascade.video.Retime'],
  ['turn rendered frames into a film', 'cascade.video.Encode', 'project.frames-to-video'],
  ['add grain like old film', 'project.image-film-grain'],
  ['cut a hole in a solid', 'cascade.geo.Boolean'],
  ['gradient background', 'cascade.image.Ramp'],
  ['save pictures as tiff for a printer', 'cascade.image.ExportBatch', 'project.image-export-tiff'],
  ['make the music louder', 'cascade.audio.Loudness', 'cascade.audio.Mix'],
  ['add a soundtrack to a film', 'cascade.audio.Mux'],
  ['swarm of moving particles', 'cascade.pop.Simulate', 'cascade.pop.Solver', 'cascade.pop.NoiseForce', 'cascade.pop.Source'],
  ['repeat a shape on every point', 'cascade.geo.CopyToPoints'],
  ['melt blobs together', 'cascade.geo.PointsToVolume', 'cascade.geo.VolumeCombine'],
  ['show a page of a pdf', 'project.pdf-page-render'],
  ['see what changed between two renders', 'cascade.image.Diff'],
  ['open a 3d model', 'cascade.geo.ModelFile'],
  ['shaky handheld movement', 'cascade.anim.Wiggle'],
  ['make a picture bigger', 'cascade.image.Resize', 'project.upres'],
  ['remove the first seconds of a clip', 'cascade.video.Trim'],
  ['spin a profile into a vase', 'cascade.geo.Revolve'],
  ['thick tube following a curve', 'cascade.geo.Sweep'],
  ['cut out a green background', 'cascade.image.Mask'],
  ['darken the corners of an image', 'cascade.image.Vignette'],
  ['mountain landscape', 'cascade.geo.Mountain'],
  ['number counting up', 'cascade.anim.TextAnimate'],
  ['crop a picture to a square', 'cascade.image.Crop', 'project.still-crop'],
  ['evenly spaced points along a line', 'cascade.geo.Resample'],
  ['animate a value over time', 'cascade.anim.Keyframes', 'cascade.anim.Ease'],
  ['pictures in a grid with labels', 'cascade.image.ContactSheet', 'project.still-contact-sheet'],
  // A second set, written after the first was scored and before it was run: 41 of these 45 on its first run.
  ['bend a flat shape into an arc', 'cascade.geo.Bend'],
  ['load all images from a folder', 'cascade.image.Folder'],
  ['place two images side by side', 'cascade.image.ContactSheet', 'cascade.image.Composite'],
  ['overlay a logo on a photo', 'cascade.image.Composite'],
  ['black and white version of a photo', 'cascade.image.SplitChannels', 'cascade.image.Curves', 'cascade.image.Invert'],
  ['draw a circle', 'cascade.geo.Circle'],
  ['play a clip backwards and forwards', 'cascade.video.Loop'],
  ['make a gif from a clip', 'cascade.video.Gif'],
  ['grab one frame from a video', 'cascade.video.Frame'],
  ['write geometry as svg for a plotter', 'cascade.geo.SvgExport'],
  ['check that the image is not empty', 'cascade.assert.NotBlank'],
  ['map a value from 0-1 to another range', 'cascade.core.Remap'],
  ['choose between two versions', 'cascade.core.Switch'],
  ['rough terrain with hills', 'cascade.geo.Mountain'],
  ['shiny metal surface', 'cascade.geo.Material'],
  ['light a 3d scene', 'cascade.scene.Light'],
  ['camera moving around an object', 'cascade.core.Camera'],
  ['trails behind particles', 'cascade.pop.Trail'],
  ['keep particles apart', 'cascade.pop.Separate'],
  ['simplify a heavy mesh', 'cascade.geo.Reduce'],
  ['smooth a blocky 3d shape', 'cascade.geo.Subdivide', 'cascade.geo.VolumeSmooth'],
  ['print a 3d model', 'project.print-export', 'project.print-check', 'project.print-slice'],
  ['make a mac app icon', 'project.app-icon'],
  ['generate a picture from a text prompt', 'cascade.gen.Model', 'project.nano-banana'],
  ['turn a photo into a video clip', 'cascade.gen.Model', 'project.fal-video', 'cascade.video.Encode'],
  ['upscale an image for a large print', 'project.upres'],
  ['rotate an image by a few degrees', 'cascade.image.Transform'],
  ['halftone dots', 'cascade.geo.Scatter'],
  ['typewriter text effect', 'cascade.anim.TextAnimate'],
  ['random number with a seed', 'cascade.core.Random'],
  ['fade out the sound at the end', 'cascade.audio.Fade'],
  ['lower the music under a voice', 'cascade.audio.Mix'],
  ['hand drawn lines', 'project.pen-strokes'],
  ['extrude a logo into 3d', 'cascade.geo.PolyExtrude'],
  ['stack many exposures into one picture', 'cascade.image.Stack'],
  ['add bleed and crop marks', 'cascade.image.Frame'],
  ['cmyk preview', 'cascade.image.IccProof'],
  ['join several solids softly', 'cascade.geo.VolumeCombine', 'cascade.geo.PointsToVolume'],
  ['measure the average colour', 'cascade.image.Measure'],
  ['run the same steps for every piece', 'cascade.geo.ForEach', 'cascade.geo.Loop'],
  ['colour the points by height', 'cascade.geo.Attribute'],
  ['simulate fluid', 'cascade.geo.PointsToVolume', 'cascade.pop.Simulate'],
  ['wireframe of an app screen', 'project.ui-wireframe'],
  ['blend two pictures with a mask', 'cascade.image.Composite'],
  ['save a movie for instagram', 'cascade.video.Encode'],
];

/** Nothing in the library does these: the answer has to be empty. */
const NOTHING = ['send an email to a client', 'weather forecast for tomorrow', 'play a game of chess', 'login form with password', 'translate a letter into french',
  'send a slack message', 'book a flight to paris', 'sort my inbox by date', 'calculate the tax on an invoice', 'recipe for tomato soup', 'connect to a database', 'barcode scanner', 'play the piano'];

/** What is still answered there, wrongly: "scanner" reads as a 3D scan. */
const WRONG: Readonly<Record<string, string[]>> = { 'barcode scanner': ['cascade.geo.ModelFile'] };

/** Requests whose right node is not in the first five, as measured. */
const MISSES: readonly string[] = ['camera moving around an object', 'hand drawn lines'];

/** The first `count` of built-in and Commons nodes in one order, best first. */
async function first(search: string, count = 5): Promise<string[]> {
  const nodes = [...await listNodes(os.tmpdir()), ...commonsListings(os.tmpdir())];
  return filterNodes(nodes, { search }).nodes.slice(0, count).map((node) => node.module);
}

describe('node search in plain words', () => {
  it(`finds a right node in the first five for ${REQUESTS.length - MISSES.length} of ${REQUESTS.length} requests`, async () => {
    const missed: string[] = [];
    for (const [request, ...right] of REQUESTS) {
      const found = await first(request);
      if (!right.some((id) => found.includes(id))) missed.push(request);
    }
    expect(missed).toEqual(MISSES);
  });

  it('answers nothing when nothing is close', async () => {
    const answers = Object.fromEntries(await Promise.all(NOTHING.map(async (request) => [request, await first(request)] as const)));
    expect(answers).toEqual(Object.fromEntries(NOTHING.map((request) => [request, WRONG[request] ?? []])));
  });

  it('still finds every node one word found as plain text', async () => {
    const nodes = await listNodes(os.tmpdir());
    for (const word of ['image', 'blu', 'still-crop', 'vdb', 'print', 'loop', 'geo.Vol']) {
      const text = (node: (typeof nodes)[number]) => [node.module, node.label, node.description, ...node.tags, ...(node.replaces ?? [])].join(' ').toLowerCase();
      const found = new Set(filterNodes(nodes, { search: word, all: true }).nodes.map((node) => node.module));
      expect(nodes.filter((node) => text(node).includes(word.toLowerCase()) && !found.has(node.module)).map((node) => node.module)).toEqual([]);
    }
  });

  it('ranks name over tag over description, and copes with an unreadable project node', () => {
    const node = (module: string, description: string, tags: string[] = []) => ({ module, summary: description, description, tags });
    const nodes = [
      node('cascade.x.Third', 'Adds halftone to a picture.'), node('cascade.x.Second', 'Screens.', ['halftone']), node('cascade.x.Halftone', 'Screens.'),
      { module: 'project.Broken', summary: '(dynamic or unreadable definition)', tags: [] }, { module: 'project.HalftoneBroken', summary: '(dynamic or unreadable definition)', tags: [] },
    ];
    expect(filterNodes(nodes, { search: 'halftones' }).nodes.map((item) => item.module)).toEqual(['cascade.x.Halftone', 'project.HalftoneBroken', 'cascade.x.Second', 'cascade.x.Third']);
  });
});
