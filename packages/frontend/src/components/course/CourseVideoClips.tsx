import { useState } from "react";
import { PlayCircle } from "lucide-react";
import type { CourseVideoClip } from "@/course/forest/types";

export const COURSE_VIDEO_SECTION = { id: "section-videos", label: "视频讲解" };

type Props = {
  courseId: string;
  clips?: CourseVideoClip[];
};

export function CourseVideoClips({ courseId, clips }: Props) {
  const [selectedId, setSelectedId] = useState<string>();
  const active = clips?.find((clip) => clip.id === selectedId) ?? clips?.[0];
  if (!active || !clips) return null;

  const src = "/api/courses/" + encodeURIComponent(courseId) + "/videos/" + encodeURIComponent(active.id);
  return (
    <section
      id={COURSE_VIDEO_SECTION.id}
      className="course-reader__video-section course-reader__anchored-section"
      aria-labelledby="course-video-heading"
    >
      <h2 id="course-video-heading">
        <PlayCircle aria-hidden="true" size={19} />
        {COURSE_VIDEO_SECTION.label}
      </h2>
      {clips.length > 1 && (
        <div className="course-reader__video-choices" role="group" aria-label="选择视频片段">
          {clips.map((clip) => (
            <button
              key={clip.id}
              type="button"
              onClick={() => setSelectedId(clip.id)}
              aria-pressed={clip.id === active.id}
            >
              {clip.title}
            </button>
          ))}
        </div>
      )}
      <figure>
        <video key={active.id} src={src} controls playsInline preload="metadata" aria-label={active.title} />
        <figcaption>
          <strong>{active.title}</strong>
          <span>{active.sourceTitle} · {formatVideoTime(active.startMs)}–{formatVideoTime(active.endMs)}</span>
          {active.summary && <p className="course-reader__video-summary">{active.summary}</p>}
        </figcaption>
      </figure>
    </section>
  );
}

export function formatVideoTime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const clock = [minutes % 60, seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
  return hours ? hours + ":" + clock : clock;
}
