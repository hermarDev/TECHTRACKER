/* Authenticated and local preview images bypass the Next image optimizer. */
/* eslint-disable @next/next/no-img-element */
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { useMessages } from "./useMessages";

type AttachmentPreviewDialogProps = {
  messages: Pick<ReturnType<typeof useMessages>,
    | "previewImage"
    | "setPreviewImage"
  >;
};

export function AttachmentPreviewDialog({ messages }: AttachmentPreviewDialogProps) {
  const {
    previewImage,
    setPreviewImage,
  } = messages;

  return (
    <Dialog open={Boolean(previewImage)} onOpenChange={(open) => { if (!open) setPreviewImage(null); }}>
      <DialogContent className="sm:max-w-3xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="truncate">{previewImage?.name ?? "Image preview"}</DialogTitle>
        </DialogHeader>
        {previewImage && (
          <img
            src={previewImage.src}
            alt={previewImage.name}
            className="max-h-[70dvh] w-full rounded-lg border border-border object-contain bg-muted/30"
          />
        )}
        <div className="flex justify-end">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => setPreviewImage(null)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
