import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const BOT_WORKER_DISPATCH_METADATA_KEY = "__botWorkerDispatch";
const WRAPPED_PAYLOAD_KEY = "__botWorkerDispatchPayload";

export interface ResolveWorkerDispatchModelSelectionInput {
  readonly explicitModelSelection?: ModelSelection | null | undefined;
  readonly workerDefaultModelSelection?: ModelSelection | null | undefined;
  readonly callerModelSelection?: ModelSelection | null | undefined;
  readonly existingWorkerThread: boolean;
}

export const resolveWorkerDispatchModelSelection = (
  input: ResolveWorkerDispatchModelSelectionInput,
): ModelSelection | undefined => {
  if (input.explicitModelSelection !== undefined && input.explicitModelSelection !== null) {
    return input.explicitModelSelection;
  }
  if (input.existingWorkerThread) return undefined;
  return input.workerDefaultModelSelection ?? input.callerModelSelection ?? undefined;
};

export interface WorkerDispatchMetadata {
  readonly version: 1;
  readonly requestedModelSelection: ModelSelection | null;
  readonly modelSelection: ModelSelection | null;
}

export interface DecodedWorkerDispatchPayload {
  readonly payload: unknown;
  /** Undefined for legacy rows written before selection metadata existed. */
  readonly metadata: WorkerDispatchMetadata | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const decodeModelSelection = Schema.decodeUnknownOption(ModelSelection);

const parseStoredModelSelection = (value: unknown): ModelSelection | undefined => {
  const decoded = decodeModelSelection(value);
  if (Option.isNone(decoded)) return undefined;
  if (!isRecord(value)) return decoded.value;
  const instanceId = value["instanceId"];
  const model = value["model"];
  const options = value["options"];
  if (typeof instanceId !== "string" || typeof model !== "string") return decoded.value;
  if (options === undefined || options === null) {
    return { instanceId: ProviderInstanceId.make(instanceId), model };
  }
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    model,
    options: options as NonNullable<ModelSelection["options"]>,
  };
};

const decodeMetadata = (value: unknown): WorkerDispatchMetadata | undefined => {
  if (!isRecord(value) || value["version"] !== 1) return undefined;
  if (!hasOwn(value, "requestedModelSelection") || !hasOwn(value, "modelSelection")) {
    return undefined;
  }
  const requestedRaw = value["requestedModelSelection"];
  const effectiveRaw = value["modelSelection"];
  if (requestedRaw !== null && !isRecord(requestedRaw)) return undefined;
  if (effectiveRaw !== null && !isRecord(effectiveRaw)) return undefined;
  const requested = requestedRaw === null ? null : parseStoredModelSelection(requestedRaw);
  const effective = effectiveRaw === null ? null : parseStoredModelSelection(effectiveRaw);
  if (
    (requestedRaw !== null && requested === undefined) ||
    (effectiveRaw !== null && effective === undefined)
  ) {
    return undefined;
  }
  return {
    version: 1,
    requestedModelSelection: requested ?? null,
    modelSelection: effective ?? null,
  };
};

const normalizeJsonValue = (value: unknown): unknown => {
  try {
    return JSON.parse(JSON.stringify(value) ?? "null") as unknown;
  } catch {
    return null;
  }
};

export const withWorkerDispatchMetadata = (
  payload: unknown,
  metadata: WorkerDispatchMetadata,
): unknown => {
  const normalizedPayload = normalizeJsonValue(payload);
  if (
    isRecord(normalizedPayload) &&
    !hasOwn(normalizedPayload, BOT_WORKER_DISPATCH_METADATA_KEY) &&
    !hasOwn(normalizedPayload, WRAPPED_PAYLOAD_KEY)
  ) {
    return { ...normalizedPayload, [BOT_WORKER_DISPATCH_METADATA_KEY]: metadata };
  }
  return {
    [BOT_WORKER_DISPATCH_METADATA_KEY]: metadata,
    [WRAPPED_PAYLOAD_KEY]: normalizedPayload,
  };
};

export const encodeWorkerDispatchPayload = (
  payload: unknown,
  metadata: WorkerDispatchMetadata,
): string => JSON.stringify(withWorkerDispatchMetadata(payload, metadata));

export const decodeWorkerDispatchPayload = (payloadJson: string): DecodedWorkerDispatchPayload => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson) as unknown;
  } catch {
    return { payload: null, metadata: undefined };
  }
  if (!isRecord(parsed) || !hasOwn(parsed, BOT_WORKER_DISPATCH_METADATA_KEY)) {
    return { payload: parsed, metadata: undefined };
  }
  const metadata = decodeMetadata(parsed[BOT_WORKER_DISPATCH_METADATA_KEY]);
  if (metadata === undefined) {
    return { payload: parsed, metadata: undefined };
  }
  if (hasOwn(parsed, WRAPPED_PAYLOAD_KEY)) {
    return { payload: parsed[WRAPPED_PAYLOAD_KEY], metadata };
  }
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== BOT_WORKER_DISPATCH_METADATA_KEY) payload[key] = value;
  }
  return { payload, metadata };
};
