import { DocumentFileInput } from "@/features/paperless/PaperlessPickerContext";
import { useConvex, useQuery } from "convex/react";
import { takeFinishedRecording, useMeetingRecorder } from "../recorder/meetingRecorder";
import { api as hostedApi } from "@/lib/convexApi";
import { MeetingSourcesCard } from "../components/MeetingSourcesCard";
import { useAttachedSharePointRecording } from "./useAttachedSharePointRecording";
import { PagedTranscriptToolbar } from "./PagedTranscriptToolbar";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import type { Id } from "../../../../convex/_generated/dataModel";
import { usePermissions } from "../../../hooks/usePermissions";
import { isLocalDataRuntime } from "../../../lib/staticRuntime";
import { DEVICE_AI_SETTINGS_HREF, useAiDraftAvailability } from "../../../lib/localAi/useDeviceAi";
import type { TimedTranscript, TranscriptSegment, TranscriptSpeaker } from "./timedTranscript";
import { useMediaClock } from "./useMediaClock";
import { MediaPlayerBar } from "./MediaPlayerBar";
import { SpeakerPanel, type Attendee } from "./SpeakerPanel";
import { speakerCandidates } from "./speakerCandidates";
import { SpeakerReview } from "./SpeakerReview";
import { needsSpeakerReview } from "./speakerSuggestions";
import { displaySegments, speakerPalette } from "./speakerTurns";
import { REVIEW_SPEAKERS_INTENT } from "./timedImportOffer";
import { TranscriptView } from "./TranscriptView";

import { useTranscriptRecording } from "./useTranscriptRecording";
import { draftMinutesDisabledReason, useLocalTranscription } from "./useLocalTranscription";
import { useTranscriptMutations, type MergeUndo } from "./useTranscriptMutations";
import { TranscriptWorkspaceHeader } from "./TranscriptWorkspaceHeader";
import { TranscriptExportMenu } from "./TranscriptExportMenu";
import {
  useTranscriptFeedback,
  useTranscriptPlayback,
  useTranscriptPlayerLayout,
} from "./useTranscriptWorkspaceState";
import { handleWorkspaceKeyDown } from "./useTranscriptNavigation";
import { activeIndex } from "./activeIndex";
import { linkedTranscriptRange, citationsBySegment, type LinkableMotion } from "./transcriptLinks";
import { useMinutesLinks, type LinkMinutes } from "./useMinutesLinks";
import { useInCameraMarks } from "./useInCameraMarks";
import { InCameraNote } from "./InCameraTranscript";
import { TIMED_TRANSCRIPT_ACCEPT, TIMED_TRANSCRIPT_FORMAT_LABEL } from "../../../../shared/transcriptFormats";

const EMPTY_SEGMENTS: TranscriptSegment[] = [];
const TRANSCRIPT_FORMATS_HINT = "VTT, SRT or Whisper JSON";
const EMPTY_SPEAKERS: TranscriptSpeaker[] = [];
type WorkspaceTranscript = {
  text: string;
  _id?: string;
  createdAtISO?: string;
  contentRevision?: string;
  pagedJobId?: Id<"meetingTranscriptionJobs">;
  pageCount?: number;
  segmentCount?: number;
  segments?: TranscriptSegment[];
  speakers?: TranscriptSpeaker[];
  durationSeconds?: number;
  provider?: string;
  wordsDropped?: boolean;
};
type WorkspaceMinutes = LinkMinutes & { attendees?: string[]; detailedAttendance?: Attendee[]; sessionSegments?: unknown[] };

export function TranscriptWorkspace({
  societyId,
  meetingId,
  transcript,
  minutes,
  motions,
  attendees: attendeesProp,
  onDraftMinutes,
  draftingMinutes,
  plainTextNote,
  inCameraMarking = true,
}: {
  societyId: Id<"societies">;
  meetingId: Id<"meetings">;
  transcript: WorkspaceTranscript | null | undefined;
  minutes?: WorkspaceMinutes | null;
  /** The minutes' display motions (live rows for drafts, snapshots once approved). */
  motions?: readonly LinkableMotion[];
  /** Speaker assignment candidates (`speakerCandidates`); defaults to the minutes attendance. */
  attendees?: readonly Attendee[];
  onDraftMinutes?: () => Promise<void> | void;
  draftingMinutes?: boolean;
  /** Where an untimed transcript is kept and edited, shown with its text. */
  plainTextNote?: ReactNode;
  /** Off for meetings that keep notes: in-camera sessions belong to formal minutes. */
  inCameraMarking?: boolean;
}) {
  const location = useLocation();
  const headerTranscript = transcript;
  const jobId = transcript?.pagedJobId;
  const pagedUnavailable = Boolean(jobId && isLocalDataRuntime());
  const [cursor, setCursor] = useState({ jobId: "", index: 0 });
  const pageIndex = cursor.jobId === jobId ? Math.min(cursor.index, Math.max(0, (transcript?.pageCount ?? 1) - 1)) : 0;
  const setPageIndex = useCallback((index: number) => setCursor({ jobId: jobId ?? "", index }), [jobId]);
  const convex = useConvex();
  useEffect(() => {
    const range = linkedTranscriptRange(location.search);
    if (!jobId || !range || pagedUnavailable) return;
    let cancelled = false;
    void convex.query(hostedApi.meetingTranscription.pageAtTime, { jobId, seconds: range.start })
      .then((index: number) => { if (!cancelled) setPageIndex(index); })
      .catch(() => { /* The page query reports unavailable data; keep the current page usable. */ });
    return () => { cancelled = true; };
  }, [jobId, location.search, convex, setPageIndex, pagedUnavailable]);
  const page = useQuery(hostedApi.meetingTranscription.page, jobId && !pagedUnavailable ? { jobId, page: pageIndex } : "skip") as { segments: TranscriptSegment[]; revision: number; startSec: number; endSec: number } | undefined;
  if (jobId) transcript = { ...transcript!, segments: page?.segments ?? EMPTY_SEGMENTS };
  const workspace = useTranscriptPlayerLayout();
  const { can } = usePermissions();
  const aiDraft = useAiDraftAvailability();
  const canWrite = can("meetings:write");
  const { onAssign, onUpdate, onMerge, onUnmerge, importFile, importTranscribed, announce, importing, error, status, undo } =
    useTranscriptMutations({
      societyId,
      meetingId,
      canWrite,
      hasTranscript: Boolean(transcript),
      speakers: transcript?.speakers ?? EMPTY_SPEAKERS,
      paged: jobId && page ? { jobId, page: pageIndex, revision: page.revision } : undefined,
    });
  const clock = useMediaClock();
  const { recording, recordingOrigin, setRecording, lastRecording, source, peaks, waveformNote } =
    useTranscriptRecording(meetingId);
  // A recording just made in the app opens here, ready to play and transcribe,
  // also when this view was already open while recording.
  const recorder = useMeetingRecorder();
  useEffect(() => {
    const file = takeFinishedRecording(meetingId);
    if (file) setRecording(file, "device");
  }, [meetingId, setRecording, recorder.phase, recorder.file]);
  // "Recordings and transcripts" plays a stored recording right here.
  const storedRecording = useAttachedSharePointRecording(meetingId, useCallback((file: File) => setRecording(file, "attached"), [setRecording]));
  const filesPlayer = useMemo(() => ({ attached: storedRecording, openLocal: (file: File) => setRecording(file, "device") }), [storedRecording, setRecording]);
  const links = useMinutesLinks({ societyId, meetingId, minutes, motions });
  const inCamera = useInCameraMarks({ societyId, meetingId, minutes, markingAllowed: inCameraMarking });
  const feedback = useTranscriptFeedback({ status, linkStatus: links.status, markStatus: inCamera.status, waveformNote, undo });
  const segments = transcript?.segments ?? EMPTY_SEGMENTS;
  const speakers = transcript?.speakers ?? EMPTY_SPEAKERS;
  const { playerClock, seek, skip, followRevision, jump, speakerFocus, onOpenSpeaker, onPlaySample, onJump } =
    useTranscriptPlayback(clock, segments, source);
  // Combined labels resolve at read time: the transcript, lane and colours use
  // the speaker each segment resolves to; the speaker panel nests the raw labels.
  const shown = useMemo(() => displaySegments(segments, speakers), [segments, speakers]);
  const labels = useMemo(() => [...new Set([...shown.map((segment) => segment.speaker), ...(jobId ? speakers.filter(s => !s.mergedInto).map(s => s.label) : [])])], [shown, jobId, speakers]);
  const palette = useMemo(() => jobId ? speakers.map(s => s.label) : speakerPalette(segments), [segments, jobId, speakers]);
  const review = useSpeakerReview(canWrite, segments.length > 0, importFile);
  const localTranscription = useLocalTranscription({ recording, canWrite, importTranscribed, announce, onSaved: review.openIfNeeded });
  const attendees = useMemo(() => attendeesProp ?? speakerCandidates({ minutes }), [attendeesProp, minutes]);
  // Shared by the speaker panel and Review speakers (raw segments: they nest combined labels).
  const speakerData = { segments, speakers, labels, attendees, hasMedia: Boolean(source) };
  const speakerActions = { onAssign, onMerge, onUnmerge, onPlaySample };
  const citations = useMemo(() => citationsBySegment(shown, links.targets), [shown, links.targets]);
  // A marker scrolls the transcript to its line and seeks there (which resumes following).
  const onMarker = useCallback(
    (seconds: number) => {
      if (jobId && page && (seconds < page.startSec || seconds > page.endSec)) void convex.query(hostedApi.meetingTranscription.pageAtTime, { jobId, seconds }).then((index: number) => setPageIndex(index));
      const index = activeIndex(segments, seconds);
      if (index >= 0) onJump(index);
      seek(seconds);
    },
    [segments, onJump, seek, jobId, page, convex, setPageIndex],
  );
  const { timed, duration } = transcriptTimeline(transcript, segments);
  useEffect(() => {
    if (!jobId || !page || !source || !clock.playing || clock.currentTime >= page.startSec && clock.currentTime <= page.endSec) return;
    void convex.query(hostedApi.meetingTranscription.pageAtTime, { jobId, seconds: clock.currentTime }).then((index: number) => { if (index !== pageIndex) setPageIndex(index); });
  }, [jobId, page, source, clock.currentTime, clock.playing, convex, pageIndex, headerTranscript?.pageCount, setPageIndex]);
  if (pagedUnavailable) return <section className="transcript-workspace" aria-label="Transcript workspace">
    <p role="alert">This transcript uses hosted pages that are unavailable in this local workspace. Open the connected workspace to read or export them, then import a timed local copy here. No paged edits can be saved on this device.</p>
    {canWrite && <label className="field"><span>Import a local transcript copy ({TIMED_TRANSCRIPT_FORMAT_LABEL})</span>
      <DocumentFileInput type="file" accept={TIMED_TRANSCRIPT_ACCEPT} disabled={importing} onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file);
      }} />
    </label>}
    {error && <p role="alert">{error}</p>}
  </section>;
  return (
    <section
      ref={workspace}
      className="transcript-workspace"
      aria-label="Transcript workspace"
      onKeyDown={(event) => handleWorkspaceKeyDown(event, Boolean(source), clock.toggle, skip)}
    >
      <MeetingSourcesCard
        societyId={societyId}
        meetingId={meetingId}
        canWrite={canWrite}
        canDraft={can("minutes:write")}
        canReadTranscript={can("minutes:write")}
        transcript={headerTranscript}
        player={filesPlayer}
      />
      {jobId && <PagedTranscriptToolbar key={jobId} meetingId={meetingId} minutes={minutes} sourceRevision={headerTranscript?.contentRevision} onExported={announce} jobId={jobId} page={pageIndex} pageCount={headerTranscript?.pageCount ?? 1} segmentCount={headerTranscript?.segmentCount ?? 0} onPage={setPageIndex} speakers={speakers} />}
      {jobId && !page && <p role="status">Loading transcript page…</p>}
      <TranscriptWorkspaceHeader
        meetingId={meetingId}
        societyId={societyId}
        provider={transcript?.provider}
        recording={recording ? { name: recording.name, origin: recordingOrigin, size: recording.size, duration: clock.duration } : undefined}
        localTranscription={localTranscription}
        // Untimed text cannot play along with a recording, so it gets no reopen hint.
        reopenHint={transcript && timed && !recording ? { lastRecording } : undefined}
        onDraftMinutes={
          onDraftMinutes && can("minutes:write") && (transcript?.text.trim() || segments.length)
            ? onDraftMinutes
            : undefined
        }
        draftUnavailableReason={draftMinutesDisabledReason({ aiAvailable: aiDraft.available, transcribing: Boolean(localTranscription.job) })}
        draftSetUpHref={!aiDraft.available && aiDraft.canSetUpDevice ? DEVICE_AI_SETTINGS_HREF : undefined}
        draftingMinutes={draftingMinutes}
        canWrite={canWrite}
        importing={importing}
        importFile={review.importFile}
        setRecording={setRecording}
        exportMenu={!jobId && <TranscriptExportMenu meetingId={meetingId} transcript={transcript} minutes={minutes} sourceKey={headerTranscript?.contentRevision ?? headerTranscript?._id} onExported={announce} />}
      />
      <TranscriptStatus notice={feedback.notice} undo={feedback.undo} />
      <TranscriptNotices
        error={error || feedback.copyError || links.error || inCamera.error}
        wordsDropped={transcript?.wordsDropped}
      />
      {/* No recording and no timeline to show: an empty 0:00 player is noise.
          A timed transcript keeps the bar for its speaker lane and minutes markers. */}
      {(source || timed) && <MediaPlayerBar
        clock={playerClock}
        source={source}
        video={isVideoRecording(recording)}
        peaks={peaks}
        segments={timed ? shown : EMPTY_SEGMENTS}
        labels={palette}
        transcriptDuration={timed ? duration : 0}
        markers={timed ? links.targets : []}
        onMarker={onMarker}
        inCameraMarks={timed ? inCamera.marks : []}
      />}
      {timed && inCamera.choices.length > 0 && !inCamera.allMarked && <InCameraNote canMark={inCamera.canMark} />}
      {(!jobId || page) && <TranscriptFallback transcript={transcript} segments={segments} timed={timed} canWrite={canWrite} note={plainTextNote} />}
      {timed && (
        <div className="transcript-columns">
          <SpeakerPanel
            {...speakerData}
            {...speakerActions}
            canWrite={canWrite}
            onReview={canWrite ? review.open : undefined}
            onJump={onJump}
            onPlaySample={onPlaySample}
            focusRequest={speakerFocus}
          />
          <TranscriptView
            segments={shown}
            palette={palette}
            speakers={speakers}
            labels={labels}
            currentTime={clock.currentTime}
            hasMedia={Boolean(source)}
            canWrite={canWrite}
            onSeek={seek}
            onOpenSpeaker={onOpenSpeaker}
            followRevision={followRevision}
            onCopy={feedback.onCopy}
            linkTargets={links.linkTargets}
            citations={citations}
            onLink={links.onLink}
            inCamera={inCamera}
            onUpdate={onUpdate}
            jumpIndex={jump.index}
            jumpRevision={jump.revision}
          />
        </div>
      )}
      {timed && canWrite && (
        <SpeakerReview {...speakerData} {...speakerActions} open={review.isOpen} onClose={review.close} />
      )}
    </section>
  );
}

/** Whether the transcript plays along a timeline, and how long that timeline runs. */
function transcriptTimeline(transcript: WorkspaceTranscript | null | undefined, segments: readonly TranscriptSegment[]) {
  // saveText creates synthetic five-second segments; those are not recording timestamps.
  const timed =
    segments.some((segment) => segment.endSec > 0) &&
    !["manual", "text", "txt"].includes(transcript?.provider ?? "manual");
  const duration =
    transcript?.durationSeconds ?? segments.reduce((max, segment) => Math.max(max, segment.endSec), 0);
  return { timed, duration };
}

function isVideoRecording(recording: File | null | undefined): boolean {
  return Boolean(recording && (recording.type.startsWith("video/") || /\.(mp4|webm|mov|mkv)$/i.test(recording.name)));
}

/** The first workspace error, and a note when word timings were dropped to fit storage. */
function TranscriptNotices({ error, wordsDropped }: { error?: string | null; wordsDropped?: boolean }) {
  return (
    <>
      {error && (
        <p role="alert" className="transcript-error">
          {error}
        </p>
      )}
      {wordsDropped && (
        <p className="transcript-muted">
          Word timings were omitted to keep this transcript within the storage limit. Segment timings are
          preserved.
        </p>
      )}
    </>
  );
}

/**
 * Review speakers opens after a timed import, from the speaker panel, or once
 * on arrival with `?intent=review-speakers` (the Meeting source files handoff).
 */
function useSpeakerReview(
  canWrite: boolean,
  hasSegments: boolean,
  importTimedFile: (file: File) => Promise<TimedTranscript | null>,
) {
  const [isOpen, setOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const intent = searchParams.get("intent") === REVIEW_SPEAKERS_INTENT;
  useEffect(() => {
    if (!intent || !hasSegments) return;
    if (canWrite) setOpen(true);
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("intent");
        return next;
      },
      { replace: true },
    );
  }, [intent, hasSegments, canWrite, setSearchParams]);
  const open = useCallback(() => setOpen(true), []);
  const close = useCallback(() => setOpen(false), []);
  const openIfNeeded = useCallback(
    (parsed: TimedTranscript) => {
      if (canWrite && needsSpeakerReview(parsed.segments)) setOpen(true);
    },
    [canWrite],
  );
  const importFile = useCallback(
    async (file: File) => {
      const parsed = await importTimedFile(file);
      if (parsed) openIfNeeded(parsed);
    },
    [importTimedFile, openIfNeeded],
  );
  return { isOpen, open, close, importFile, openIfNeeded };
}

/** Announcements, and Undo after combining speakers, in a toast outside the workspace. */
function TranscriptStatus({ notice, undo }: { notice: string; undo: MergeUndo | null }) {
  return createPortal(
    <div role="status" className={notice || undo ? "transcript-status" : "transcript-status-empty"}>
      {undo ? (
        <>
          <span>{undo.message}</span>
          <button type="button" className="transcript-status__action" onClick={() => void undo.run()}>
            Undo
          </button>
        </>
      ) : (
        notice
      )}
    </div>,
    document.body,
  );
}

function TranscriptFallback({
  transcript,
  segments,
  timed,
  canWrite,
  note,
}: {
  transcript: WorkspaceTranscript | null | undefined;
  segments: readonly TranscriptSegment[];
  timed: boolean;
  canWrite: boolean;
  note?: ReactNode;
}) {
  return transcript === undefined ? (
    <p role="status">Loading transcript…</p>
  ) : !transcript || (!transcript.text && !segments.length) ? (
    <div className="card transcript-empty">
      <p>{canWrite ? "Upload a transcript file to read it alongside the recording." : "No transcript yet."}</p>
      <p className="transcript-muted">{canWrite ? TRANSCRIPT_FORMATS_HINT : "A meeting editor can add the transcript."}</p>
      {isLocalDataRuntime() && (
        <p className="transcript-muted">Transcript imports and edits are saved in this local workspace.</p>
      )}
    </div>
  ) : !timed ? (
    <div className="card transcript-plain">
      {note && <p className="transcript-plain__note">{note}</p>}
      <div>{transcript.text}</div>
      <p className="transcript-muted">
        No timestamps, so it can't play along with a recording.
        {canWrite ? ` To do that, upload a transcript file with timestamps (${TRANSCRIPT_FORMATS_HINT}).` : ""}
      </p>
    </div>
  ) : null;
}
