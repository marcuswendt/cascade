/**
 * Icons a node definition can name that Studio's own chrome does not use.
 * Icon.svelte loads this file on demand; add node icons here, not there.
 * The accepted names are listed in doc/PROJECT_AUTHORING.md.
 */
import CloudSun from '@lucide/svelte/icons/cloud-sun';
import Telescope from '@lucide/svelte/icons/telescope';
import Rainbow from '@lucide/svelte/icons/rainbow';
import Mountain from '@lucide/svelte/icons/mountain';
import Crop from '@lucide/svelte/icons/crop';
import Contrast from '@lucide/svelte/icons/contrast';
import Scan from '@lucide/svelte/icons/scan';
import Spline from '@lucide/svelte/icons/spline';
import Dot from '@lucide/svelte/icons/dot';
import Grid2x2 from '@lucide/svelte/icons/grid-2x2';
import Tag from '@lucide/svelte/icons/tag';
import Aperture from '@lucide/svelte/icons/aperture';
import Gauge from '@lucide/svelte/icons/gauge';
import Wind from '@lucide/svelte/icons/wind';
import Combine from '@lucide/svelte/icons/combine';
import Group from '@lucide/svelte/icons/group';
import FileOutput from '@lucide/svelte/icons/file-output';
import Sparkles from '@lucide/svelte/icons/sparkles';
import Binary from '@lucide/svelte/icons/binary';
import Radar from '@lucide/svelte/icons/radar';
import ArrowRightLeft from '@lucide/svelte/icons/arrow-right-left';
import Bell from '@lucide/svelte/icons/bell';
import Database from '@lucide/svelte/icons/database';
import File from '@lucide/svelte/icons/file';
import Heart from '@lucide/svelte/icons/heart';
import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
import CircleQuestionMark from '@lucide/svelte/icons/circle-question-mark';
import Merge from '@lucide/svelte/icons/merge';
import Eraser from '@lucide/svelte/icons/eraser';
import CircleDashed from '@lucide/svelte/icons/circle-dashed';
import ArrowUpFromDot from '@lucide/svelte/icons/arrow-up-from-dot';
import Rotate3d from '@lucide/svelte/icons/rotate-3d';
import FlipHorizontal2 from '@lucide/svelte/icons/flip-horizontal-2';
import Slice from '@lucide/svelte/icons/slice';
import Boxes from '@lucide/svelte/icons/boxes';
import Cuboid from '@lucide/svelte/icons/cuboid';
import Maximize2 from '@lucide/svelte/icons/maximize-2';
import Waves from '@lucide/svelte/icons/waves';
import Droplets from '@lucide/svelte/icons/droplets';
import PackageOpen from '@lucide/svelte/icons/package-open';

export const nodeIcons: Record<string, unknown> = {
  CloudSun, Telescope, Rainbow, Mountain, Crop, Contrast, Scan, Spline, Dot, Grid2x2, Tag,
  Aperture, Gauge, Wind, Combine, Group, FileOutput, Sparkles, Binary, Radar,
  ArrowRightLeft, Bell, Database, File, Heart, RotateCcw, CircleQuestionMark,
  Merge, Eraser, CircleDashed, ArrowUpFromDot, Rotate3d, FlipHorizontal2, Slice, Boxes, Cuboid, Maximize2, Waves, Droplets,
  PackageOpen,
  Restart: RotateCcw,
  Question: CircleQuestionMark,
  CircleHelp: CircleQuestionMark,
};
