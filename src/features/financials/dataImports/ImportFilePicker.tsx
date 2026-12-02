import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { Upload } from "lucide-react";

export function ImportFilePicker({ name, accept, disabled, onFile }: {
  name?: string;
  accept: string;
  disabled: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <div className="finance-import__file">
      <label className="btn finance-import__file-button">
        <Upload size={14} aria-hidden="true" />
        <span>{name ? "Choose another file" : "Choose file"}</span>
        <DocumentFileInput
          className="finance-import__file-input"
          type="file"
          accept={accept}
          disabled={disabled}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) onFile(file);
          }}
        />
      </label>
      {name && <span className="finance-import__filename">{name}</span>}
    </div>
  );
}
