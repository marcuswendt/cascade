import type { NodeExecutionContext } from "@cascade/contracts";

import {
  activeShot, applyEase, assertEase, assertMode, clamp01, clockText, counterText, decodeText, parseClock,
  readKeys, readShots, sampleKeys, typewriterText, wiggleValue,
} from "./curves.js";
import type {
  easeDefinition, keyframesDefinition, sequenceDefinition, textAnimateDefinition, wiggleDefinition,
} from "./definitions.js";

export function executeKeyframes(context: NodeExecutionContext<typeof keyframesDefinition>): void {
  const { props } = context;
  const keys = readKeys("cascade.anim.Keyframes", props.keys);
  const ease = assertEase("cascade.anim.Keyframes", props.ease);
  context.outputs.value.set(sampleKeys(keys, props.frame, ease, { bezier: props.bezier, steps: props.steps }));
}

export function executeEase(context: NodeExecutionContext<typeof easeDefinition>): void {
  const ease = assertEase("cascade.anim.Ease", context.props.ease);
  context.outputs.value.set(applyEase(ease, context.inputs.value, { bezier: context.props.bezier, steps: context.props.steps }));
}

export function executeWiggle(context: NodeExecutionContext<typeof wiggleDefinition>): void {
  const { props } = context;
  const seconds = (props.frame - 1) / Math.max(1, props.fps);
  context.outputs.value.set(props.center + props.amplitude * wiggleValue(props.seed, seconds, props.frequency, props.octaves));
}

export function executeTextAnimate(context: NodeExecutionContext<typeof textAnimateDefinition>): void {
  const { props } = context;
  const node = "cascade.anim.TextAnimate";
  const mode = assertMode(node, props.mode);
  const timing = { frame: props.frame, start: props.start, duration: props.duration };
  const progress = props.duration <= 0 ? (props.frame >= props.start ? 1 : 0) : clamp01((props.frame - props.start) / props.duration);
  let text: string;
  let done = progress >= 1;
  switch (mode) {
    case "decode":
      text = decodeText(props.text, timing, { charset: props.charset, seed: props.seed, settle: props.settle, rate: props.rate, scrambleBefore: props.scrambleBefore });
      break;
    case "typewriter":
      text = typewriterText(props.text, timing, { cursor: props.cursor, fps: props.fps });
      break;
    case "counter":
      text = counterText(timing, { from: props.from, to: props.to, decimals: props.decimals, pad: props.pad, prefix: props.prefix, suffix: props.suffix, ease: assertEase(node, props.ease) });
      break;
    case "clock":
      text = clockText(timing, { startSeconds: parseClock(node, props.clockStart), rate: props.clockRate, fps: props.fps, showSeconds: props.showSeconds, blink: props.blink, colonOff: props.colonOff });
      done = false;
      break;
  }
  context.outputs.text.set(text);
  context.outputs.progress.set(progress);
  context.outputs.done.set(done);
}

export function executeSequence(context: NodeExecutionContext<typeof sequenceDefinition>): void {
  const { props } = context;
  const shots = readShots("cascade.anim.Sequence", props.shots);
  const state = activeShot(shots, props.frame, assertEase("cascade.anim.Sequence", props.ease));
  const fps = Math.max(1, props.fps);
  context.outputs.shot.set(state?.name ?? "");
  context.outputs.index.set(state?.index ?? -1);
  context.outputs.frame.set(state?.local ?? 0);
  context.outputs.time.set((state?.local ?? 0) / fps);
  context.outputs.progress.set(state?.progress ?? 0);
  context.outputs.opacity.set(state?.opacity ?? 0);
  context.outputs.active.set(state !== null);
}
