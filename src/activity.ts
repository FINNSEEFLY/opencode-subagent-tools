import { asRecord, compactJson } from "./record";
import { textLength, truncateHead, truncateTail } from "./text";

export const ACTIVITY_SECTION = {
  state: "state",
  background: "background",
  pendingPermissions: "pendingPermissions",
  toolCalls: "toolCalls",
  lastText: "lastText",
  lastError: "lastError",
  compactionSummary: "compactionSummary",
} as const;

export type ActivitySection = (typeof ACTIVITY_SECTION)[keyof typeof ACTIVITY_SECTION];

export const ACTIVITY_SECTIONS: readonly ActivitySection[] =
  Object.values(ACTIVITY_SECTION);

const ACTIVITY_SECTION_SET: ReadonlySet<string> = new Set(ACTIVITY_SECTIONS);

export const isActivitySection = (value: unknown): value is ActivitySection =>
  typeof value === "string" && ACTIVITY_SECTION_SET.has(value);

export const TOOL_CALL_STATUS = {
  streaming: "streaming",
  running: "running",
  completed: "completed",
  error: "error",
} as const;

export type ToolCallStatus = (typeof TOOL_CALL_STATUS)[keyof typeof TOOL_CALL_STATUS];

export const TOOL_CALL_STATUSES: readonly ToolCallStatus[] =
  Object.values(TOOL_CALL_STATUS);

const TOOL_CALL_STATUS_SET: ReadonlySet<string> = new Set(TOOL_CALL_STATUSES);

export const isToolCallStatus = (value: unknown): value is ToolCallStatus =>
  typeof value === "string" && TOOL_CALL_STATUS_SET.has(value);

export const ACTIVE_TOOL_CALL_STATUSES: ReadonlySet<ToolCallStatus> = new Set([
  TOOL_CALL_STATUS.streaming,
  TOOL_CALL_STATUS.running,
]);

export const OUTPUT_TOOL_CALL_STATUSES: ReadonlySet<ToolCallStatus> = new Set([
  TOOL_CALL_STATUS.completed,
  TOOL_CALL_STATUS.error,
]);

export const TOOL_CALL_SCOPE = {
  active: "active",
  recent: "recent",
  all: "all",
} as const;

export type ToolCallScope = (typeof TOOL_CALL_SCOPE)[keyof typeof TOOL_CALL_SCOPE];

export const TOOL_CALL_SCOPES: readonly ToolCallScope[] = Object.values(TOOL_CALL_SCOPE);

const TOOL_CALL_SCOPE_SET: ReadonlySet<string> = new Set(TOOL_CALL_SCOPES);

export const isToolCallScope = (value: unknown): value is ToolCallScope =>
  typeof value === "string" && TOOL_CALL_SCOPE_SET.has(value);

export const TOOL_CALL_FIELD = {
  input: "input",
  output: "output",
  error: "error",
  metadata: "metadata",
} as const;

export type ToolCallField = (typeof TOOL_CALL_FIELD)[keyof typeof TOOL_CALL_FIELD];

export const TOOL_CALL_FIELDS: readonly ToolCallField[] = Object.values(TOOL_CALL_FIELD);

const TOOL_CALL_FIELD_SET: ReadonlySet<string> = new Set(TOOL_CALL_FIELDS);

export const isToolCallField = (value: unknown): value is ToolCallField =>
  typeof value === "string" && TOOL_CALL_FIELD_SET.has(value);

export interface ToolFile {
  uri: string;
  mime: string;
  name?: string;
}

export interface ToolOutput {
  text?: string;
  files?: ToolFile[];
}

export interface ToolError {
  type: string;
  message: string;
  status?: number;
  responseBody?: string;
  retryAfterMs?: number;
}

export interface ActivityError extends ToolError {
  source: "assistant" | "tool";
  toolID?: string;
  toolName?: string;
}

export interface ActivityToolCall {
  id: string;
  name: string;
  status: ToolCallStatus;
  executed?: boolean;
  createdAt?: number;
  ranAt?: number;
  completedAt?: number;
  runningForMs?: number;
  durationMs?: number;
  input?: string;
  output?: ToolOutput;
  error?: ToolError;
  metadata?: string;
}

export interface PendingPermission {
  id: string;
  action: string;
  resources: string[];
  metadata?: string;
  message?: string;
  source?: { messageID: string; toolCallID: string };
}

export interface ParsedActivity {
  toolCalls: ActivityToolCall[];
  lastText?: string;
  lastError?: ActivityError;
  compactionSummary?: string;
  /** The transcript could not be read: sections are empty or absent. */
  malformed: boolean;
}

type UnknownRecord = Record<string, unknown>;

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 ? text : undefined;
};

/** Streaming input is a partial string; collapse its line breaks for one-line output. */
export const collapseToolInput = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\r\n]+/g, " ").trim();
  return text.length > 0 ? text : undefined;
};

/** Running/completed/error input is an object; use compact JSON. */
export const compactToolInput = (value: unknown): string | undefined =>
  typeof value === "string" ? collapseToolInput(value) : compactJson(value);

const inputText = (state: UnknownRecord): string | undefined =>
  state.status === TOOL_CALL_STATUS.streaming
    ? collapseToolInput(state.input)
    : compactToolInput(state.input);

const parseToolOutput = (content: unknown): ToolOutput | undefined => {
  if (!Array.isArray(content)) return undefined;
  const texts: string[] = [];
  const files: ToolFile[] = [];
  for (const raw of content) {
    const part = asRecord(raw);
    if (!part) continue;
    if (part.type === "text") {
      if (typeof part.text === "string" && part.text.trim().length > 0) {
        texts.push(part.text);
      }
      continue;
    }
    if (part.type === "file") {
      const uri = nonEmptyString(part.uri);
      const mime = nonEmptyString(part.mime);
      if (!uri || !mime) continue;
      const name = nonEmptyString(part.name);
      files.push({ uri, mime, ...(name ? { name } : {}) });
    }
  }
  const output: ToolOutput = {};
  if (texts.length > 0) output.text = texts.join("\n\n");
  if (files.length > 0) output.files = files;
  return output.text !== undefined || output.files !== undefined ? output : undefined;
};

const parseToolError = (value: unknown): ToolError | undefined => {
  const record = asRecord(value);
  if (!record) return undefined;
  const type = typeof record.type === "string" ? record.type.trim() : "";
  const message = typeof record.message === "string" ? record.message.trim() : "";
  if (type.length === 0 && message.length === 0) return undefined;
  const error: ToolError = { type: type.length > 0 ? type : "Error", message };
  const status = finiteNumber(record.status);
  if (status !== undefined) error.status = status;
  const response = asRecord(record.response);
  if (response && typeof response.body === "string" && response.body.length > 0) {
    error.responseBody = response.body;
  }
  const retryAfterMs = finiteNumber(record.retryAfterMs);
  if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs;
  return error;
};

const readToolCall = (part: UnknownRecord, now: number): ActivityToolCall | undefined => {
  const name = nonEmptyString(part.name);
  const id = nonEmptyString(part.id);
  const state = asRecord(part.state);
  const status = state?.status;
  if (!name || !id || typeof status !== "string" || !isToolCallStatus(status)) {
    return undefined;
  }
  const stateRecord = state as UnknownRecord;
  const time = asRecord(part.time);
  const createdAt = finiteNumber(time?.created);
  const ranAt = finiteNumber(time?.ran);
  const completedAt = finiteNumber(time?.completed);

  const call: ActivityToolCall = { id, name, status };
  if (typeof part.executed === "boolean") call.executed = part.executed;
  if (createdAt !== undefined) call.createdAt = createdAt;
  if (ranAt !== undefined) call.ranAt = ranAt;
  if (completedAt !== undefined) call.completedAt = completedAt;
  if (ACTIVE_TOOL_CALL_STATUSES.has(status) && ranAt !== undefined) {
    call.runningForMs = Math.max(0, Math.floor(now - ranAt));
  }
  if (
    OUTPUT_TOOL_CALL_STATUSES.has(status) &&
    ranAt !== undefined &&
    completedAt !== undefined
  ) {
    call.durationMs = Math.max(0, Math.floor(completedAt - ranAt));
  }
  const input = inputText(stateRecord);
  if (input !== undefined) call.input = input;
  if (OUTPUT_TOOL_CALL_STATUSES.has(status)) {
    const output = parseToolOutput(stateRecord.content);
    if (output) call.output = output;
  }
  if (status === TOOL_CALL_STATUS.error) {
    const error = parseToolError(stateRecord.error);
    if (error) call.error = error;
  }
  const metadata = compactJson(stateRecord.metadata);
  if (metadata !== undefined) call.metadata = metadata;
  return call;
};

const textPartsOf = (message: UnknownRecord): string[] | undefined => {
  if (!Array.isArray(message.content)) return undefined;
  const texts: string[] = [];
  for (const raw of message.content) {
    const part = asRecord(raw);
    if (!part || part.type !== "text") continue;
    if (typeof part.text !== "string" || part.text.trim().length === 0) continue;
    texts.push(part.text);
  }
  return texts.length > 0 ? texts : undefined;
};

const lastAssistantText = (messages: readonly UnknownRecord[]): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type !== "assistant") continue;
    const texts = textPartsOf(message);
    if (texts) return texts.join("\n\n");
  }
  return undefined;
};

interface ToolErrorRef {
  id: string;
  name: string;
  error: ToolError;
}

const findLastError = (
  messages: readonly UnknownRecord[],
  errorsByMessage: ReadonlyMap<UnknownRecord, readonly ToolErrorRef[]>,
): ActivityError | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type !== "assistant") continue;
    const assistantError = parseToolError(message.error);
    if (assistantError) return { ...assistantError, source: "assistant" };
    const tools = errorsByMessage.get(message) ?? [];
    const tool = tools[tools.length - 1];
    if (tool) {
      return {
        ...tool.error,
        source: "tool",
        toolID: tool.id,
        toolName: tool.name,
      };
    }
  }
  return undefined;
};

interface CompactionWindow {
  /** Index of the first message after the latest completed compaction. */
  start: number;
  summary?: string;
}

const findCompactionWindow = (messages: readonly UnknownRecord[]): CompactionWindow => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.type !== "compaction" || message.status !== "completed") continue;
    const summary = typeof message.summary === "string" ? message.summary.trim() : "";
    return {
      start: index + 1,
      ...(summary.length > 0 ? { summary } : {}),
    };
  }
  return { start: 0 };
};

/**
 * Extract the transcript sections from messages after the latest completed
 * compaction. A non-array response or a malformed message makes the whole
 * transcript unavailable; unknown content parts are ignored.
 */
export const parseActivityMessages = (
  messages: unknown,
  now = Date.now(),
): ParsedActivity => {
  if (!Array.isArray(messages)) {
    return { toolCalls: [], malformed: true };
  }
  const valid: UnknownRecord[] = [];
  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) return { toolCalls: [], malformed: true };
    valid.push(message);
  }

  const window = findCompactionWindow(valid);
  const transcript = valid.slice(window.start);

  const toolCalls: ActivityToolCall[] = [];
  const errorsByMessage = new Map<UnknownRecord, ToolErrorRef[]>();
  for (const message of transcript) {
    if (!Array.isArray(message.content)) continue;
    const messageErrors: ToolErrorRef[] = [];
    for (const raw of message.content) {
      const part = asRecord(raw);
      if (!part || part.type !== "tool") continue;
      const call = readToolCall(part, now);
      if (!call) continue;
      toolCalls.push(call);
      if (call.status === TOOL_CALL_STATUS.error && call.error) {
        messageErrors.push({ id: call.id, name: call.name, error: call.error });
      }
    }
    errorsByMessage.set(message, messageErrors);
  }

  const parsed: ParsedActivity = { toolCalls, malformed: false };
  const lastText = lastAssistantText(transcript);
  if (lastText !== undefined) parsed.lastText = lastText;
  const lastError = findLastError(transcript, errorsByMessage);
  if (lastError !== undefined) parsed.lastError = lastError;
  if (window.summary !== undefined) parsed.compactionSummary = window.summary;
  return parsed;
};

export interface ToolCallSelectionQuery {
  scope: ToolCallScope;
  fields: ReadonlySet<ToolCallField>;
  limit: number;
  ids?: ReadonlySet<string>;
  requestedIds?: readonly string[];
  name?: string;
  statuses?: ReadonlySet<ToolCallStatus>;
}

export interface SelectedToolCalls {
  calls: ActivityToolCall[];
  omitted: number;
  missingIds: string[];
}

export const selectToolCalls = (
  all: readonly ActivityToolCall[],
  query: ToolCallSelectionQuery,
): SelectedToolCalls => {
  const knownIds = new Set(all.map((call) => call.id));
  const missingIds = query.requestedIds?.filter((id) => !knownIds.has(id)) ?? [];
  let matching = all.filter((call) => {
    if (query.ids && !query.ids.has(call.id)) return false;
    if (query.name !== undefined && call.name !== query.name) return false;
    if (query.statuses && !query.statuses.has(call.status)) return false;
    return !(
      query.scope === TOOL_CALL_SCOPE.active &&
      !ACTIVE_TOOL_CALL_STATUSES.has(call.status)
    );
  });
  const omitted = Math.max(0, matching.length - query.limit);
  if (omitted > 0) matching = matching.slice(-query.limit);
  return { calls: matching, omitted, missingIds };
};

export const projectToolCall = (
  call: ActivityToolCall,
  fields: ReadonlySet<ToolCallField>,
): ActivityToolCall => {
  const projected: ActivityToolCall = {
    id: call.id,
    name: call.name,
    status: call.status,
  };
  if (call.executed !== undefined) projected.executed = call.executed;
  if (call.createdAt !== undefined) projected.createdAt = call.createdAt;
  if (call.ranAt !== undefined) projected.ranAt = call.ranAt;
  if (call.completedAt !== undefined) projected.completedAt = call.completedAt;
  if (call.runningForMs !== undefined) projected.runningForMs = call.runningForMs;
  if (call.durationMs !== undefined) projected.durationMs = call.durationMs;
  if (fields.has(TOOL_CALL_FIELD.input) && call.input !== undefined) {
    projected.input = call.input;
  }
  if (fields.has(TOOL_CALL_FIELD.output) && call.output !== undefined) {
    projected.output = {
      ...(call.output.text !== undefined ? { text: call.output.text } : {}),
      ...(call.output.files
        ? { files: call.output.files.map((file) => ({ ...file })) }
        : {}),
    };
  }
  if (fields.has(TOOL_CALL_FIELD.error) && call.error !== undefined) {
    projected.error = { ...call.error };
  }
  if (fields.has(TOOL_CALL_FIELD.metadata) && call.metadata !== undefined) {
    projected.metadata = call.metadata;
  }
  return projected;
};

export interface ActivityTextFields {
  toolCalls: ActivityToolCall[];
  lastError?: ActivityError;
  lastText?: string;
  compactionSummary?: string;
}

export interface ActivityBudgetResult extends ActivityTextFields {
  truncated: boolean;
}

const cloneToolCall = (call: ActivityToolCall): ActivityToolCall => ({
  ...call,
  ...(call.output
    ? {
        output: {
          ...(call.output.text !== undefined ? { text: call.output.text } : {}),
          ...(call.output.files
            ? { files: call.output.files.map((file) => ({ ...file })) }
            : {}),
        },
      }
    : {}),
  ...(call.error ? { error: { ...call.error } } : {}),
});

/**
 * Spend `maxChars` on textual content only: `lastError`, then tool calls
 * newest-first (`error`, `output.text`, `input`, `metadata`), then `lastText`
 * from the end, then `compactionSummary` from the start. Omitted fields pass
 * their share to the next field.
 */
export const applyTextBudget = (
  fields: ActivityTextFields,
  maxChars: number,
): ActivityBudgetResult => {
  const toolCalls = fields.toolCalls.map(cloneToolCall);
  let remaining = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0;
  let truncated = false;

  const cutHead = (value: string): string | undefined => {
    if (value.length === 0) return value;
    if (remaining <= 0) {
      truncated = true;
      return undefined;
    }
    const cut = truncateHead(value, remaining);
    remaining -= textLength(cut.text);
    if (cut.truncated) truncated = true;
    return cut.text.length > 0 ? cut.text : undefined;
  };

  const cutTail = (value: string): string | undefined => {
    if (value.length === 0) return value;
    if (remaining <= 0) {
      truncated = true;
      return undefined;
    }
    const cut = truncateTail(value, remaining);
    remaining -= textLength(cut.text);
    if (cut.truncated) truncated = true;
    return cut.text.length > 0 ? cut.text : undefined;
  };

  const cutError = <T extends ToolError>(error: T): T | undefined => {
    const copy = { ...error } as T & { responseBody?: string };
    const message = cutHead(copy.message);
    if (message === undefined) return undefined;
    copy.message = message;
    if (copy.responseBody !== undefined) {
      const body = cutHead(copy.responseBody);
      if (body === undefined) delete copy.responseBody;
      else copy.responseBody = body;
    }
    return copy;
  };

  let lastError: ActivityError | undefined = fields.lastError;
  if (lastError !== undefined) {
    lastError = cutError(lastError);
  }

  for (let index = toolCalls.length - 1; index >= 0; index--) {
    const call = toolCalls[index];
    if (call.error !== undefined) {
      const error = cutError(call.error);
      if (error === undefined) delete call.error;
      else call.error = error;
    }
    if (call.output?.text !== undefined) {
      const text = cutHead(call.output.text);
      if (text === undefined) delete call.output.text;
      else call.output.text = text;
      if (
        call.output.text === undefined &&
        (call.output.files === undefined || call.output.files.length === 0)
      ) {
        delete call.output;
      }
    }
    if (call.input !== undefined) {
      const input = cutHead(call.input);
      if (input === undefined) delete call.input;
      else call.input = input;
    }
    if (call.metadata !== undefined) {
      const metadata = cutHead(call.metadata);
      if (metadata === undefined) delete call.metadata;
      else call.metadata = metadata;
    }
  }

  let lastText = fields.lastText;
  if (lastText !== undefined) {
    lastText = cutTail(lastText);
  }

  let compactionSummary = fields.compactionSummary;
  if (compactionSummary !== undefined) {
    compactionSummary = cutHead(compactionSummary);
  }

  return {
    toolCalls,
    ...(lastError !== undefined ? { lastError } : {}),
    ...(lastText !== undefined ? { lastText } : {}),
    ...(compactionSummary !== undefined ? { compactionSummary } : {}),
    truncated,
  };
};
