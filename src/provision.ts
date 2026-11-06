import { ExitPromptError } from '@inquirer/core';

import {
  createInstance,
  destroyInstance,
  getVastApiKey,
  instanceLabelPrefix,
  searchOffers,
  stopInstance
} from './api/vast.js';
import { printInstanceSummary, waitForRunning } from './instances.js';
import { buildScript } from './script.js';
import { readScript } from './catalog.js';
import { uploadScript } from './api/pastebin.js';
import {
  calculateDiskSize,
  calculateHourlyCosts,
  calculateMinVram
} from './sizing.js';
import { CreateInstanceRequest, ProvisionOptions } from './types.js';
import {
  chooseModules,
  chooseOffer,
  chooseTemplate,
  confirmDeployment
} from './prompts.js';

const registerShutdownHandlers = (instanceId: number): void => {
  let handling = false;

  const stop = async (): Promise<void> => {
    if (handling) {
      return;
    }
    handling = true;

    try {
      await stopInstance(instanceId);

      console.log(`Instance ${instanceId} stopped! Exiting...`);
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  };

  const destroy = async (): Promise<void> => {
    if (handling) {
      return;
    }
    handling = true;

    try {
      await destroyInstance(instanceId);

      console.log(`Instance ${instanceId} destroyed! Exiting...`);
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  };

  const detach = (): void => {
    if (handling) {
      return;
    }
    handling = true;

    console.log(
      `Detached, instance ${instanceId} is still running! Manage it later with: vast-ai-provisioner stop|destroy ${instanceId}`
    );
    process.exit(0);
  };

  console.log(
    '\nPress S to stop, D to detach (leave running), or Ctrl-C to destroy...'
  );

  // raw mode delivers single keypresses, and Ctrl-C arrives as data, not SIGINT
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  process.stdin.on('data', (key: string) => {
    if (key === 's' || key === 'S') {
      void stop();
    } else if (key === 'd' || key === 'D') {
      detach();
    } else if (key === '\u0003') {
      void destroy();
    }
  });
  // fallback for non-TTY stdin, where Ctrl-C is still delivered as a signal
  process.on('SIGINT', () => void destroy());
};

export const provision = async (options: ProvisionOptions): Promise<void> => {
  try {
    const template = await chooseTemplate(options);
    const { modules, hfToken } = await chooseModules(template);

    const diskSizeBytes = calculateDiskSize(template, modules);
    const offers = await searchOffers(options, {
      diskGb: diskSizeBytes / 1e9,
      minVramGb: calculateMinVram(options, modules)
    });
    const offer = await chooseOffer(options, offers, diskSizeBytes);

    const confirmed = await confirmDeployment({
      template,
      modules,
      offer,
      diskSizeBytes,
      hfToken,
      hourlyCosts: calculateHourlyCosts(offer, diskSizeBytes)
    });

    if (!confirmed) {
      return console.log('Exiting because user declined to deploy.');
    }

    console.log(
      `Deploying ${template.name} to offer ${offer.id} (${offer.gpu_name})...`
    );

    const environmentVars: Record<string, string> = {
      ...template.environment
    };

    // set after the template defaults so a user-provided token always wins
    if (hfToken) {
      environmentVars.HF_TOKEN = hfToken;
    }

    if (template.script) {
      environmentVars.PROVISIONER_SCRIPT = await uploadScript(
        buildScript(template, modules, await readScript(template))
      );
    }

    const request: CreateInstanceRequest = {
      extra_env: environmentVars,
      disk: diskSizeBytes / 1e9, // convert to GB
      label: `${instanceLabelPrefix}${template.id}`,
      target_state: 'running',
      cancel_unavail: true,
      vm: false
    };

    if (template.hash) {
      request.template_hash_id = template.hash;
    } else if (template.tag) {
      request.image = template.tag;
      request.runtype = template.runType;
    }

    // fail before deploying if the key is missing
    getVastApiKey();

    const result = await createInstance(offer.id, request);

    if (!result.success || !result.new_contract) {
      console.error(
        `Failed to create instance: ${result.msg ?? result.error ?? 'unknown error'}`
      );
      process.exitCode = 1;
      return;
    }

    const instanceId = result.new_contract;

    console.log(`Instance ${instanceId} created!`);

    // register first so the instance can be stopped or destroyed while waiting
    registerShutdownHandlers(instanceId);

    try {
      await printInstanceSummary(await waitForRunning(instanceId));
      if (template.script) {
        console.log(
          'Note: the provisioning script may still be downloading files.'
        );
      }
    } catch (error) {
      console.warn(error instanceof Error ? error.message : error);
    }
  } catch (error: unknown) {
    if (error instanceof ExitPromptError) {
      console.log('User requested cancellation of the provisioning process...');
    } else {
      console.error(error);
      process.exitCode = 1;
    }
  }
};
