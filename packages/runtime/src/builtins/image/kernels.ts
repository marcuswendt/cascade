import type { AssetCapability } from "@cascade/contracts";

import type { ImageCodec } from "./codec.js";
import { jsKernels } from "./kernelsJs.js";
import type { KernelOverrides, PixelKernels } from "./kernelTypes.js";

/**
 * The kernels a node cooks with: the host's faster ones where it has them
 * (`assets.kernels`, or `assets.codec.kernels` for the headless host's sharp),
 * the JS reference kernels for everything else. A host that cannot start its
 * native backend simply does not supply it, so graphs run everywhere and only
 * their speed differs.
 */
export function kernelsOf(assets: AssetCapability): PixelKernels {
  const host = assets as AssetCapability & { kernels?: KernelOverrides; codec?: ImageCodec };
  const overrides = host.kernels ?? host.codec?.kernels;
  return overrides ? { ...jsKernels, ...overrides } : jsKernels;
}
