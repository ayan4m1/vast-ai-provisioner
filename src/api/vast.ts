import {
  CreateInstanceRequest,
  CreateInstanceResponse,
  Instance,
  Offer,
  OfferRequirements,
  Offers,
  ProvisionOptions
} from '../types.js';

const baseApiUrl = 'https://console.vast.ai/api/v0';

// prefix for the label of every instance this tool creates
export const instanceLabelPrefix = 'vast-ai-provisioner/';

export const getVastApiKey = (): string => {
  if (!process.env.VAST_API_KEY) {
    throw new Error('Missing VAST_API_KEY environment variable!');
  }

  return process.env.VAST_API_KEY;
};

export const searchOffers = async (
  options: ProvisionOptions,
  { diskGb, minVramGb }: OfferRequirements
): Promise<Offer[]> => {
  const response = await fetch(`${baseApiUrl}/search/asks`, {
    method: 'PUT',
    body: JSON.stringify({
      q: {
        type: 'on-demand',
        verified: { eq: true },
        rentable: { eq: true },
        rented: { eq: false },
        num_gpus: { eq: options.numGpus ?? 1 },
        gpu_ram: { gte: minVramGb * 1024 },
        disk_space: { gte: diskGb },
        dph_total: { lte: options.maxHourlyCost },
        inet_down: { gte: options.minInetDown },
        reliability: { gte: options.minReliability },
        direct_port_count: { lte: options.maxPorts },
        ...(options.region?.length && {
          geolocation: { in: options.region.map((code) => code.toUpperCase()) }
        }),
        limit: 25,
        order: [
          ['dph_total', 'asc'],
          ['inet_down', 'asc']
        ]
      }
    }),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    redirect: 'follow'
  });

  if (!response.ok) {
    throw new Error(
      `Offer search failed (HTTP ${response.status}): ${await response.text()}`
    );
  }

  const { offers } = (await response.json()) as unknown as Offers;

  return offers;
};

/**
 * Sends an authenticated request to the Vast API, throwing on HTTP errors.
 */
const vastRequest = async <T>(
  path: string,
  init: RequestInit = {}
): Promise<T> => {
  const response = await fetch(`${baseApiUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${getVastApiKey()}`,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(
      `Vast API ${path} failed (HTTP ${response.status}): ${await response.text()}`
    );
  }

  return (await response.json()) as unknown as T;
};

export const createInstance = (
  offerId: number,
  request: CreateInstanceRequest
): Promise<CreateInstanceResponse> =>
  vastRequest<CreateInstanceResponse>(`/asks/${offerId}`, {
    method: 'PUT',
    body: JSON.stringify(request)
  });

export const getInstances = async (): Promise<Instance[]> => {
  const { instances } = await vastRequest<{ instances: Instance[] }>(
    '/instances/'
  );

  return instances;
};

export const getInstance = async (instanceId: number): Promise<Instance> => {
  const { instances } = await vastRequest<{ instances: Instance | null }>(
    `/instances/${instanceId}/`
  );

  if (!instances) {
    throw new Error(`Instance ${instanceId} not found!`);
  }

  return instances;
};

const setInstanceState = async (
  instanceId: number,
  state: 'running' | 'stopped'
): Promise<void> => {
  await vastRequest(`/instances/${instanceId}`, {
    method: 'PUT',
    body: JSON.stringify({ state })
  });
};

export const startInstance = (instanceId: number): Promise<void> =>
  setInstanceState(instanceId, 'running');

export const stopInstance = (instanceId: number): Promise<void> =>
  setInstanceState(instanceId, 'stopped');

export const destroyInstance = async (instanceId: number): Promise<void> => {
  await vastRequest(`/instances/${instanceId}`, { method: 'DELETE' });
};
