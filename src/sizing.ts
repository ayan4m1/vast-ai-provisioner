import { Module, Offer, ProvisionOptions, Template } from './types.js';

/**
 * Returns the larger of the --min-vram option and the largest module VRAM
 * requirement, in GB.
 */
export const calculateMinVram = (
  options: ProvisionOptions,
  modules: Module[]
): number => {
  const neediest = modules.reduce<Module | undefined>(
    (prev, curr) => ((curr.minVram ?? 0) > (prev?.minVram ?? 0) ? curr : prev),
    undefined
  );

  if (neediest?.minVram && neediest.minVram > options.minVram) {
    console.log(
      `${neediest.name} requires ${neediest.minVram} GB VRAM, raising minimum from ${options.minVram} GB`
    );
    return neediest.minVram;
  }

  return options.minVram;
};

/**
 * Sums the template size and every unique module file size, rounded up to the
 * nearest gigabyte. Returns bytes.
 */
export const calculateDiskSize = (
  template: Template,
  modules: Module[]
): number => {
  let diskSizeBytes = template.size;
  const seenUrls = new Set<string>();

  // do not count any URL more than once, sum up total added size
  for (const module of modules) {
    for (const [url, size] of module.fileSizes.entries()) {
      if (!seenUrls.has(url)) {
        seenUrls.add(url);
        diskSizeBytes += size;
      }
    }
  }

  // round up to nearest gigabyte
  return Math.ceil(diskSizeBytes / 1e9) * 1e9;
};

/**
 * Returns the $/hr cost of an offer while running and while stopped.
 */
export const calculateHourlyCosts = (
  offer: Offer,
  diskSizeBytes: number
): { running: number; stopped: number } => {
  // storage_cost is $/GB/month, Vast bills a month as 30 days
  const hourlyDiskCost =
    (offer.storage_cost / (30 * 24)) * (diskSizeBytes / 1e9);

  return {
    running: offer.search.gpuCostPerHour + hourlyDiskCost,
    stopped: hourlyDiskCost
  };
};
