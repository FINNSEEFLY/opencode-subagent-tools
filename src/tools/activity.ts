import type { Plugin } from "@opencode/plugin";
import type { ToolEditor } from "@opencode/plugin/promise/tool";
import {
  ACTIVITY_SECTIONS,
  ACTIVITY_SECTION,
  TOOL_CALL_FIELDS,
  TOOL_CALL_SCOPES,
  TOOL_CALL_SCOPE,
  TOOL_CALL_STATUSES,
  applyTextBudget,
  isActivitySection,
  isToolCallField,
  isToolCallScope,
  isToolCallStatus,
  parseActivityMessages,
  projectToolCall,
  selectToolCalls,
  type ActivityError,
  type ActivitySection,
  type ActivityToolCall,
  type ParsedActivity,
  type PendingPermission,
  type ToolCallField,
  type ToolCallScope,
  type ToolCallSelectionQuery,
  type ToolCallStatus,
  type ToolError,
} from "../activity";
import type { Access } from "../access";
import {
  BACKGROUND_JOB_SCHEMA,
  backgroundJobLabel,
  isSessionActive,
  type BackgroundJobDetail,
  type BackgroundJobInfo,
  type BackgroundJobStore,
} from "../background";
import type { Config } from "../config";
import { errorMessage, toolError } from "../errors";
import type { LiveStore } from "../live-state";
import { asRecord, compactJson, hasOwn } from "../record";
import {
  MAX_AGENT_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  type SessionInfoLike,
} from "../session";
import {
  OUTCOME_RUN_STATUS,
  OUTCOMES,
  RUN_STATUS,
  RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  isOutcome,
  runStatusIsIdle,
  type Outcome,
  type RunStatus,
} from "../status";
import { duration, escapeText, sanitizeDisplayText } from "../text";
import { readBoundedInteger, readToolInput, requireSessionID } from "./input";
import { TOOL } from "./names";
import { formatPropertyDescription, resolveToolOutputStrategy } from "./output";

const DEFAULT_MAX_CHARS = 4000;
const MIN_MAX_CHARS = 200;
const MAX_MAX_CHARS = 12000;
const DEFAULT_TOOL_CALL_LIMIT = 10;
const MAX_TOOL_CALL_LIMIT = 100;

const INCLUDE_HINT =
  `include must be an array of section names; use one or more of: ` +
  `${ACTIVITY_SECTIONS.join(", ")}.`;

const TRANSCRIPT_SECTIONS: ReadonlySet<ActivitySection> = new Set([
  ACTIVITY_SECTION.toolCalls,
  ACTIVITY_SECTION.lastText,
  ACTIVITY_SECTION.lastError,
  ACTIVITY_SECTION.compactionSummary,
]);

const PERMISSION_WARNING =
  "permission requests could not be read; pendingPermissions is omitted.";

const TOOL_FILE_SCHEMA = {
  type: "object",
  properties: {
    uri: { type: "string" },
    mime: { type: "string" },
    name: { type: "string" },
  },
  required: ["uri", "mime"],
  additionalProperties: false,
} as const;

const TOOL_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string" },
    files: { type: "array", items: TOOL_FILE_SCHEMA },
  },
  additionalProperties: false,
} as const;

const TOOL_ERROR_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string" },
    message: { type: "string" },
    status: { type: "number" },
    responseBody: { type: "string" },
    retryAfterMs: { type: "number" },
  },
  required: ["type", "message"],
  additionalProperties: false,
} as const;

const ACTIVITY_ERROR_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string", enum: ["assistant", "tool"] },
    type: { type: "string" },
    message: { type: "string" },
    status: { type: "number" },
    responseBody: { type: "string" },
    retryAfterMs: { type: "number" },
    toolID: { type: "string" },
    toolName: { type: "string" },
  },
  required: ["source", "type", "message"],
  additionalProperties: false,
} as const;

const PENDING_PERMISSION_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    action: { type: "string" },
    resources: { type: "array", items: { type: "string" } },
    metadata: { type: "string" },
    message: { type: "string" },
    source: {
      type: "object",
      properties: {
        messageID: { type: "string" },
        toolCallID: { type: "string" },
      },
      required: ["messageID", "toolCallID"],
      additionalProperties: false,
    },
  },
  required: ["id", "action", "resources"],
  additionalProperties: false,
} as const;

export const ACTIVITY_TOOL_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    status: { type: "string", enum: [...TOOL_CALL_STATUSES] },
    executed: { type: "boolean" },
    createdAt: { type: "number" },
    ranAt: { type: "number" },
    completedAt: { type: "number" },
    runningForMs: { type: "number" },
    durationMs: { type: "number" },
    input: { type: "string" },
    output: TOOL_OUTPUT_SCHEMA,
    error: TOOL_ERROR_SCHEMA,
    metadata: { type: "string" },
  },
  required: ["id", "name", "status"],
  additionalProperties: false,
} as const;

const ACTIVITY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    status: { type: "string", enum: [...RUN_STATUSES] },
    outcome: { type: "string", enum: [...OUTCOMES] },
    active: {
      type: "boolean",
      description: "True when the session is running, unknown, or owns background work.",
    },
    backgroundJob: BACKGROUND_JOB_SCHEMA,
    pendingPermissions: {
      type: "array",
      items: PENDING_PERMISSION_SCHEMA,
      description: "Pending permission requests for the session.",
    },
    toolCalls: {
      type: "array",
      items: ACTIVITY_TOOL_SCHEMA,
      description:
        "Selected tool calls, oldest first. Structural fields are always present; input, output, error, and metadata appear when requested in fields.",
    },
    omittedToolCalls: {
      type: "integer",
      description: "Matching tool calls not returned because of limit.",
    },
    lastText: { type: "string" },
    lastError: ACTIVITY_ERROR_SCHEMA,
    compactionSummary: { type: "string" },
    scope: { type: "string", enum: ["since-last-compaction"] },
    truncated: {
      type: "boolean",
      description: "True when the maxChars budget cut or omitted text.",
    },
    warning: { type: "string" },
  },
  required: ["sessionID"],
  additionalProperties: false,
} as const;

export interface ActivityOutput {
  sessionID: string;
  status?: RunStatus;
  outcome?: Outcome;
  active?: boolean;
  backgroundJob?: BackgroundJobInfo;
  pendingPermissions?: PendingPermission[];
  toolCalls?: ActivityToolCall[];
  omittedToolCalls?: number;
  lastText?: string;
  lastError?: ActivityError;
  compactionSummary?: string;
  scope?: "since-last-compaction";
  truncated?: boolean;
  warning?: string;
}

export interface ActivityDeps {
  config: Config;
  access: Access;
  live: LiveStore;
  background: BackgroundJobStore;
  session: Plugin.Context["session"];
  permission: Plugin.Context["permission"];
}

type ContextReadResult = { ok: true; value: unknown } | { ok: false; error: unknown };

type SectionLoad<T> =
  | { readonly kind: "skipped" }
  | { readonly kind: "loaded"; readonly value: T; readonly warnings: readonly string[] }
  | { readonly kind: "unavailable"; readonly warnings: readonly string[] };

const readInclude = (value: unknown): Set<ActivitySection> => {
  if (value === undefined) return toolError(`include is required. ${INCLUDE_HINT}`);
  if (!Array.isArray(value)) return toolError(INCLUDE_HINT);
  if (value.length === 0) return toolError(`include is empty. ${INCLUDE_HINT}`);

  const sections = new Set<ActivitySection>();
  const unknown: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" || !isActivitySection(raw)) {
      unknown.push(typeof raw === "string" ? raw : String(raw));
      continue;
    }
    if (sections.has(raw)) {
      return toolError(`include contains duplicate section "${raw}".`);
    }
    sections.add(raw);
  }
  if (unknown.length > 0) {
    return toolError(
      `Unknown include value(s): ${unknown.join(", ")}. Use one or more of: ${ACTIVITY_SECTIONS.join(", ")}.`,
    );
  }
  return sections;
};

const TOOL_CALLS_QUERY_KEY_LIST = [
  "scope",
  "fields",
  "limit",
  "ids",
  "name",
  "statuses",
] as const;

const TOOL_CALLS_QUERY_KEYS: ReadonlySet<string> = new Set(TOOL_CALLS_QUERY_KEY_LIST);

const defaultToolCallsQuery = (scope: ToolCallScope = TOOL_CALL_SCOPE.active) => ({
  scope,
  fields: new Set<ToolCallField>(),
  limit: scope === TOOL_CALL_SCOPE.all ? MAX_TOOL_CALL_LIMIT : DEFAULT_TOOL_CALL_LIMIT,
});

const readToolCallsQuery = (
  value: unknown,
  hasQuery: boolean,
  wantsToolCalls: boolean,
): ToolCallSelectionQuery & { requestedIds?: readonly string[] } => {
  if (hasQuery && !wantsToolCalls) {
    return toolError('toolCalls requires include to contain "toolCalls".');
  }
  if (!hasQuery) return defaultToolCallsQuery();
  const record = asRecord(value);
  if (!record) return toolError("toolCalls must be an object.");

  for (const key of Object.keys(record)) {
    if (!TOOL_CALLS_QUERY_KEYS.has(key)) {
      return toolError(
        `Unknown toolCalls option "${key}". Allowed options: ${TOOL_CALLS_QUERY_KEY_LIST.join(", ")}.`,
      );
    }
  }

  let scope: ToolCallScope = TOOL_CALL_SCOPE.active;
  if (record.scope !== undefined) {
    if (!isToolCallScope(record.scope)) {
      return toolError(`toolCalls.scope must be one of: ${TOOL_CALL_SCOPES.join(", ")}.`);
    }
    scope = record.scope;
  }

  const fields = new Set<ToolCallField>();
  if (record.fields !== undefined) {
    if (!Array.isArray(record.fields)) {
      return toolError(
        `toolCalls.fields must be an array of: ${TOOL_CALL_FIELDS.join(", ")}.`,
      );
    }
    for (const raw of record.fields) {
      if (!isToolCallField(raw)) {
        return toolError(
          `Unknown toolCalls.fields value "${String(raw)}". Use one or more of: ${TOOL_CALL_FIELDS.join(", ")}.`,
        );
      }
      if (fields.has(raw)) {
        return toolError(`toolCalls.fields contains duplicate value "${raw}".`);
      }
      fields.add(raw);
    }
  }

  let limit =
    scope === TOOL_CALL_SCOPE.all ? MAX_TOOL_CALL_LIMIT : DEFAULT_TOOL_CALL_LIMIT;
  if (record.limit !== undefined) {
    if (
      typeof record.limit !== "number" ||
      !Number.isInteger(record.limit) ||
      record.limit < 1 ||
      record.limit > MAX_TOOL_CALL_LIMIT
    ) {
      return toolError(
        `toolCalls.limit must be a whole number from 1 to ${MAX_TOOL_CALL_LIMIT}.`,
      );
    }
    limit = record.limit;
  }

  let ids: Set<string> | undefined;
  let requestedIds: string[] | undefined;
  if (record.ids !== undefined) {
    if (!Array.isArray(record.ids) || record.ids.length === 0) {
      return toolError("toolCalls.ids must be a non-empty array of tool call IDs.");
    }
    ids = new Set<string>();
    requestedIds = [];
    for (const raw of record.ids) {
      if (typeof raw !== "string" || raw.trim().length === 0) {
        return toolError("toolCalls.ids must contain non-empty strings.");
      }
      const id = raw.trim();
      if (ids.has(id)) {
        return toolError(`toolCalls.ids contains duplicate value "${id}".`);
      }
      ids.add(id);
      requestedIds.push(id);
    }
  }

  let name: string | undefined;
  if (record.name !== undefined) {
    if (typeof record.name !== "string" || record.name.trim().length === 0) {
      return toolError("toolCalls.name must be a non-empty string.");
    }
    name = record.name.trim();
  }

  let statuses: Set<ToolCallStatus> | undefined;
  if (record.statuses !== undefined) {
    if (!Array.isArray(record.statuses) || record.statuses.length === 0) {
      return toolError(
        `toolCalls.statuses must be a non-empty array of: ${TOOL_CALL_STATUSES.join(", ")}.`,
      );
    }
    statuses = new Set<ToolCallStatus>();
    for (const raw of record.statuses) {
      if (!isToolCallStatus(raw)) {
        return toolError(
          `Unknown toolCalls.statuses value "${String(raw)}". Use one or more of: ${TOOL_CALL_STATUSES.join(", ")}.`,
        );
      }
      if (statuses.has(raw)) {
        return toolError(`toolCalls.statuses contains duplicate value "${raw}".`);
      }
      statuses.add(raw);
    }
  }

  return {
    scope,
    fields,
    limit,
    ...(ids ? { ids, requestedIds: requestedIds ?? [] } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(statuses ? { statuses } : {}),
  };
};

const requestsAny = (
  requested: ReadonlySet<ActivitySection>,
  sections: ReadonlySet<ActivitySection>,
): boolean => {
  for (const section of sections) {
    if (requested.has(section)) return true;
  }
  return false;
};

const warningsOf = <T>(load: SectionLoad<T>): readonly string[] =>
  load.kind === "skipped" ? [] : load.warnings;

const readPermissionRequests = (result: unknown): PendingPermission[] | undefined => {
  if (!Array.isArray(result)) return undefined;
  const permissions: PendingPermission[] = [];
  for (const raw of result) {
    const record = asRecord(raw);
    if (!record) return undefined;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const action = typeof record.action === "string" ? record.action.trim() : "";
    if (id.length === 0 || action.length === 0) return undefined;
    if (
      !Array.isArray(record.resources) ||
      record.resources.some((resource) => typeof resource !== "string")
    ) {
      return undefined;
    }
    const resources = record.resources as string[];
    const permission: PendingPermission = { id, action, resources };
    const metadata = compactJson(record.metadata);
    if (metadata !== undefined) permission.metadata = metadata;
    const message = typeof record.message === "string" ? record.message.trim() : "";
    if (message.length > 0) permission.message = message;
    const source = asRecord(record.source);
    if (source?.type === "tool") {
      const messageID =
        typeof source.messageID === "string" ? source.messageID.trim() : "";
      const toolCallID = typeof source.id === "string" ? source.id.trim() : "";
      if (messageID.length > 0 && toolCallID.length > 0) {
        permission.source = { messageID, toolCallID };
      }
    }
    permissions.push(permission);
  }
  return permissions;
};

const loadPendingPermissions = async (
  requested: boolean,
  permission: ActivityDeps["permission"],
  sessionID: string,
  signal: AbortSignal | undefined,
): Promise<SectionLoad<PendingPermission[]>> => {
  if (!requested) return { kind: "skipped" };
  let result: unknown;
  try {
    result = await permission.list({ sessionID }, { signal });
  } catch (error) {
    if (signal?.aborted) {
      return toolError("Aborted while reading pending permissions.");
    }
    return {
      kind: "unavailable",
      warnings: [`pending permissions could not be read: ${errorMessage(error)}`],
    };
  }
  if (signal?.aborted) {
    return toolError("Aborted while reading pending permissions.");
  }
  const permissions = readPermissionRequests(result);
  if (permissions === undefined) {
    return { kind: "unavailable", warnings: [PERMISSION_WARNING] };
  }
  return { kind: "loaded", value: permissions, warnings: [] };
};

const createContextReader = (
  session: ActivityDeps["session"],
  sessionID: string,
  signal: AbortSignal | undefined,
): (() => Promise<ContextReadResult>) => {
  let pending: Promise<ContextReadResult> | undefined;
  return () => {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(() => session.context({ sessionID }, { signal }))
      .then(
        (value): ContextReadResult => ({ ok: true, value }),
        (error): ContextReadResult => ({ ok: false, error }),
      );
    return pending;
  };
};

interface LoadBackgroundInput {
  background: BackgroundJobStore;
  session: ActivityDeps["session"];
  sessionID: string;
  status: RunStatus;
  requested: boolean;
  readContext: () => Promise<ContextReadResult>;
  signal?: AbortSignal;
}

const loadBackgroundJob = async ({
  background,
  session,
  sessionID,
  status,
  requested,
  readContext,
  signal,
}: LoadBackgroundInput): Promise<BackgroundJobInfo | undefined> => {
  const stored = background.backgroundJobFor(sessionID);
  if (
    stored !== undefined ||
    !requested ||
    !runStatusIsIdle(status) ||
    background.hasSnapshot(sessionID)
  ) {
    return stored;
  }
  const contextRead = await readContext();
  if (signal?.aborted) {
    return toolError("Aborted while reading background work.");
  }
  const probe = await background.probe({
    session,
    targetID: sessionID,
    signal,
    preloadedContext: contextRead.ok ? contextRead.value : undefined,
  });
  if (signal?.aborted) {
    return toolError("Aborted while reading background work.");
  }
  return probe.backgroundJob;
};

const loadTranscript = async (
  requested: boolean,
  readContext: () => Promise<ContextReadResult>,
  signal: AbortSignal | undefined,
): Promise<SectionLoad<ParsedActivity>> => {
  if (!requested) return { kind: "skipped" };
  const contextRead = await readContext();
  if (signal?.aborted) {
    return toolError("Aborted while reading context.");
  }
  if (!contextRead.ok) {
    return {
      kind: "unavailable",
      warnings: [`context unavailable: ${errorMessage(contextRead.error)}`],
    };
  }
  const parsed = parseActivityMessages(contextRead.value);
  if (!Array.isArray(contextRead.value)) {
    return {
      kind: "loaded",
      value: parsed,
      warnings: ["context unavailable: server returned no message list"],
    };
  }
  if (parsed.malformed) {
    return {
      kind: "loaded",
      value: parsed,
      warnings: ["context unavailable: server returned malformed messages"],
    };
  }
  return { kind: "loaded", value: parsed, warnings: [] };
};

interface TranscriptOutput {
  fields: Partial<ActivityOutput>;
  truncated: boolean;
  warnings: string[];
}

const transcriptOutput = (
  parsed: ParsedActivity | undefined,
  requested: ReadonlySet<ActivitySection>,
  query: ToolCallSelectionQuery,
  maxChars: number,
): TranscriptOutput => {
  if (!parsed) return { fields: {}, truncated: false, warnings: [] };
  const wantsToolCalls = requested.has(ACTIVITY_SECTION.toolCalls);
  const wantsLastText = requested.has(ACTIVITY_SECTION.lastText);
  const wantsLastError = requested.has(ACTIVITY_SECTION.lastError);
  const wantsCompaction = requested.has(ACTIVITY_SECTION.compactionSummary);

  const selection = wantsToolCalls ? selectToolCalls(parsed.toolCalls, query) : undefined;
  const projected =
    selection?.calls.map((call) => projectToolCall(call, query.fields)) ?? [];

  const budget = applyTextBudget(
    {
      toolCalls: projected,
      ...(wantsLastError && parsed.lastError !== undefined
        ? { lastError: parsed.lastError }
        : {}),
      ...(wantsLastText && parsed.lastText !== undefined
        ? { lastText: parsed.lastText }
        : {}),
      ...(wantsCompaction && parsed.compactionSummary !== undefined
        ? { compactionSummary: parsed.compactionSummary }
        : {}),
    },
    maxChars,
  );

  const warnings: string[] = [];
  if (!parsed.malformed && selection && selection.missingIds.length > 0) {
    warnings.push(`unknown tool call IDs: ${selection.missingIds.join(", ")}`);
  }

  return {
    fields: {
      ...(wantsToolCalls ? { toolCalls: budget.toolCalls } : {}),
      ...(wantsToolCalls && selection && selection.omitted > 0
        ? { omittedToolCalls: selection.omitted }
        : {}),
      ...(wantsLastError && budget.lastError !== undefined
        ? { lastError: budget.lastError }
        : {}),
      ...(wantsLastText && budget.lastText !== undefined
        ? { lastText: budget.lastText }
        : {}),
      ...(wantsCompaction && budget.compactionSummary !== undefined
        ? { compactionSummary: budget.compactionSummary }
        : {}),
    },
    truncated: budget.truncated,
    warnings,
  };
};

const sessionHeading = (sessionID: string, info: SessionInfoLike): string => {
  const agent = sanitizeDisplayText(info.agent, MAX_AGENT_NAME_LENGTH);
  const title = sanitizeDisplayText(info.title, MAX_TITLE_LENGTH);
  const details: string[] = [];
  if (agent.length > 0) details.push(escapeText(agent));
  if (title.length > 0) details.push(`"${escapeText(title)}"`);
  return details.length > 0
    ? `Session ${sessionID} (${details.join(", ")})`
    : `Session ${sessionID}`;
};

const shortDuration = (ms: number): string => {
  const floored = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0));
  return floored < 1000 ? `${floored}ms` : duration(floored);
};

const toolErrorText = (error: ToolError): string => {
  const type = error.type.trim();
  const message = error.message.trim();
  if (type.length === 0) return message.length > 0 ? message : "unknown error";
  return message.length > 0 ? `${type}: ${message}` : type;
};

const activityErrorText = (error: ActivityError): string => {
  const formatted = toolErrorText(error);
  if (error.source !== "tool") return formatted;
  const name = error.toolName ?? "tool";
  const id = error.toolID ? ` [${error.toolID}]` : "";
  return `tool ${name}${id}: ${formatted}`;
};

const permissionText = (permission: PendingPermission): string => {
  const resources = permission.resources.map(escapeText).join(", ");
  let text = `${escapeText(permission.action)} [${escapeText(permission.id)}] resources=[${resources}]`;
  if (permission.source) text += ` source=${escapeText(permission.source.toolCallID)}`;
  return text;
};

const jobDetailText = (job: BackgroundJobDetail): string => {
  switch (job.kind) {
    case "shell":
      return `${job.shellID} "${job.command}"`;
    case "image":
      return `${job.path} (${job.model})`;
    case "video":
      return job.path;
    case "subagent":
      return `${job.childSessionID} (${job.agent}: ${job.description})`;
    case "codemode":
      return job.jobID;
  }
};

const backgroundJobText = (job: BackgroundJobInfo): string => {
  const label = backgroundJobLabel(job);
  if (!job.jobs || job.jobs.length === 0) return label;
  return `${label} — ${job.jobs.map(jobDetailText).join("; ")}`;
};

const toolLine = (tool: ActivityToolCall): string => {
  const details: string[] = [tool.status];
  if (tool.runningForMs !== undefined) details.push(shortDuration(tool.runningForMs));
  if (tool.durationMs !== undefined) details.push(shortDuration(tool.durationMs));
  let line = `- ${tool.name} (${details.join(", ")}) [${tool.id}]`;
  const segments: string[] = [];
  if (tool.input !== undefined) segments.push(tool.input);
  if (tool.output?.text !== undefined) segments.push(tool.output.text);
  if (tool.output?.files) {
    for (const file of tool.output.files) {
      segments.push(`[file: ${file.uri} (${file.mime})]`);
    }
  }
  if (tool.error !== undefined) segments.push(`error: ${toolErrorText(tool.error)}`);
  if (tool.metadata !== undefined) segments.push(`metadata: ${tool.metadata}`);
  if (segments.length > 0) {
    line += `: ${segments[0]}`;
    for (let index = 1; index < segments.length; index++) {
      line += ` => ${segments[index]}`;
    }
  }
  return line;
};

const renderActivityText = (
  output: ActivityOutput,
  info: SessionInfoLike,
  toolCallsScope?: ToolCallScope,
): string => {
  const lines: string[] = [sessionHeading(output.sessionID, info)];

  if (output.status !== undefined) {
    const state = output.outcome
      ? `State: ${output.status}; last run ${output.outcome}`
      : `State: ${output.status}`;
    lines.push(state);
  }
  if (output.backgroundJob !== undefined) {
    lines.push(`Background: ${backgroundJobText(output.backgroundJob)}`);
  }
  if (output.pendingPermissions !== undefined) {
    const permissions = output.pendingPermissions;
    lines.push(
      `Pending permissions: ${
        permissions.length > 0 ? permissions.map(permissionText).join("; ") : "none"
      }`,
    );
  }
  if (output.toolCalls !== undefined) {
    const calls = output.toolCalls;
    if (calls.length === 0) {
      lines.push("Tool calls: none");
    } else {
      const total = calls.length + (output.omittedToolCalls ?? 0);
      const parts: string[] = [];
      if (toolCallsScope) parts.push(toolCallsScope);
      if (output.omittedToolCalls !== undefined && output.omittedToolCalls > 0) {
        parts.push(`${calls.length} of ${total}`);
      }
      const suffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
      lines.push(`Tool calls${suffix}:`);
      for (const tool of calls) lines.push(toolLine(tool));
    }
  }
  if (output.lastError !== undefined) {
    lines.push(`Last error: ${activityErrorText(output.lastError)}`);
  }
  if (output.lastText !== undefined) {
    lines.push(`Last assistant text:\n${output.lastText}`);
  }
  if (output.compactionSummary !== undefined) {
    lines.push(`Compaction summary:\n${output.compactionSummary}`);
  }
  if (output.scope !== undefined) lines.push("Scope: since last compaction");
  if (output.truncated) lines.push("Some text was truncated to fit maxChars.");
  if (output.warning !== undefined) lines.push(`Warning: ${output.warning}`);
  return lines.join("\n");
};

export const registerActivityTool = (
  editor: ToolEditor,
  { config, access, live, background, session, permission }: ActivityDeps,
) => {
  const outputStrategy = resolveToolOutputStrategy(
    config.allowedOutputFormats,
    TOOL.activity,
  );

  editor.add({
    name: TOOL.activity,
    description:
      "Read a bounded snapshot of one session, returning only the sections named in include. " +
      "`state` reports status, outcome, and activity; `background` reports known background work and details; `pendingPermissions` lists pending permission requests with resources and source. " +
      "`toolCalls` selects tool calls by scope, IDs, name, and statuses, and projects the requested input, output, error, and metadata fields without changing which calls are selected. " +
      "`lastText`, `lastError`, and `compactionSummary` cover the transcript since the latest compaction. " +
      "Text content is capped by maxChars. Read-only; readPolicy bounds which sessions can be read.",
    input: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID, e.g. ses_..." },
        include: {
          type: "array",
          minItems: 1,
          uniqueItems: true,
          items: { type: "string", enum: [...ACTIVITY_SECTIONS] },
          description:
            "Sections to return. At least one is required; duplicates and unknown values are rejected.",
        },
        toolCalls: {
          type: "object",
          description:
            'Selects tool calls when include contains toolCalls. Defaults to { scope: "active", fields: [] }.',
          properties: {
            scope: {
              type: "string",
              enum: [...TOOL_CALL_SCOPES],
              description:
                "active: streaming/running calls; recent: last limit calls of any status; all: up to limit calls of any status.",
            },
            fields: {
              type: "array",
              uniqueItems: true,
              items: { type: "string", enum: [...TOOL_CALL_FIELDS] },
              description:
                "Optional tool-call fields to add: input, output, error, metadata. Does not change selection.",
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: MAX_TOOL_CALL_LIMIT,
              description: `Newest matching calls to keep (1..${MAX_TOOL_CALL_LIMIT}). Defaults to ${DEFAULT_TOOL_CALL_LIMIT} for active/recent and ${MAX_TOOL_CALL_LIMIT} for all.`,
            },
            ids: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: { type: "string" },
              description: "Exact tool call IDs to select.",
            },
            name: {
              type: "string",
              description: "Exact tool name to select.",
            },
            statuses: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: { type: "string", enum: [...TOOL_CALL_STATUSES] },
              description: "Tool call statuses to select.",
            },
          },
          additionalProperties: false,
        },
        maxChars: {
          type: "integer",
          minimum: MIN_MAX_CHARS,
          maximum: MAX_MAX_CHARS,
          description: `Total budget for textual content. Defaults to ${DEFAULT_MAX_CHARS}; accepts ${MIN_MAX_CHARS} to ${MAX_MAX_CHARS}.`,
        },
        ...outputStrategy.formatProperty(
          formatPropertyDescription(outputStrategy, "structured output"),
        ),
      },
      required: ["sessionID", "include"],
      additionalProperties: false,
    },
    output: outputStrategy.schema(ACTIVITY_OUTPUT_SCHEMA),
    options: { namespace: config.namespace },
    execute: async (rawInput, context) => {
      const { input, format } = readToolInput(rawInput, outputStrategy);
      const requested = readInclude(input?.include);
      const maxChars = readBoundedInteger(
        input?.maxChars,
        DEFAULT_MAX_CHARS,
        MIN_MAX_CHARS,
        MAX_MAX_CHARS,
        "maxChars",
      );
      const sessionID = requireSessionID(input?.sessionID);
      const wantsToolCalls = requested.has(ACTIVITY_SECTION.toolCalls);
      const hasToolCallsInput = hasOwn(rawInput, "toolCalls");
      const rawToolCalls = hasToolCallsInput ? asRecord(rawInput)?.toolCalls : undefined;
      const toolCallsQuery = readToolCallsQuery(
        rawToolCalls,
        hasToolCallsInput,
        wantsToolCalls,
      );

      const info = await access.readTarget(sessionID, context);
      if (context?.signal?.aborted) {
        return toolError("Aborted before activity was read.");
      }

      // A tool call proves the caller is executing, even when the last
      // persisted run ended earlier. Do not report a finished status for self.
      const self = context?.sessionID === sessionID;
      const status = self ? RUN_STATUS.running : live.statusFor(info, sessionID);

      const transcriptRequested = requestsAny(requested, TRANSCRIPT_SECTIONS);
      const wantsState = requested.has(ACTIVITY_SECTION.state);
      const wantsBackground = requested.has(ACTIVITY_SECTION.background);
      const signal = context?.signal;
      const readContext = createContextReader(session, sessionID, signal);

      const backgroundJob = await loadBackgroundJob({
        background,
        session,
        sessionID,
        status,
        requested: wantsState || wantsBackground,
        readContext,
        signal,
      });
      const active = isSessionActive(status, backgroundJob);
      const outcome: Outcome | undefined =
        !self &&
        isOutcome(info.outcome) &&
        TERMINAL_RUN_STATUSES.has(status) &&
        OUTCOME_RUN_STATUS[info.outcome] === status
          ? info.outcome
          : undefined;

      const pendingPermissions = await loadPendingPermissions(
        requested.has(ACTIVITY_SECTION.pendingPermissions),
        permission,
        sessionID,
        signal,
      );
      const transcript = await loadTranscript(transcriptRequested, readContext, signal);

      const transcriptFields = transcriptOutput(
        transcript.kind === "loaded" ? transcript.value : undefined,
        requested,
        toolCallsQuery,
        maxChars,
      );
      const warnings = [
        ...warningsOf(pendingPermissions),
        ...warningsOf(transcript),
        ...transcriptFields.warnings,
      ];
      const output: ActivityOutput = {
        sessionID,
        ...(wantsState
          ? {
              status,
              active,
              ...(outcome !== undefined ? { outcome } : {}),
            }
          : {}),
        ...(wantsBackground && backgroundJob !== undefined ? { backgroundJob } : {}),
        ...(pendingPermissions.kind === "loaded"
          ? { pendingPermissions: pendingPermissions.value }
          : {}),
        ...transcriptFields.fields,
        ...(transcriptRequested ? { scope: "since-last-compaction" as const } : {}),
        ...(transcriptFields.truncated ? { truncated: true } : {}),
        ...(warnings.length > 0 ? { warning: warnings.join("; ") } : {}),
      };

      return outputStrategy.respond(
        renderActivityText(
          output,
          info,
          wantsToolCalls ? toolCallsQuery.scope : undefined,
        ),
        output,
        format,
      );
    },
  });
};
