import type { Plugin } from "@opencode/plugin";
import type { ToolEditor } from "@opencode/plugin/promise/tool";
import type { Access } from "../access";
import {
  BACKGROUND_JOB_SCHEMA,
  backgroundJobLabel,
  isSessionActive,
  type BackgroundJobInfo,
  type BackgroundJobStore,
} from "../background";
import type { Config } from "../config";
import type { Discovery } from "../discovery";
import { errorMessage, toolError } from "../errors";
import { compactNumber, formatCost } from "../format";
import type { LiveStore } from "../live-state";
import {
  normalizeSessionID,
  type ModelInfoLike,
  type ModelRefLike,
  type UsageMessage,
} from "../session";
import { RUN_STATUS, RUN_STATUSES, type RunStatus } from "../status";
import { escapeText } from "../text";
import {
  CONTEXT_USAGE,
  TOKEN_USAGE_SCHEMA,
  addTokens,
  contextFromMessages,
  normalizeTokens,
  tokensUsed,
  type LastRequestUsage,
  type TokenUsage,
} from "../tokens";
import { readOptionalBoolean, readToolInput, requireSessionID } from "./input";
import { TOOL } from "./names";
import { formatPropertyDescription, resolveToolOutputStrategy } from "./output";

export interface TreeUsage {
  /** Total sessions in the tree rooted at the target, including the target. */
  sessions: number;
  /** Sessions below the target; excludes the target. */
  descendants: number;
  costUSD: number;
  tokens?: TokenUsage;
  /** Omitted when no session in the tree reported token data. */
  tokensUsed?: number;
  /** Whether discovery walked the whole descendant subtree. */
  discoveryComplete: boolean;
  /** True when at least one descendant is active or unknown. */
  descendantsMayLag?: boolean;
  warning?: string;
}

export interface UsageOutput {
  sessionID: string;
  parentID?: string;
  status: RunStatus;
  /** The session's own execution or background work; descendants are excluded. */
  active: boolean;
  /** Present only when the descendant tree was requested. */
  subtreeActive?: boolean;
  backgroundJob?: BackgroundJobInfo;
  /** Usage is as of the last persisted step; active or unknown sessions may lag. */
  usageMayLag?: boolean;
  costUSD?: number;
  tokens?: TokenUsage;
  tokensUsed?: number;
  contextTokens?: number;
  contextLimit?: number;
  contextPercent?: number;
  lastRequest?: LastRequestUsage;
  model?: ModelRefLike;
  tree?: TreeUsage;
  warning?: string;
}

const USAGE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    parentID: { type: "string" },
    status: {
      type: "string",
      enum: [...RUN_STATUSES],
      description:
        "Observed execution status; the calling session is reported as running.",
    },
    active: {
      type: "boolean",
      description:
        "True when the session itself is running, unknown, or owns a background job.",
    },
    subtreeActive: {
      type: "boolean",
      description:
        "Present only with includeDescendants: true. True when the target or any discovered descendant is active.",
    },
    backgroundJob: BACKGROUND_JOB_SCHEMA,
    usageMayLag: {
      type: "boolean",
      description: "True when the session is active or unknown; usage may lag.",
    },
    costUSD: { type: "number" },
    tokens: TOKEN_USAGE_SCHEMA,
    tokensUsed: { type: "integer" },
    contextTokens: { type: "integer" },
    contextLimit: { type: "integer" },
    contextPercent: { type: "number" },
    lastRequest: {
      type: "object",
      properties: {
        input: { type: "integer" },
        output: { type: "integer" },
        reasoning: { type: "integer" },
        cacheRead: { type: "integer" },
        cacheWrite: { type: "integer" },
        total: { type: "integer" },
      },
      required: ["input", "output", "reasoning", "cacheRead", "cacheWrite", "total"],
      additionalProperties: false,
    },
    model: {
      type: "object",
      properties: {
        id: { type: "string" },
        providerID: { type: "string" },
        variant: { type: "string" },
      },
      additionalProperties: false,
    },
    tree: {
      type: "object",
      properties: {
        sessions: {
          type: "integer",
          description: "Sessions in the tree, including the target.",
        },
        descendants: {
          type: "integer",
          description: "Sessions below the target.",
        },
        costUSD: { type: "number" },
        tokens: TOKEN_USAGE_SCHEMA,
        tokensUsed: { type: "integer" },
        discoveryComplete: {
          type: "boolean",
          description:
            "Whether discovery walked the whole descendant subtree; missing descendants are possible when false.",
        },
        descendantsMayLag: {
          type: "boolean",
          description:
            "True when at least one descendant is active or unknown; tree totals may lag, while top-level usageMayLag covers the target.",
        },
        warning: { type: "string" },
      },
      required: ["sessions", "descendants", "costUSD", "discoveryComplete"],
      additionalProperties: false,
    },
    warning: { type: "string" },
  },
  required: ["sessionID", "status", "active"],
  additionalProperties: false,
} as const;

export interface UsageDeps {
  config: Config;
  access: Access;
  discovery: Discovery;
  live: LiveStore;
  background: BackgroundJobStore;
  session: Plugin.Context["session"];
  model: Plugin.Context["model"];
}

export const registerUsageTool = (
  editor: ToolEditor,
  { config, access, discovery, live, background, session, model }: UsageDeps,
) => {
  const { allowedOutputFormats } = config;
  const outputStrategy = resolveToolOutputStrategy(allowedOutputFormats, TOOL.usage);

  editor.add({
    name: TOOL.usage,
    description:
      "Read cost, tokens, current context, status, and activity for a session. " +
      "Returns own cumulative cost and tokens, the current context footprint, the model context limit when available, and optional tree totals. " +
      "`status` is the execution status; `active` covers the session's own execution or background work. " +
      "Read-only; the target must be readable under readPolicy. " +
      "Values are as of the last persisted step and may lag while the session is active or unknown.",
    input: {
      type: "object",
      properties: {
        sessionID: { type: "string", description: "Target session ID, e.g. ses_..." },
        includeDescendants: {
          type: "boolean",
          description: "Add tree totals for the target and its descendants.",
        },
        ...outputStrategy.formatProperty(
          formatPropertyDescription(outputStrategy, "a human-readable summary"),
        ),
      },
      required: ["sessionID"],
      additionalProperties: false,
    },
    output: outputStrategy.schema(USAGE_OUTPUT_SCHEMA),
    options: { namespace: config.namespace },
    execute: async (rawInput, context) => {
      const { input, format } = readToolInput(rawInput, outputStrategy);
      const sessionID = requireSessionID(input?.sessionID);
      const includeDescendantsField = readOptionalBoolean(
        input?.includeDescendants,
        "includeDescendants",
      );
      if (includeDescendantsField.error) return toolError(includeDescendantsField.error);
      const includeDescendants = includeDescendantsField.value === true;

      const info = await access.readTarget(sessionID, context);
      if (context?.signal?.aborted) {
        return toolError("Aborted before usage was read.");
      }
      const warnings: string[] = [];

      // A tool call proves the caller is executing, even when the last
      // persisted run ended earlier. Do not report a finished status for self.
      const status =
        context?.sessionID === sessionID
          ? RUN_STATUS.running
          : live.statusFor(info, sessionID);
      const backgroundJob = background.backgroundJobFor(sessionID);
      const active = isSessionActive(status, backgroundJob);
      const usageMayLag = active;
      const ownTokens = normalizeTokens(info.tokens);
      const ownCost =
        typeof info.cost === "number" && Number.isFinite(info.cost)
          ? info.cost
          : undefined;

      let messages: UsageMessage[] | undefined;
      try {
        const result = await session.context({ sessionID }, { signal: context?.signal });
        if (Array.isArray(result)) {
          const raw = result as unknown[];
          if (raw.some((message) => !message || typeof message !== "object")) {
            warnings.push("context unavailable: server returned malformed messages");
          } else {
            messages = raw as UsageMessage[];
          }
        } else {
          warnings.push("context unavailable: server returned no message list");
        }
      } catch (error) {
        if (context?.signal?.aborted) {
          return toolError("Aborted while reading context.");
        }
        warnings.push(`context unavailable: ${errorMessage(error)}`);
      }
      const revertBoundaryMissing =
        messages !== undefined &&
        info.revert?.messageID !== undefined &&
        !messages.some((message) => message.id === info.revert?.messageID);
      if (revertBoundaryMissing) {
        warnings.push(
          "context unavailable: staged revert boundary is not present in the session context",
        );
      }
      const contextUsage =
        messages && !revertBoundaryMissing && messages.length > 0
          ? contextFromMessages(messages, info.revert?.messageID)
          : undefined;
      if (contextUsage?.kind === CONTEXT_USAGE.missing) {
        warnings.push(
          "context unavailable: token data is missing from the last assistant step",
        );
      }
      const contextTokens =
        messages && !revertBoundaryMissing
          ? contextUsage?.kind === CONTEXT_USAGE.usage
            ? contextUsage.total
            : contextUsage?.kind === CONTEXT_USAGE.missing
              ? undefined
              : 0
          : undefined;

      const modelRef =
        info.model ??
        (contextUsage?.kind === CONTEXT_USAGE.usage ? contextUsage.model : undefined);
      let contextLimit: number | undefined;
      if (modelRef?.providerID && modelRef.id) {
        if (context?.signal?.aborted) {
          return toolError("Aborted while reading usage.");
        }
        try {
          const catalog = (await model.list(undefined, {
            signal: context?.signal,
          })) as { data?: ModelInfoLike[] };
          const models = catalog?.data ?? [];
          const found = models.find(
            (item) =>
              item.providerID === modelRef.providerID &&
              (item.id === modelRef.id || item.modelID === modelRef.id),
          );
          if (typeof found?.limit?.context === "number" && found.limit.context > 0) {
            contextLimit = found.limit.context;
          }
        } catch {
          // The model catalog is optional; usage still works without a limit.
        }
      }
      if (context?.signal?.aborted) {
        return toolError("Aborted while reading usage.");
      }
      const contextPercent =
        contextTokens !== undefined && contextLimit
          ? Math.round((contextTokens / contextLimit) * 100)
          : undefined;

      let tree: TreeUsage | undefined;
      let subtreeActive: boolean | undefined;
      if (includeDescendants) {
        const found = await discovery.discoverRows(sessionID, context?.signal);
        if (context?.signal?.aborted) {
          return toolError("Aborted while reading tree usage.");
        }
        let sessions = 1;
        let descendants = 0;
        let costUSD = ownCost ?? 0;
        let tokens = ownTokens;
        let descendantsMayLag = false;
        let descendantSubtreeActive = false;
        for (const row of found.rows) {
          sessions++;
          descendants++;
          if (row.cost !== undefined) costUSD += row.cost;
          if (row.tokens) tokens = addTokens(tokens, row.tokens);
          if (row.active) descendantsMayLag = true;
          if (row.subtreeActive) descendantSubtreeActive = true;
        }
        subtreeActive = active || descendantSubtreeActive;
        tree = {
          sessions,
          descendants,
          costUSD,
          discoveryComplete: found.complete,
        };
        if (tokens) {
          tree.tokens = tokens;
          tree.tokensUsed = tokensUsed(tokens);
        }
        if (descendantsMayLag) tree.descendantsMayLag = true;
        if (!found.complete) {
          tree.warning = "discovery was incomplete; some descendants may be missing.";
        }
      }

      const parentID = normalizeSessionID(info.parentID);
      const output: UsageOutput = { sessionID, status, active };
      if (parentID) output.parentID = parentID;
      if (subtreeActive !== undefined) output.subtreeActive = subtreeActive;
      if (backgroundJob) output.backgroundJob = backgroundJob;
      if (usageMayLag) output.usageMayLag = true;
      if (ownCost !== undefined) output.costUSD = ownCost;
      if (ownTokens) {
        output.tokens = ownTokens;
        output.tokensUsed = tokensUsed(ownTokens);
      }
      if (contextTokens !== undefined) output.contextTokens = contextTokens;
      if (contextUsage?.kind === CONTEXT_USAGE.usage) {
        output.lastRequest = contextUsage.lastRequest;
      }
      if (contextLimit !== undefined) output.contextLimit = contextLimit;
      if (contextPercent !== undefined) output.contextPercent = contextPercent;
      if (modelRef) {
        const modelOutput: ModelRefLike = {};
        if (modelRef.providerID) modelOutput.providerID = modelRef.providerID;
        if (modelRef.id) modelOutput.id = modelRef.id;
        if (modelRef.variant) modelOutput.variant = modelRef.variant;
        if (Object.keys(modelOutput).length > 0) output.model = modelOutput;
      }
      if (tree) {
        output.tree = tree;
        if (tree.warning) warnings.push(tree.warning);
      }
      if (warnings.length > 0) output.warning = warnings.join("; ");

      const lines: string[] = [`Session ${sessionID}`];
      if (parentID) lines.push(`parent=${escapeText(parentID)}`);
      lines.push(`status=${status}${usageMayLag ? " (usage may lag)" : ""}`);
      if (backgroundJob) {
        lines.push(`background=${backgroundJobLabel(backgroundJob)}`);
      }
      if (subtreeActive === true && !active) lines.push("subtree=active");
      if (ownCost !== undefined) lines.push(`cost=${formatCost(ownCost)}`);
      if (ownTokens) {
        lines.push(
          `used=${compactNumber(tokensUsed(ownTokens))} ` +
            `(input=${ownTokens.input}, output=${ownTokens.output}, reasoning=${ownTokens.reasoning}, ` +
            `cache.read=${ownTokens.cache.read}, cache.write=${ownTokens.cache.write})`,
        );
      }
      if (contextTokens !== undefined) {
        lines.push(
          `context=${compactNumber(contextTokens)}` +
            (contextLimit !== undefined ? ` / ${compactNumber(contextLimit)}` : "") +
            (contextPercent !== undefined ? ` (${contextPercent}%)` : ""),
        );
        if (contextUsage?.kind === CONTEXT_USAGE.usage) {
          lines.push(
            `last request: input=${contextUsage.lastRequest.input}, output=${contextUsage.lastRequest.output}, ` +
              `reasoning=${contextUsage.lastRequest.reasoning}, cache.read=${contextUsage.lastRequest.cacheRead}, ` +
              `cache.write=${contextUsage.lastRequest.cacheWrite}`,
          );
        }
      } else {
        lines.push("context=unavailable");
      }
      if (tree) {
        const treeUsed =
          tree.tokensUsed !== undefined ? compactNumber(tree.tokensUsed) : "unknown";
        lines.push(
          `tree: ${tree.sessions} session(s) (${tree.descendants} descendant(s)), cost=${formatCost(tree.costUSD)}, used=${treeUsed}` +
            (tree.descendantsMayLag ? " (descendant usage may lag)" : ""),
        );
      }
      if (warnings.length > 0) lines.push(`warning: ${warnings.join("; ")}`);
      const content = lines.join("\n");
      return outputStrategy.respond(content, output, format);
    },
  });
};
