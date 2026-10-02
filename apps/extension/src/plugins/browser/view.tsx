import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ImageContent } from "@earendil-works/pi-ai";
import { useState } from "react";

import { ToolOutput } from "@/components/tool-output";
import {
  Attachment,
  AttachmentContent,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import type { ToolRenderContext, ToolRenderer } from "../../core/plugin.ts";

function outputText(result: AgentToolResult<unknown> | undefined): string {
  return (result?.content ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}

/** A screenshot the script returned: a thumbnail that opens the full image. */
function Screenshot({ image, title }: { image: ImageContent; title: string }) {
  const [open, setOpen] = useState(false);
  const src = `data:${image.mimeType};base64,${image.data}`;
  return (
    <>
      <Attachment orientation="vertical" size="sm">
        <AttachmentMedia variant="image">
          <img src={src} alt="" />
        </AttachmentMedia>
        <AttachmentContent>
          <AttachmentTitle>{title}</AttachmentTitle>
        </AttachmentContent>
        <AttachmentTrigger aria-label={`View ${title}`} onClick={() => setOpen(true)} />
      </Attachment>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[calc(100%-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <img src={src} alt="Screenshot returned by the script" className="rounded-md border" />
        </DialogContent>
      </Dialog>
    </>
  );
}

function ExecuteCall({ args, result }: ToolRenderContext) {
  const { code = "" } = (args ?? {}) as { code?: string };
  const output = outputText(result);
  const images = (result?.content ?? []).filter((block) => block.type === "image");
  return (
    <>
      <ToolOutput>{code}</ToolOutput>
      {output ? <ToolOutput>{output}</ToolOutput> : null}
      {images.length > 0 ? (
        <AttachmentGroup>
          {images.map((image, index) => (
            <Screenshot
              key={index}
              image={image}
              title={images.length > 1 ? `Screenshot ${index + 1}` : "Screenshot"}
            />
          ))}
        </AttachmentGroup>
      ) : null}
    </>
  );
}

/** How an `execute` call looks in the transcript: the script, its output, its screenshots. */
export const renderExecute: ToolRenderer = (context) => <ExecuteCall {...context} />;
