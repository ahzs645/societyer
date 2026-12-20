import { MeetingDetailPage } from "../../../pages/MeetingDetail";

/** Same workspace, permissions, audience policy and document as the inline preview. */
export function MeetingMinutesPreviewPage() {
  return <MeetingDetailPage previewOnly />;
}
