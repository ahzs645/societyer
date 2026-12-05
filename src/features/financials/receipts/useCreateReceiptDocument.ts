import { useDocumentUpload } from "../../../hooks/useDocumentUpload";

/** New receipts and statement originals use the same destination as Documents. */
export function useCreateReceiptDocument(societyId: string) {
  const { upload, ...capabilities } = useDocumentUpload(societyId);
  const createReceipt = (original: File, title: string, tags: string[], retentionYears: number, filing?: { category: string; librarySection?: string }) => {
    const file = /\.eml$/i.test(original.name) && original.type !== "message/rfc822"
      ? new File([original], original.name, { type: "message/rfc822", lastModified: original.lastModified })
      : original;
    return upload(file, {
      title, category: filing?.category ?? "Receipt", tags, retentionYears,
      ...(filing?.librarySection ? { librarySection: filing.librarySection } : {}),
    });
  };
  return { ...capabilities, createReceipt };
}
