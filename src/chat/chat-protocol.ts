/** One row of the `@` mention dropdown. `description` is `""` for a file, `service · itemType` (or the service) for an index item. */
export type MentionItem = {
  key: string;
  kind: "file" | "index";
  label: string;
  description: string;
};
export type IndexState = "ok" | "unavailable" | "skipped";

export type ExtensionToWebview =
  | { type: "reset" }
  | { type: "mentionResults"; seq: number; items: MentionItem[]; indexState: IndexState }
  | { type: "suggestion"; gen: number; chip?: { label: string } }
  | {
      type: "hydrate";
      turns: Array<{ role: "user" | "assistant"; text: string; timestamp: number }>;
    }
  | { type: "userMessage"; text: string }
  | { type: "token"; text: string }
  | { type: "subTask"; subTaskId: string; status: string; progress?: number }
  | {
      type: "hitlInline";
      requestId: string;
      prompt: string;
      details?: unknown;
    }
  | { type: "waitingForApproval" }
  | { type: "done"; reply: string; sessionId: string }
  | { type: "cancelled" }
  | { type: "error"; message: string }
  | {
      type: "emptyState";
      sub: "no-transcript" | "disconnected" | "permission-denied";
      socketPath?: string;
    }
  | { type: "themeChange" }
  | {
      type: "attachments";
      chips: ReadonlyArray<{
        id: string;
        label: string;
        detail: string;
        state: "sent" | "clamped" | "refused";
        chars: number;
      }>;
      totalChars: number;
      provisional: boolean;
    }
  | {
      type: "turnAttachments";
      chips: ReadonlyArray<{
        label: string;
        detail: string;
        state: "sent" | "clamped" | "refused";
        chars: number;
      }>;
    }
  | {
      // Retracts a "turnAttachments" the extension posted for a turn whose
      // askStream() call then threw synchronously — the request never left,
      // so the record it announced must not survive into the transcript.
      type: "turnAttachmentsFailed";
    };

export type WebviewToExtension =
  | { type: "submitAsk"; text: string }
  | { type: "stopStream" }
  | { type: "hitlResponse"; requestId: string; decision: "approve" | "reject" }
  | { type: "requestRehydrate"; sessionId: string }
  | { type: "ready" }
  | { type: "openLogs" }
  | { type: "startGateway" }
  | { type: "openExternal"; url: string }
  | { type: "detachContext"; id: string }
  | { type: "openAttachPicker" }
  | { type: "mentionQuery"; seq: number; query: string }
  | { type: "mentionPick"; key: string }
  | { type: "acceptSuggestion"; gen: number }
  | { type: "dropFiles"; uris: string[] };
