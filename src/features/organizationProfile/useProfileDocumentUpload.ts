import { useDocumentUpload } from "../../hooks/useDocumentUpload";

export type ProfileDocumentUpload = { title: string; category: string; tags?: string[] };

export function useProfileDocumentUpload(societyId: string) {
  const { upload } = useDocumentUpload(societyId);
  return (original: File, { title, category, tags = [] }: ProfileDocumentUpload) => {
    const file = /\.eml$/i.test(original.name) && original.type !== "message/rfc822"
      ? new File([original], original.name, { type: "message/rfc822", lastModified: original.lastModified })
      : original;
    return upload(file, { title, category, tags });
  };
}
