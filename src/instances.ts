import chalk from 'chalk';
import { sprintf } from 'sprintf-js';
import { setTimeout as sleep } from 'timers/promises';
import { confirm } from '@inquirer/prompts';
import { InvalidArgumentError } from '@commander-js/extra-typings';

import {
  destroyInstance,
  getInstance,
  getInstances,
  instanceLabelPrefix,
  startInstance,
  stopInstance
} from './api/vast.js';
import { loadTemplate } from './catalog.js';
import {
  DestroyOptions,
  Instance,
  ListOptions,
  StartOptions,
  Template
} from './types.js';

export type WaitOptions = {
  timeoutMs?: number;
  intervalMs?: number;
};

export const parseInstanceId = (value: string): number => {
  const id = parseInt(value, 10);

  if (isNaN(id) || id <= 0) {
    throw new InvalidArgumentError('Instance ID must be a positive integer.');
  }

  return id;
};

const isReady = (instance: Instance): boolean =>
  instance.actual_status === 'running' &&
  Boolean(instance.public_ipaddr) &&
  Object.keys(instance.ports ?? {}).length > 0;

const describeState = (instance: Instance): string =>
  instance.actual_status ?? instance.cur_state ?? 'unknown';

/**
 * Polls an instance until it is running with its ports mapped.
 */
export const waitForRunning = async (
  instanceId: number,
  { timeoutMs = 20 * 60 * 1000, intervalMs = 30 * 1000 }: WaitOptions = {}
): Promise<Instance> => {
  const deadline = Date.now() + timeoutMs;
  let lastMessage = '';
  // a restarted instance reports "exited" until it begins loading
  let sawProgress = false;

  console.log(`Waiting for instance ${instanceId} to start...`);

  for (;;) {
    const instance = await getInstance(instanceId);

    if (isReady(instance)) {
      return instance;
    }

    const state = describeState(instance);
    const message = instance.status_msg?.trim()
      ? `${state}: ${instance.status_msg.trim()}`
      : state;

    if (message !== lastMessage) {
      console.log(chalk.dim(`  ${message}`));
      lastMessage = message;
    }

    if (state === 'offline' || (state === 'exited' && sawProgress)) {
      throw new Error(`Instance ${instanceId} failed to start (${message})`);
    }

    if (state !== 'exited') {
      sawProgress = true;
    }

    if (Date.now() + intervalMs > deadline) {
      throw new Error(
        `Timed out waiting for instance ${instanceId} to start (${message})`
      );
    }

    await sleep(intervalMs);
  }
};

/**
 * Finds the template an instance was deployed with, using its label.
 */
export const templateFromLabel = async (
  label: string | null
): Promise<Template | undefined> => {
  if (!label?.startsWith(instanceLabelPrefix)) {
    return undefined;
  }

  try {
    return await loadTemplate(label.slice(instanceLabelPrefix.length));
  } catch {
    return undefined;
  }
};

const getHostPort = (instance: Instance, port: string): string | undefined =>
  instance.ports?.[`${port}/tcp`]?.[0]?.HostPort;

/**
 * Builds links for each PORTAL_CONFIG entry of the template, falling back to
 * the raw port mappings when the template does not define any.
 */
export const formatLinks = (
  instance: Instance,
  template?: Template
): string[] => {
  const ip = instance.public_ipaddr;

  if (!ip) {
    return [];
  }

  const portalConfig = template?.environment?.PORTAL_CONFIG;

  if (!portalConfig) {
    return Object.entries(instance.ports ?? {}).map(
      ([port, mappings]) => `${port} -> ${ip}:${mappings[0]?.HostPort}`
    );
  }

  const token = instance.jupyter_token
    ? `?token=${instance.jupyter_token}`
    : '';

  // entries are "host:externalPort:internalPort:path:Name"
  return portalConfig.split('|').flatMap((entry) => {
    const [, port, , path, ...nameParts] = entry.split(':');
    const hostPort = getHostPort(instance, port);

    if (!hostPort) {
      return [];
    }

    return [`${nameParts.join(':')}: http://${ip}:${hostPort}${path}${token}`];
  });
};

export const printInstanceSummary = async (
  instance: Instance
): Promise<void> => {
  const template = await templateFromLabel(instance.label);
  const links = formatLinks(instance, template);

  console.log(`
${chalk.bold(`Instance ${instance.id}`)}${instance.label ? ` (${instance.label})` : ''}
State: ${describeState(instance)}
GPU: ${instance.num_gpus}x ${instance.gpu_name}
Cost: $${instance.dph_total.toFixed(3)}/hr
Address: ${instance.public_ipaddr ?? 'unassigned'}`);

  if (links.length) {
    console.log(`Links:\n${links.map((link) => `  ${link}`).join('\n')}`);
  }
};

export const listInstances = async ({ all }: ListOptions): Promise<void> => {
  const instances = (await getInstances()).filter(
    (instance) => all || instance.label?.startsWith(instanceLabelPrefix)
  );

  if (!instances.length) {
    return console.log(
      all ? 'No instances.' : 'No instances created by this tool.'
    );
  }

  console.log(
    chalk.bold(
      sprintf(
        '%-10s %-32s %-10s %-16s %10s %s',
        'ID',
        'Label',
        'State',
        'GPU',
        'Cost',
        'Address'
      )
    )
  );

  for (const instance of instances) {
    console.log(
      sprintf(
        '%-10d %-32.32s %-10s %-16.16s %10s %s',
        instance.id,
        instance.label ?? '',
        describeState(instance),
        `${instance.num_gpus}x ${instance.gpu_name}`,
        `$${instance.dph_total.toFixed(3)}/hr`,
        instance.public_ipaddr ?? ''
      )
    );
  }
};

export const showStatus = async (instanceId: number): Promise<void> =>
  printInstanceSummary(await getInstance(instanceId));

export const start = async (
  instanceId: number,
  { wait }: StartOptions
): Promise<void> => {
  await startInstance(instanceId);
  console.log(`Start requested for instance ${instanceId}.`);

  if (!wait) {
    return;
  }

  await printInstanceSummary(await waitForRunning(instanceId));
};

export const stop = async (instanceId: number): Promise<void> => {
  await stopInstance(instanceId);
  console.log(
    `Instance ${instanceId} stopped. Storage is still billed until it is destroyed.`
  );
};

export const destroy = async (
  instanceId: number,
  { yes }: DestroyOptions
): Promise<void> => {
  if (!yes) {
    const instance = await getInstance(instanceId);
    const confirmed = await confirm({
      message: `Destroy instance ${instanceId}${instance.label ? ` (${instance.label})` : ''} and ALL of its data?`,
      default: false
    });

    if (!confirmed) {
      return console.log('Exiting because user declined to destroy.');
    }
  }

  await destroyInstance(instanceId);
  console.log(`Instance ${instanceId} destroyed.`);
};
