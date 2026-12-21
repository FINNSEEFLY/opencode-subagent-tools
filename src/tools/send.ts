import type { ToolEditor } from "@opencode/plugin/promise/tool";
import { BACKGROUND_JOB_SCHEMA } from "../background";
import type { Config } from "../config";
import { toolError } from "../errors";
import {
  CONTEXT_DELIVERY,
  CONTEXT_METADATA_SOURCE,
  DELIVERY,
  SEND_KIND,
  SEND_MODE,
  SEND_MODES,
  SendAdmissionError,
  applySendResult,
  isSendMode,
  type Delivery,
  type SendMessage,
  type SendMode,
  type SendRequest,
  type SendResultFields,
} from "../messages";
import { RUN_STATUSES } from "../status";
import { maxLengthError, textLength } from "../text";
import {
  MAX_DESCRIPTION_LENGTH,
  readOptionalBoolean,
  readTextField,
  readToolInput,
  requireSessionID,
  requireText,
} from "./input";
import { TOOL } from "./names";
import {
  formatPropertyDescription,
  resolveToolOutputStrategy,
  type OutputStrategy,
} from "./output";

export type SendDelivery = Delivery | typeof CONTEXT_DELIVERY;

export interface SendOutput extends SendResultFields {
  sessionID: string;
  delivery: SendDelivery;
  chars: number;
  resume: boolean;
  description?: string;
}

const SEND_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    messageID: { type: "string" },
    delivery: {
      type: "string",
      enum: [DELIVERY.steer, DELIVERY.queue, CONTEXT_DELIVERY],
      description:
        'The effective delivery. "next-step" for context; "steer" or "queue" for prompt messages.',
    },
    chars: {
      type: "integer",
      description: "Admitted text length in Unicode code points.",
    },
    resume: {
      type: "boolean",
      description:
        "Whether the message could wake an idle child. Always false for context.",
    },
    status: {
      type: "string",
      enum: [...RUN_STATUSES],
      description:
        "Status observed before the message was accepted; a wake may not be reflected yet.",
    },
    active: {
      type: "boolean",
      description:
        "True when the target was running, unknown, or owned a background job when observed.",
    },
    backgroundJob: BACKGROUND_JOB_SCHEMA,
    pending: {
      type: "boolean",
      description: "True when the message was accepted without waking an idle child.",
    },
    queued: {
      type: "boolean",
      description:
        "Present for mode queue only. True when the message was accepted but has not started yet. Inferred from observed status and resume; other queued prompts may be ahead.",
    },
    description: {
      type: "string",
      description: "The context label. Present only for mode context when provided.",
    },
  },
  required: ["sessionID", "delivery", "chars", "resume", "active"],
  additionalProperties: false,
} as const;

interface PromptModeSpec {
  readonly kind: typeof SEND_KIND.prompt;
  readonly delivery: Delivery;
  readonly defaultResume: boolean;
  readonly failureLabel: string;
  readonly admittedLabel: string;
}

interface ContextModeSpec {
  readonly kind: typeof SEND_KIND.synthetic;
  readonly defaultResume: false;
  readonly failureLabel: string;
  readonly admittedLabel: string;
}

type ModeSpec = PromptModeSpec | ContextModeSpec;

const MODE_SPECS: Readonly<Record<SendMode, ModeSpec>> = {
  [SEND_MODE.steer]: {
    kind: SEND_KIND.prompt,
    delivery: DELIVERY.steer,
    defaultResume: true,
    failureLabel: "Steer",
    admittedLabel: "Steering message sent to",
  },
  [SEND_MODE.queue]: {
    kind: SEND_KIND.prompt,
    delivery: DELIVERY.queue,
    defaultResume: true,
    failureLabel: "Queue",
    admittedLabel: "Message queued for",
  },
  [SEND_MODE.context]: {
    kind: SEND_KIND.synthetic,
    defaultResume: false,
    failureLabel: "Context injection",
    admittedLabel: "Context injected into",
  },
};

const ADMITTED_LABEL: Readonly<Record<SendDelivery, string>> = {
  [DELIVERY.steer]: MODE_SPECS[SEND_MODE.steer].admittedLabel,
  [DELIVERY.queue]: MODE_SPECS[SEND_MODE.queue].admittedLabel,
  [CONTEXT_DELIVERY]: MODE_SPECS[SEND_MODE.context].admittedLabel,
};

export interface SendDeps {
  config: Config;
  sendMessage: SendMessage;
}

const sendInputSchema = (outputStrategy: OutputStrategy, maxTextLength: number) => ({
  type: "object",
  properties: {
    sessionID: {
      type: "string",
      description: "Target session ID, e.g. ses_...",
    },
    text: {
      type: "string",
      description: `Message text. Maximum ${maxTextLength} characters; longer input is rejected.`,
    },
    mode: {
      type: "string",
      enum: [...SEND_MODES],
      description:
        'Delivery mode. "steer" (default) adds an instruction to the current run, ' +
        '"queue" starts a follow-up turn after the current execution settles, and ' +
        '"context" injects a synthetic note without requesting a turn.',
    },
    resume: {
      type: "boolean",
      description:
        "Default true for steer and queue; false for context. " +
        "Set false to accept a steer or queue message without waking an idle child. " +
        "Context never wakes the child and rejects resume:true.",
    },
    description: {
      type: "string",
      description: `Short label shown in the transcript. Only valid for mode "context"; maximum ${MAX_DESCRIPTION_LENGTH} characters.`,
    },
    ...outputStrategy.formatProperty(
      formatPropertyDescription(outputStrategy, "structured output"),
    ),
  },
  required: ["sessionID", "text"],
  additionalProperties: false,
});

/**
 * One admission tool with three modes. The mode selects the core call and the
 * default resume policy; authorization, permission, and the observed snapshot
 * all come from the shared `sendMessage` path.
 */
export const registerSendTool = (editor: ToolEditor, deps: SendDeps) => {
  const { allowedOutputFormats, limits } = deps.config;
  const outputStrategy = resolveToolOutputStrategy(allowedOutputFormats, TOOL.send);
  const { sendMessage } = deps;

  editor.add({
    name: TOOL.send,
    description:
      "Send an instruction, correction, or follow-up message to an existing subagent session. " +
      "Use this tool to message a child you already launched. " +
      "Do not call the built-in subagent tool with its sessionID to pass a message: it also steers a running child, but requires an agent and has no queue, context, or resume:false mode. " +
      'Mode "steer" (default) delivers the instruction at the next step boundary without interrupting the current step; ' +
      "it cannot move a blocking shell to the background. " +
      'Mode "queue" starts a follow-up turn after the current execution settles; background jobs are not waited for. ' +
      'Mode "context" injects a synthetic note at the next step boundary without requesting a turn. ' +
      "By default steer and queue wake an idle child; set resume:false to accept the message without waking it. " +
      "Context never wakes the child and rejects resume:true.",
    input: sendInputSchema(outputStrategy, limits.maxTextLength),
    output: outputStrategy.schema(SEND_OUTPUT_SCHEMA),
    options: { namespace: deps.config.namespace },
    execute: async (rawInput, context) => {
      const { input, format } = readToolInput(rawInput, outputStrategy);

      const modeValue = input.mode === undefined ? SEND_MODE.steer : input.mode;
      if (!isSendMode(modeValue)) {
        return toolError(
          `mode is invalid; expected ${SEND_MODES.map((mode) => `"${mode}"`).join(", ")}.`,
        );
      }
      const spec = MODE_SPECS[modeValue];

      const resumeField = readOptionalBoolean(input.resume, "resume");
      if (resumeField.error) return toolError(resumeField.error);
      const requestedResume = resumeField.value === true;
      if (modeValue === SEND_MODE.context && requestedResume) {
        return toolError(
          'mode "context" does not support resume:true; context never wakes the session.',
        );
      }
      const resume =
        resumeField.value === undefined ? spec.defaultResume : resumeField.value;

      if (input.description !== undefined && modeValue !== SEND_MODE.context) {
        return toolError('description is only supported for mode "context".');
      }
      const descriptionField = readTextField(
        input.description,
        MAX_DESCRIPTION_LENGTH,
        "description",
      );
      if (descriptionField.error) return toolError(descriptionField.error);
      const description = descriptionField.text;

      const textError = maxLengthError(input.text, limits.maxTextLength, "text");
      if (textError) return toolError(textError);
      const sessionID = requireSessionID(input.sessionID);
      const text = requireText(input.text, limits.maxTextLength);

      const request: SendRequest =
        spec.kind === SEND_KIND.prompt
          ? {
              sessionID,
              text,
              kind: SEND_KIND.prompt,
              delivery: spec.delivery,
              resume,
            }
          : {
              sessionID,
              text,
              kind: SEND_KIND.synthetic,
              resume: false,
              description,
              metadata: { source: CONTEXT_METADATA_SOURCE },
            };

      try {
        const result = await sendMessage(request, context, spec.failureLabel);
        const delivery: SendDelivery =
          spec.kind === SEND_KIND.synthetic
            ? CONTEXT_DELIVERY
            : (result.admitted?.delivery ?? spec.delivery);
        const chars = textLength(result.admitted?.text ?? text);
        const output: SendOutput = { sessionID, delivery, chars, resume };
        if (modeValue === SEND_MODE.context && description) {
          output.description = description;
        }
        applySendResult(output, result);
        const queuedNote = result.queued !== undefined ? `, queued=${result.queued}` : "";
        const details =
          delivery === CONTEXT_DELIVERY
            ? `${chars} chars`
            : `delivery=${delivery}, resume=${resume}${queuedNote}, ${chars} chars`;
        return outputStrategy.respond(
          `${ADMITTED_LABEL[delivery]} ${sessionID}` +
            (result.admitted?.id ? ` as ${result.admitted.id}` : "") +
            ` (${details}).`,
          output,
          format,
        );
      } catch (error) {
        if (error instanceof SendAdmissionError) return toolError(error.message);
        throw error;
      }
    },
  });
};
