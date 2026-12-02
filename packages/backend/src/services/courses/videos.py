"""Read published course video bindings and resolve their playable files."""

from collections import Counter
from pathlib import Path

from pydantic import TypeAdapter, ValidationError

from ...models.course_video import CourseVideoManifest, VideoDataId
from .store import CourseDataError, CourseNotFoundError


_video_data_id = TypeAdapter(VideoDataId)


def _course_directory(courses_root: Path, course_id: str) -> Path:
    try:
        _video_data_id.validate_python(course_id)
    except ValidationError as exc:
        raise CourseDataError("课程视频 ID 无效") from exc
    root = (courses_root.parent / "videos").resolve()
    path = (root / course_id).resolve()
    if not path.is_relative_to(root):
        raise CourseDataError("课程视频目录超出发布目录")
    return path


def read_video_manifest(courses_root: Path, course_id: str) -> CourseVideoManifest | None:
    path = _course_directory(courses_root, course_id) / "manifest.json"
    try:
        manifest = CourseVideoManifest.model_validate_json(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return None
    except (OSError, UnicodeError, ValidationError) as exc:
        raise CourseDataError("课程视频清单无法读取") from exc
    if manifest.courseId != course_id:
        raise CourseDataError("课程视频清单与课程 ID 不一致")
    return manifest


def add_video_index_metadata(courses_root: Path, course_id: str, index: dict) -> dict:
    manifest = read_video_manifest(courses_root, course_id)
    if manifest is None:
        return index

    points = index["points"]
    point_ids = {point["id"] for point in points}
    clips = [clip for clip in manifest.clips if clip.pointId in point_ids]
    counts = Counter(clip.pointId for clip in clips)
    for point in points:
        if count := counts[point["id"]]:
            point["videoClipCount"] = count

    ranges_by_source: dict[str, list[tuple[int, int]]] = {
        source.id: [] for source in manifest.sources
    }
    for clip in clips:
        ranges_by_source[clip.videoId].append((clip.startMs, clip.endMs))
    index["videoCoverage"] = {
        "coveredPoints": len(counts),
        "totalPoints": len(point_ids),
        "coveredDurationMs": sum(_covered_duration(ranges) for ranges in ranges_by_source.values()),
        "totalDurationMs": sum(source.durationMs for source in manifest.sources),
    }
    return index


def _covered_duration(ranges: list[tuple[int, int]]) -> int:
    duration = 0
    covered_until = 0
    for start, end in sorted(ranges):
        if end > covered_until:
            duration += end - max(start, covered_until)
            covered_until = end
    return duration


def point_video_clips(courses_root: Path, course_id: str, point_id: str) -> list[dict]:
    manifest = read_video_manifest(courses_root, course_id)
    if manifest is None:
        return []
    source_titles = {source.id: source.title for source in manifest.sources}
    return [
        {**clip.model_dump(), "id": clip.asset_id, "sourceTitle": source_titles[clip.videoId]}
        for clip in manifest.clips
        if clip.pointId == point_id
    ]


def video_clip_path(courses_root: Path, course_id: str, clip_id: str) -> Path:
    manifest = read_video_manifest(courses_root, course_id)
    if manifest is None or not any(clip.asset_id == clip_id for clip in manifest.clips):
        raise CourseNotFoundError("课程视频片段不存在")

    course_dir = _course_directory(courses_root, course_id)
    path = (course_dir / "clips" / f"{clip_id}.mp4").resolve()
    if not path.is_relative_to(course_dir) or not path.is_file():
        raise CourseNotFoundError("课程视频片段文件不存在")
    return path
