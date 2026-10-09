import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { CheckIcon, ChevronRightIcon, CircleSlashIcon, CircleXIcon } from "lucide-react";
import { Component, useState, type ReactNode } from "react";

import { ToolOutput } from "@/components/tool-output";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import { Message, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";

import type { RelayApp } from "../core/app.ts";
import { Markdown } from "./markdown.tsx";

function text(content: ToolResultMessage["content"]): string {
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** Keeps a plugin renderer that throws from taking the transcript down with it. */
class RendererBoundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }

  render() {
    if (this.state.error === undefined) return this.props.children;
    return <ToolOutput>Renderer failed: {this.state.error}</ToolOutput>;
  }
}

const STATUS_ICON = {
  running: <Spinner />,
  done: <CheckIcon />,
  error: <CircleXIcon className="text-destructive" />,
  stopped: <CircleSlashIcon />,
};

function ToolCallView({
  app,
  call,
  result,
}: {
  app: RelayApp;
  call: ToolCall;
  result: ToolResultMessage | undefined;
}) {
  const { session, host } = app;
  const isRunning = !result && (session.pendingToolCalls.has(call.id) || session.isRunning);
  const isError = result?.isError ?? false;
  const tool = host.tools.find((candidate) => candidate.name === call.name);
  const renderer = host.toolRenderers.get(call.name);
  const status = isRunning ? "running" : isError ? "error" : result ? "done" : "stopped";
  // Details stay open while there is something to watch or fix, unless the user chose otherwise.
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? (isRunning || isError);

  let body: ReactNode;
  if (renderer) {
    try {
      body = renderer({
        args: call.arguments,
        result: result && { content: result.content, details: result.details },
        isError,
        isRunning,
      });
    } catch (error) {
      body = <ToolOutput>Renderer failed: {String(error)}</ToolOutput>;
    }
  } else {
    body = (
      <>
        <ToolOutput>{JSON.stringify(call.arguments ?? {}, null, 2)}</ToolOutput>
        {result ? <ToolOutput>{text(result.content)}</ToolOutput> : null}
      </>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setChosen}>
      <CollapsibleTrigger
        render={<Marker render={<button type="button" />} className="group/tool cursor-pointer" />}
      >
        <MarkerIcon>{STATUS_ICON[status]}</MarkerIcon>
        <MarkerContent className={isRunning ? "shimmer" : undefined}>
          {tool?.label ?? call.name}
          <span className="sr-only">: {status}</span>
        </MarkerContent>
        <ChevronRightIcon className="size-3.5! transition-transform group-data-panel-open/tool:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 flex flex-col gap-2 border-l pl-3">
        <RendererBoundary>{body}</RendererBoundary>
      </CollapsibleContent>
    </Collapsible>
  );
}

function Thinking({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        render={<Marker render={<button type="button" />} className="group/tool cursor-pointer" />}
      >
        <MarkerContent className={streaming ? "shimmer" : undefined}>Thinking</MarkerContent>
        <ChevronRightIcon className="size-3.5! transition-transform group-data-panel-open/tool:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 border-l pl-3 text-muted-foreground">
        <Markdown text={text} streaming={streaming} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function AssistantView({
  app,
  message,
  results,
  streaming,
}: {
  app: RelayApp;
  message: AssistantMessage;
  results: Map<string, ToolResultMessage>;
  streaming: boolean;
}) {
  return (
    <Message>
      <MessageContent>
        {message.content.map((block, index) => {
          if (block.type === "text") {
            return block.text.trim() ? (
              <Bubble key={index} variant="ghost">
                <BubbleContent>
                  <Markdown text={block.text} streaming={streaming} />
                </BubbleContent>
              </Bubble>
            ) : null;
          }
          if (block.type === "thinking") {
            return block.thinking.trim() ? (
              <Thinking key={index} text={block.thinking} streaming={streaming} />
            ) : null;
          }
          return (
            <ToolCallView key={block.id} app={app} call={block} result={results.get(block.id)} />
          );
        })}
        {message.stopReason === "error" ? (
          <Alert variant="destructive">
            <AlertDescription className="wrap-anywhere">
              {message.errorMessage ?? "The request failed."}
            </AlertDescription>
          </Alert>
        ) : null}
        {message.stopReason === "aborted" ? (
          <Marker>
            <MarkerIcon>
              <CircleSlashIcon />
            </MarkerIcon>
            <MarkerContent>Stopped</MarkerContent>
          </Marker>
        ) : null}
      </MessageContent>
    </Message>
  );
}

function UserView({ message }: { message: Extract<AgentMessage, { role: "user" }> }) {
  const blocks = typeof message.content === "string" ? [] : message.content;
  const text =
    typeof message.content === "string"
      ? message.content
      : blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
  const images = blocks.filter((block) => block.type === "image");
  return (
    <Message align="end">
      <MessageContent>
        {images.length > 0 ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            {images.map((image, index) => (
              <img
                key={index}
                src={`data:${image.mimeType};base64,${image.data}`}
                alt={`Attached image ${index + 1}`}
                className="max-h-40 max-w-[60%] rounded-xl border object-contain"
              />
            ))}
          </div>
        ) : null}
        {text.trim() ? (
          <Bubble variant="secondary" align="end" className="max-w-[90%]">
            <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
          </Bubble>
        ) : null}
      </MessageContent>
    </Message>
  );
}

/** The conversation, with each tool result shown inside the call that produced it. */
export function Transcript({ app }: { app: RelayApp }) {
  const { session } = app;
  const results = new Map<string, ToolResultMessage>();
  for (const message of session.messages) {
    if (message.role === "toolResult") results.set(message.toolCallId, message);
  }
  const streaming = session.streamingMessage;

  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <MessageScroller className="flex-1">
        <MessageScrollerViewport>
          <MessageScrollerContent className="gap-4 p-3">
            {session.messages.map((message, index) => {
              // Tool results render inside their call; context and system messages are for
              // the model.
              if (message.role !== "user" && message.role !== "assistant") return null;
              return (
                // Messages carry no id; their position in the transcript is stable.
                <MessageScrollerItem
                  key={index}
                  messageId={String(index)}
                  scrollAnchor={message.role === "user"}
                >
                  {message.role === "user" ? (
                    <UserView message={message} />
                  ) : (
                    <AssistantView
                      app={app}
                      message={message}
                      results={results}
                      streaming={false}
                    />
                  )}
                </MessageScrollerItem>
              );
            })}
            {streaming?.role === "assistant" ? (
              // Keyed like the message it becomes, so finishing does not remount it.
              <MessageScrollerItem
                key={session.messages.length}
                messageId={String(session.messages.length)}
              >
                <AssistantView app={app} message={streaming} results={results} streaming />
              </MessageScrollerItem>
            ) : null}
            {session.isRunning && !streaming ? (
              <MessageScrollerItem key="working">
                <Marker role="status">
                  <MarkerIcon>
                    <Spinner />
                  </MarkerIcon>
                  <MarkerContent className="shimmer">Working…</MarkerContent>
                </Marker>
              </MessageScrollerItem>
            ) : null}
            {session.error ? (
              <MessageScrollerItem key="error">
                <Alert variant="destructive">
                  <AlertDescription className="wrap-anywhere">{session.error}</AlertDescription>
                </Alert>
              </MessageScrollerItem>
            ) : null}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
