export const TOOL = {
  list: "list",
  usage: "usage",
  activity: "activity",
  send: "send",
} as const;

export type ToolName = (typeof TOOL)[keyof typeof TOOL];
