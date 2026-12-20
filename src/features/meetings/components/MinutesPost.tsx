import { Send } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "@/lib/convexApi";
import { isLocalDataRuntime } from "@/lib/staticRuntime";
import { usePermissionedMutation } from "@/hooks/usePermissionedMutation";
import { useToast } from "@/components/Toast";
import { Modal } from "@/components/Modal";
import type { Id } from "../../../../convex/_generated/dataModel";

/** The public page presents text. Extract only visible text from the recipient
 * document, without source links, HTML, images or workspace identifiers. */
function publicationText(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  content.querySelectorAll("script,style,template,[hidden]").forEach(node => node.remove());
  content.querySelectorAll("li").forEach(node => node.prepend("• "));
  content.querySelectorAll("td, th").forEach(node => node.append("\t"));
  content.querySelectorAll("br,tr,p,li,h1,h2,h3,h4,div").forEach(node => node.append("\n"));
  return (content.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n\s*\n/g, "\n\n").trim();
}

export function MinutesPost({ societyId, minutes, html, layout, date, blocked, users }: {
  societyId: Id<"societies">; minutes: any; html: string; layout: string; date: string;
  blocked: boolean; users?: any[];
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const posts = useQuery(api.transparency.listPublications, { societyId });
  const save = usePermissionedMutation(api.transparency.upsertPublication, !blocked);
  const [draft, setDraft] = useState<{ text: string; revision: number; approvedAt: string; layout: string }>();
  const [busy, setBusy] = useState(false);
  const revision = minutes.adoptedRevision ?? 1;
  const copies = posts?.filter(row => row.minutesCopy?.minutesId === minutes._id) ?? [];
  const eligible = !blocked && minutes.approvedAt && minutes.adoptedSnapshot;
  const create = async () => {
    if (!eligible || !draft || busy) return;
    setBusy(true);
    try {
      const id = await save({ societyId, title: "Approved minutes · " + date, category: "Minutes",
        status: "Draft", reviewStatus: "Draft", minutesCopy: { ...draft, minutesId: minutes._id } });
      toast.success("Draft saved. Nothing has been published.");
      navigate("/app/transparency?review=" + encodeURIComponent(id));
    } catch (error) {
      toast.error("Could not create a draft", error instanceof Error ? error.message : "Try again.");
    } finally { setBusy(false); }
  };
  return <section className="card meeting-share-panel">
    <div className="card__head"><h2 className="card__title">Public transparency</h2></div>
    <div className="card__body meeting-share-fields">
      {eligible ? <>
        <small>Approved revision {revision} · {isLocalDataRuntime() ? "Local preview only" : "A publisher must review the draft before it goes live"}</small>
        <button className="btn btn--accent" type="button" onClick={() => setDraft({ text: publicationText(html), revision, approvedAt: minutes.approvedAt, layout })}><Send aria-hidden="true" /> Prepare post</button>
      </> : <small>Posting requires a final, approved snapshot. Draft downloads are for review.</small>}
      {copies.map(row => {
        const author = users?.find(user => user._id === row.approvedByUserId);
        return <div key={row._id}>
          <Link to={`/app/transparency?review=${row._id}`}>{row.status} · Revision {row.minutesCopy.revision}</Link>
          <small>{[row.minutesCopy.layout, row.publishedAtISO || row.createdAtISO?.slice(0,10), author?.name ?? author?.email].filter(Boolean).join(" · ")}</small>
          {(row.minutesCopy.revision !== revision || row.minutesCopy.approvedAt !== minutes.approvedAt) && <strong>Earlier version · review required</strong>}
        </div>;
      })}
    </div>
    {draft && <Modal open title="Review public post" size="lg" onClose={() => { if (!busy) setDraft(undefined); }} footer={<>
      <button className="btn" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</button>
      <button className="btn btn--accent" disabled={busy || !eligible} onClick={() => void create()}>Save publication draft</button>
    </>}>
      <p>This is the public text for revision {draft.revision}. Check names and sensitive details before saving. Files and links are excluded.</p>
      <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.6 }}>{draft.text}</div>
    </Modal>}
  </section>;
}
