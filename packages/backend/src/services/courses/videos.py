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


def video_clip_counts(courses_root: Path, course_id: str) -> Counter[str]:
    manifest = read_video_manifest(courses_root, course_id)
    return Counter(clip.pointId for clip in manifest.clips) if manifest else Counter()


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
