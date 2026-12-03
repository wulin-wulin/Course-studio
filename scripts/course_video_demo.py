"""Find candidate course video ranges locally and publish reviewed demo clips."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages" / "backend"))

from src.models.course_video import CourseVideoManifest, VideoDataId  # noqa: E402


COURSES = ROOT / "course-data" / "courses"
VIDEOS = ROOT / "course-data" / "videos"
WORK_DIR = ROOT / ".tools" / "video-demo"
DURATION_TOLERANCE_MS = 250
POINT_WINDOW_MS = 60_000
POINT_STEP_MS = 30_000
_ID = TypeAdapter(VideoDataId)
_FRAME_TIME = re.compile(r"\bn:\s*\d+.*?\bpts_time:\s*([^\s]+)")


def run_media(executable: str, *arguments: str) -> str:
    result = subprocess.run(
        [executable, *arguments],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"{executable} 运行失败")
    return result.stdout or result.stderr


def duration_ms(probe: str, file: Path) -> int:
    duration = run_media(
        probe, "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(file),
    )
    return round(float(duration.strip()) * 1000)


def seconds(ms: int) -> str:
    return f"{ms / 1000:.3f}"


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, data: Any) -> None:
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=path.parent, delete=False,
    ) as handle:
        temp_path = Path(handle.name)
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    try:
        os.replace(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)


def transcribe(
    args: argparse.Namespace, video: Path, work_dir: Path, start: int, end: int,
    terms: list[str],
) -> list[dict]:
    cache_file = work_dir / "speech.json"
    if cache_file.is_file():
        return read_json(cache_file)

    from faster_whisper import WhisperModel

    print(f"转写 {video.name} · {seconds(start)}–{seconds(end)} 秒", flush=True)
    with tempfile.TemporaryDirectory(dir=work_dir) as directory:
        audio = Path(directory) / "audio.wav"
        run_media(
            args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
            "-ss", seconds(start), "-i", str(video), "-t", seconds(end - start),
            "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", str(audio),
        )
        model = WhisperModel(
            args.whisper_model, device="cpu", compute_type="int8",
            cpu_threads=min(os.cpu_count() or 4, 8),
            download_root=str(args.model_cache / "whisper"),
        )
        segments, _ = model.transcribe(
            str(audio), language=args.language, beam_size=1, vad_filter=True,
            condition_on_previous_text=False, word_timestamps=True,
            hotwords=" ".join(terms[:48]) or None,
        )
        result = []
        next_progress = start + 120_000
        for segment in segments:
            begin = min(end, start + round(segment.start * 1000))
            stop = min(end, start + round(segment.end * 1000))
            if stop <= begin or not segment.text.strip():
                continue
            result.append({
                "startMs": begin,
                "endMs": stop,
                "text": segment.text.strip(),
                "words": [
                    {
                        "startMs": min(end, start + round(word.start * 1000)),
                        "endMs": min(end, start + round(word.end * 1000)),
                        "text": word.word.strip(),
                    }
                    for word in segment.words or ()
                ],
            })
            if stop >= next_progress:
                print(f"已转写到原视频 {seconds(stop)} 秒", flush=True)
                next_progress = stop + 120_000
    write_json(cache_file, result)
    print(f"转写完成，取得 {len(result)} 个带时间戳的语音段", flush=True)
    return result


def recognize_frames(
    args: argparse.Namespace, video: Path, work_dir: Path, start: int, end: int,
) -> list[dict]:
    cache_file = work_dir / f"ocr-{args.ocr_every}.json"
    if cache_file.is_file():
        return read_json(cache_file)

    os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(args.model_cache / "paddlex"))
    os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")
    from paddleocr import PaddleOCR

    print(f"抽帧识别 {video.name} · 每约 {args.ocr_every} 秒一帧", flush=True)
    with tempfile.TemporaryDirectory(dir=work_dir) as directory:
        frame_dir = Path(directory)
        output = run_media(
            args.ffmpeg, "-hide_banner", "-nostats", "-nostdin", "-loglevel", "info",
            "-ss", seconds(start), "-i", str(video), "-t", seconds(end - start),
            "-map", "0:v:0", "-an",
            "-vf", rf"select=isnan(prev_selected_t)+gte(t-prev_selected_t\,{args.ocr_every}),showinfo",
            "-fps_mode", "vfr", "-q:v", "3", str(frame_dir / "frame-%06d.jpg"),
        )
        frames = sorted(frame_dir.glob("frame-*.jpg"))
        timestamps = [
            start + round(float(value) * 1000)
            for value in _FRAME_TIME.findall(output)
            if start + round(float(value) * 1000) < end
        ]
        if len(frames) != len(timestamps):
            raise ValueError("FFmpeg 抽帧数量与时间戳数量不一致")
        ocr = PaddleOCR(
            text_detection_model_name="PP-OCRv5_mobile_det",
            text_recognition_model_name="PP-OCRv5_mobile_rec",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            device="cpu",
            enable_mkldnn=False,
            cpu_threads=4,
        )
        result = []
        for number, (frame, time_ms) in enumerate(zip(frames, timestamps, strict=True), 1):
            for detail in ocr.predict(str(frame)):
                texts = [
                    text for text, score in zip(detail["rec_texts"], detail["rec_scores"])
                    if score >= 0.55 and text.strip()
                ]
                if texts:
                    result.append({"timeMs": time_ms, "texts": texts})
            if number % 10 == 0:
                print(f"已识别 {number}/{len(frames)} 帧", flush=True)
    write_json(cache_file, result)
    print(f"OCR 完成，取得 {len(result)} 帧文字证据", flush=True)
    return result


def comparable(text: str) -> str:
    return re.sub(r"[\W_]+", "", text.casefold())


def bigrams(text: str) -> set[str]:
    text = comparable(text)
    return {text[index:index + 2] for index in range(len(text) - 1)}


def find_candidates(
    points: list[dict], speech: list[dict], frames: list[dict], start: int, end: int,
) -> list[dict]:
    windows = []
    for left in range(start, end, POINT_STEP_MS):
        right = min(end, left + POINT_WINDOW_MS)
        speech_parts = [item for item in speech if item["startMs"] < right and item["endMs"] > left]
        frame_parts = [
            text
            for frame in frames if left <= frame["timeMs"] < right
            for text in frame["texts"]
        ]
        transcript = " ".join(item["text"] for item in speech_parts)
        on_screen = " ".join(dict.fromkeys(frame_parts))
        normalized = comparable(transcript + " " + on_screen)
        if normalized:
            windows.append((left, right, transcript, on_screen, normalized, bigrams(normalized)))

    matches = []
    for point in points:
        title = point["title"]
        point_bigrams = bigrams(title + " " + (point.get("shortSummary") or ""))
        terms = list(dict.fromkeys(point.get("keyTerms") or ()))
        candidates = []
        for left, right, transcript, on_screen, normalized, window_bigrams in windows:
            matched_terms = [
                term for term in terms
                if len(comparable(term)) > 1 and comparable(term) in normalized
            ]
            overlap = len(point_bigrams & window_bigrams)
            if not matched_terms and overlap < 3:
                continue
            score = sum(min(len(comparable(term)), 8) for term in matched_terms)
            score += 6 * overlap / max(1, len(point_bigrams))
            candidates.append({
                "startMs": left, "endMs": right, "score": round(score, 3),
                "matchedTerms": matched_terms, "speech": transcript, "screen": on_screen,
            })
        chosen: list[dict] = []
        for candidate in sorted(candidates, key=lambda item: (-item["score"], item["startMs"])):
            if any(
                candidate["startMs"] < item["endMs"] and candidate["endMs"] > item["startMs"]
                for item in chosen
            ):
                continue
            chosen.append(candidate)
            if len(chosen) == 3:
                break
        if chosen:
            matches.append({"pointId": point["id"], "title": title, "candidates": chosen})
    return matches


def analyze(args: argparse.Namespace, course_dir: Path) -> None:
    _ID.validate_python(args.video_id)
    video = args.video_file.resolve(strict=True)
    duration = duration_ms(args.ffprobe, video)
    start = args.start_ms
    end = args.end_ms if args.end_ms is not None else duration
    if not 0 <= start < end <= duration or args.ocr_every < 0:
        raise ValueError(f"分析范围或抽帧间隔无效，视频长度为 {duration} 毫秒")

    local_whisper = args.model_cache / "whisper-small"
    if args.whisper_model == "small" and (local_whisper / "model.bin").is_file():
        args.whisper_model = str(local_whisper.resolve())

    points = read_json(course_dir / "index.json")["points"]
    terms = list(dict.fromkeys(
        term for point in points for term in point.get("keyTerms") or () if term.strip()
    ))
    stat = video.stat()
    options = (video.as_posix(), stat.st_size, stat.st_mtime_ns, start, end,
               args.whisper_model, args.language, terms[:48])
    key = hashlib.sha256(json.dumps(options, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]
    work_dir = args.work_dir / f"{args.video_id}-{key}"
    work_dir.mkdir(parents=True, exist_ok=True)
    speech = transcribe(args, video, work_dir, start, end, terms)
    frames = recognize_frames(args, video, work_dir, start, end) if args.ocr_every else []
    matches = find_candidates(points, speech, frames, start, end)
    candidate_path = work_dir / "candidates.json"
    write_json(candidate_path, {
        "courseId": args.course_id,
        "source": {"id": args.video_id, "fileName": video.name, "durationMs": duration},
        "startMs": start,
        "endMs": end,
        "matches": matches,
    })
    print(f"候选清单 {candidate_path}", flush=True)


def publish(args: argparse.Namespace, course_dir: Path) -> None:
    manifest = CourseVideoManifest.model_validate(read_json(args.plan))
    if manifest.courseId != args.course_id:
        raise ValueError("发布清单与课程 ID 不一致")

    point_ids = {point["id"] for point in read_json(course_dir / "index.json")["points"]}
    for clip in manifest.clips:
        if clip.pointId not in point_ids or not (course_dir / "points" / f"{clip.pointId}.json").is_file():
            raise ValueError(f"知识点不存在：{clip.pointId}")

    video_root = args.video_dir.resolve(strict=True)
    source_paths = {}
    for source in manifest.sources:
        path = (video_root / source.fileName).resolve(strict=True)
        if not path.is_relative_to(video_root) or not path.is_file():
            raise ValueError(f"无效的来源视频：{source.fileName}")
        if duration_ms(args.ffprobe, path) != source.durationMs:
            raise ValueError(f"来源视频时长与清单不符：{source.fileName}")
        with path.open("rb") as handle:
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
        if source.sha256 and source.sha256 != digest:
            raise ValueError(f"来源视频与清单记录的版本不一致：{source.fileName}")
        source.sha256 = digest
        source_paths[source.id] = path

    destination = VIDEOS / args.course_id
    assets = destination / "clips"
    assets.mkdir(parents=True, exist_ok=True)
    manifest_path = destination / "manifest.json"
    previous = None
    try:
        previous = CourseVideoManifest.model_validate(read_json(manifest_path))
    except (OSError, ValueError):
        pass
    previous_sources = {source.id: source.sha256 for source in previous.sources} if previous else {}
    previous_assets = {clip.asset_id for clip in previous.clips} if previous else set()
    source_hashes = {source.id: source.sha256 for source in manifest.sources}

    with tempfile.TemporaryDirectory(dir=destination) as directory:
        temporary = Path(directory)
        for clip in {clip.asset_id: clip for clip in manifest.clips}.values():
            output = temporary / f"{clip.asset_id}.mp4"
            expected_duration = clip.endMs - clip.startMs
            existing = assets / output.name
            if (
                clip.asset_id in previous_assets
                and previous_sources.get(clip.videoId) == source_hashes[clip.videoId]
                and existing.is_file()
            ):
                try:
                    if abs(duration_ms(args.ffprobe, existing) - expected_duration) <= DURATION_TOLERANCE_MS:
                        print(f"复用 {clip.title}", flush=True)
                        continue
                except ValueError:
                    pass
            print(f"生成 {clip.title} · {seconds(expected_duration)} 秒", flush=True)
            run_media(
                args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                "-ss", seconds(clip.startMs), "-i", str(source_paths[clip.videoId]),
                "-t", seconds(expected_duration), "-map", "0:v:0", "-map", "0:a:0?",
                "-c:v", "libx264", "-preset", args.preset, "-crf", "25",
                "-pix_fmt", "yuv420p", "-threads", "4", "-c:a", "aac", "-b:a", "96k",
                "-movflags", "+faststart", "-map_metadata", "-1", "-map_chapters", "-1",
                str(output),
            )
            if abs(duration_ms(args.ffprobe, output) - expected_duration) > DURATION_TOLERANCE_MS:
                raise ValueError(f"切片时长校验失败：{clip.asset_id}")
        for output in temporary.glob("*.mp4"):
            os.replace(output, assets / output.name)
        write_json(manifest_path, manifest.model_dump())
    print(f"发布清单 {manifest_path}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--course-id", required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    commands = parser.add_subparsers(required=True)

    analysis = commands.add_parser("analyze", help="本地转写、抽帧识别和匹配候选")
    analysis.add_argument("--video-id", required=True)
    analysis.add_argument("--video-file", type=Path, required=True)
    analysis.add_argument("--start-ms", type=int, default=0)
    analysis.add_argument("--end-ms", type=int)
    analysis.add_argument("--ocr-every", type=int, default=0, help="OCR 采样间隔，单位秒")
    analysis.add_argument("--whisper-model", default="small")
    analysis.add_argument("--language", default="zh")
    analysis.add_argument("--work-dir", type=Path, default=WORK_DIR / "analysis")
    analysis.add_argument("--model-cache", type=Path, default=WORK_DIR / "models")
    analysis.set_defaults(action=analyze)

    publication = commands.add_parser("publish", help="校验关联并切出浏览器可播放的视频")
    publication.add_argument("--plan", type=Path, required=True)
    publication.add_argument("--video-dir", type=Path, required=True)
    publication.add_argument("--preset", choices=("fast", "veryfast"), default="fast")
    publication.set_defaults(action=publish)

    args = parser.parse_args()
    try:
        _ID.validate_python(args.course_id)
        args.action(args, COURSES / args.course_id)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
