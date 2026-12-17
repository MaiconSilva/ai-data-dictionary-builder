export type ChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type ChatRequest = {
  message: string;
  history: ChatTurn[];
};

export type ChatResponseType = "message" | "query" | "clarification";

export type ChatResponse = {
  type: ChatResponseType;
  message: string;
  sql?: string;
  tables: string[];
};

export type ModelChatResponse = {
  type: ChatResponseType;
  message: string;
  sql: string | null;
  tables: string[];
};
