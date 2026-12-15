import { PersonRecordLinks } from "../components/PersonRecordLinks";
import { MembershipEvidenceCard } from "../components/MembershipEvidenceCard";
import { useParams } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { useSociety } from "../hooks/useSociety";
import { PageLoading, SeedPrompt } from "./_helpers";
import { RecordNotFound } from "../components/RecordNotFound";
import { RecordShowPage } from "../components/RecordShowPage";
import { CustomFieldsPanel } from "../components/CustomFieldsPanel";
import { NotesPanel } from "../components/NotesPanel";
import { ActivityTimeline } from "../components/ActivityTimeline";
import { MemberHistoryPanel } from "../components/MemberHistoryPanel";
import { useTrackRecentRecord } from "../hooks/useTrackRecentRecord";
import { Users, MessageSquare, Activity, Sparkles } from "lucide-react";
import { formatDate } from "../lib/format";

export function MemberDetailPage() {
  const { id } = useParams<{ id: string }>();
  const society = useSociety();
  // Reuse the already-mirrored register query and resolve by id, so the detail
  // page works in the offline/demo runtime without a new backend query.
  const members = useQuery(api.members.list, society ? { societyId: society._id } : "skip");

  const member = ((members ?? []) as any[]).find((m) => String(m._id) === String(id));
  const fullNameOrNull = member ? `${member.firstName ?? ""} ${member.lastName ?? ""}`.trim() || "Member" : null;
  // Hook must run on every render (it no-ops until args are ready) — keep it
  // above the conditional returns to satisfy the rules of hooks.
  useTrackRecentRecord("member", member?._id ? String(member._id) : null, fullNameOrNull, member?._id ? `/app/members/${member._id}` : null);

  if (society === undefined) return <PageLoading variant="detail" />;
  if (society === null) return <SeedPrompt />;
  if (members === undefined) return <PageLoading variant="detail" />;

  if (!member) {
    return <RecordNotFound recordLabel="Member" backTo="/app/members" backLabel="All members" />;
  }

  const fullName = fullNameOrNull ?? "Member";
  const contact = [
    ["Email", member.email],
    ["Phone", member.phone],
    ["Address", member.address],
    ["Also known as", (member.aliases ?? []).filter(Boolean).join(", ")],
  ].filter(([, value]) => value);

  const overview = (
    <div className="col" style={{ gap: 16 }}>
      <div className="card">
        <div className="card__head"><h2 className="card__title">Contact</h2></div>
        <div className="card__body col" style={{ gap: 6 }}>
          {contact.length ? contact.map(([label, value]) => (
            <div key={label} className="row" style={{ gap: 8, alignItems: "baseline" }}>
              <span className="muted" style={{ minWidth: 96 }}>{label}</span>
              <span style={{ overflowWrap: "anywhere" }}>{value}</span>
            </div>
          )) : <span className="muted">No contact details recorded.</span>}
        </div>
      </div>
      {member.notes && (
        <div className="card">
          <div className="card__head"><h2 className="card__title">Notes</h2></div>
          <div className="card__body" style={{ whiteSpace: "pre-wrap", color: "var(--text-secondary)" }}>
            {member.notes}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="page">
      <RecordShowPage
        title={fullName}
        icon={<Users size={16} />}
        iconColor="blue"
        summary={[
          { label: "Class", value: member.membershipClass ?? "—" },
          { label: "Status", value: member.status ?? "—" },
          { label: "Joined", value: member.joinedAt ? formatDate(member.joinedAt) : "—" },
          ...(member.leftAt ? [{ label: "Left", value: formatDate(member.leftAt) }] : []),
          { label: "Voting", value: member.votingRights ? "Yes" : "No" },
        ]}
        tabs={[
          { id: "overview", label: "Overview", content: overview },
          { id: "history", label: "History", icon: <Activity size={12} />, content: <><PersonRecordLinks societyId={society._id} recordTable="members" recordId={member._id} personName={fullName} observedDate={member.joinedAt} /><MemberHistoryPanel societyId={society._id} memberId={member._id} /><MembershipEvidenceCard societyId={society._id} memberId={member._id} /></> },
          {
            id: "custom",
            label: "Fields",
            icon: <Sparkles size={12} />,
            content: (
              <CustomFieldsPanel societyId={society._id} entityType="members" entityId={member._id} />
            ),
          },
          {
            id: "notes",
            label: "Notes",
            icon: <MessageSquare size={12} />,
            content: <NotesPanel entityType="member" entityId={String(member._id)} />,
          },
          {
            id: "activity",
            label: "Activity",
            icon: <Activity size={12} />,
            content: <ActivityTimeline entityType="member" entityId={String(member._id)} />,
          },
        ]}
      />
    </div>
  );
}
