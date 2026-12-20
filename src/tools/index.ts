import type { Plugin } from "@opencode/plugin";
import type { ToolEditor } from "@opencode/plugin/promise/tool";
import type { Access } from "../access";
import type { BackgroundJobStore } from "../background";
import type { Config } from "../config";
import type { Discovery } from "../discovery";
import type { LiveStore } from "../live-state";
import type { SendMessage } from "../messages";
import type { Guard } from "../permissions";
import { registerActivityTool } from "./activity";
import { registerListTool } from "./list";
import { registerSendTool } from "./send";
import { registerUsageTool } from "./usage";

export interface ToolDeps {
  config: Config;
  access: Access;
  discovery: Discovery;
  live: LiveStore;
  background: BackgroundJobStore;
  guard: Guard;
  sendMessage: SendMessage;
  session: Plugin.Context["session"];
  model: Plugin.Context["model"];
  permission: Plugin.Context["permission"];
}

export const registerTools = (editor: ToolEditor, deps: ToolDeps) => {
  editor.namespace({
    name: deps.config.namespace,
    description:
      "Inspect and message subagent sessions. Use send to steer, correct, or follow up with an already-launched subagent.",
  });

  registerListTool(editor, deps);
  registerUsageTool(editor, deps);
  registerActivityTool(editor, deps);
  registerSendTool(editor, deps);
};
