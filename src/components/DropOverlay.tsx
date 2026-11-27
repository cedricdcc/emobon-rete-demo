import { useEffect, useState } from "react";
import { FileUp } from "lucide-react";

interface DropOverlayProps {
  onDropReteFile: (file: File) => void;
}

export function DropOverlay({ onDropReteFile }: DropOverlayProps) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let depth = 0;

    const onDragEnter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
    };

    const onDragLeave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };

    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        onDropReteFile(file);
      }
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [onDropReteFile]);

  if (!dragging) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-card p-10 text-center shadow-xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent text-primary">
          <FileUp className="h-6 w-6" />
        </div>
        <div className="text-lg font-semibold">Drop a .rete file to open in memory</div>
        <p className="max-w-sm text-xs text-muted-foreground">
          The file stays strictly in your browser&apos;s memory and is never uploaded anywhere.
        </p>
      </div>
    </div>
  );
}
