"""Transcribe a complete lesson in resumable chunks and draft a review timeline."""

import argparse
import hashlib
import json
import math
import os
import tempfile
from collections import Counter
from pathlib import Path

from course_video_demo import (
    COURSES, VIDEOS, WORK_DIR, _ID, bigrams, comparable, duration_ms, read_json, run_media, seconds,
    write_json,
)


CHUNK_MS = 240_000
REVIEW_WINDOW_MS = 90_000
LONG_PAUSE_MS = 10_000


def transcribe_chunks(args, video: Path, duration: int, cache: Path) -> list[dict]:
    from faster_whisper import BatchedInferencePipeline, WhisperModel

    pipeline = None
    speech = []
    for start in range(0, duration, CHUNK_MS):
        end = min(duration, start + CHUNK_MS)
        saved = cache / f"speech-{start}-{end}.json"
        if saved.is_file():
            speech.extend(read_json(saved))
            continue
        if pipeline is None:
            model = WhisperModel(
                args.whisper_model, device="cpu", compute_type="int8",
                cpu_threads=min(os.cpu_count() or 4, 8),
                download_root=str(args.model_cache / "whisper"),
            )
            pipeline = BatchedInferencePipeline(model)
        with tempfile.TemporaryDirectory(dir=cache) as directory:
            audio = str(Path(directory) / "audio.wav")
            run_media(
                args.ffmpeg, "-loglevel", "error", "-nostdin",
                "-ss", seconds(start), "-i", str(video), "-t", seconds(end - start),
                "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", audio,
            )
            segments, _ = pipeline.transcribe(
                audio, language=args.language, beam_size=1, batch_size=8, vad_filter=True,
            )
            rows = []
            for segment in segments:
                begin = min(end, max(start, start + round(segment.start * 1000)))
                stop = min(end, start + round(segment.end * 1000))
                if stop > begin and segment.text.strip():
                    rows.append({"startMs": begin, "endMs": stop, "text": segment.text.strip()})
        write_json(saved, rows)
        speech.extend(rows)
        print(f"已转写 {seconds(end)} / {seconds(duration)} 秒", flush=True)
    return speech


def review_windows(speech: list[dict], duration: int) -> list[dict]:
    windows = []
    start = 0
    end = 0
    texts: list[str] = []
    for row in sorted(speech, key=lambda item: item["startMs"]):
        pause = row["startMs"] - end
        if texts and (pause >= LONG_PAUSE_MS or end - start >= REVIEW_WINDOW_MS and pause >= 0):
            windows.append({"startMs": start, "endMs": end, "speech": " ".join(texts)})
            start = end
            texts = []
        if not texts and pause >= LONG_PAUSE_MS:
            windows.append({"startMs": end, "endMs": row["startMs"], "speech": ""})
            start = row["startMs"]
        texts.append(row["text"])
        end = max(end, row["endMs"])
    if texts:
        windows.append({"startMs": start, "endMs": end, "speech": " ".join(texts)})
    if end < duration:
        windows.append({"startMs": end, "endMs": duration, "speech": ""})
    return windows


def add_suggestions(windows: list[dict], points: list[dict], frames: list[dict]) -> None:
    terms_by_point = []
    for point in points:
        content = point.get("content")
        blocks = content.get("blocks", []) if isinstance(content, dict) else []
        terms = {point["title"], *(point.get("keyTerms") or ())}
        terms.update(block["title"] for block in blocks if block.get("title"))
        excerpts = [(block.get("markdown") or "")[:400] for block in blocks]
        vocabulary = bigrams(" ".join([*sorted(terms), point.get("shortSummary") or "", *excerpts]))
        terms_by_point.append((point["id"], sorted(terms), vocabulary))
    frequency = Counter(gram for _, _, vocabulary in terms_by_point for gram in vocabulary)
    weights = {gram: math.log1p(len(points) / count) for gram, count in frequency.items()}
    for window in windows:
        screen = list(dict.fromkeys(
            text for frame in frames if window["startMs"] <= frame["timeMs"] < window["endMs"]
            for text in frame["texts"]
        ))
        window["screen"] = screen
        text = comparable(" ".join([window["speech"], *screen]))
        evidence = bigrams(text)
        matches = []
        for point_id, terms, vocabulary in terms_by_point:
            overlap = evidence & vocabulary
            hits = [term for term in terms if len(comparable(term)) >= 2 and comparable(term) in text]
            if not hits and len(overlap) < 3:
                continue
            score = sum(weights[gram] for gram in sorted(overlap)) / max(1, len(vocabulary)) ** 0.5
            score += sum(min(8, len(comparable(term))) for term in hits)
            matches.append({"pointId": point_id, "score": round(score, 3), "terms": hits})
        window["status"] = "needs-review"
        window["suggestions"] = sorted(matches, key=lambda match: (-match["score"], match["pointId"]))[:3]


def coverage_review(source: dict, clips: list[dict]) -> dict:
    ranges = [clip for clip in clips if clip["videoId"] == source["id"]]
    boundaries = {0, source["durationMs"]}
    for clip in ranges:
        boundaries.update((clip["startMs"], clip["endMs"]))
    edges = sorted(boundaries)
    covered = 0
    segments = []
    for start, end in zip(edges, edges[1:]):
        point_ids = sorted({
            clip["pointId"] for clip in ranges
            if clip["startMs"] <= start and clip["endMs"] >= end
        })
        if point_ids:
            covered += end - start
        segments.append({
            "startMs": start, "endMs": end,
            "status": "linked" if point_ids else "needs-review",
            "pointIds": point_ids,
        })
    return {
        "videoId": source["id"], "durationMs": source["durationMs"],
        "coveredMs": covered, "segments": segments,
    }


def analyze_timeline(args, course_dir: Path) -> None:
    _ID.validate_python(args.video_id)
    video = args.video_file.resolve(strict=True)
    duration = duration_ms(args.ffprobe, video)
    local_model = args.model_cache / "whisper-small"
    if args.whisper_model == "small" and (local_model / "model.bin").is_file():
        args.whisper_model = str(local_model.resolve())
    stat = video.stat()
    identity = (video.as_posix(), stat.st_size, stat.st_mtime_ns, args.whisper_model, args.language)
    key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:12]
    cache = args.work_dir / f"timeline-{args.video_id}-{key}"
    cache.mkdir(parents=True, exist_ok=True)
    points = [
        read_json(course_dir / "points" / f"{point['id']}.json")
        for point in read_json(course_dir / "index.json")["points"]
        if not args.cluster_id or point.get("clusterId") == args.cluster_id
    ]
    if not points:
        raise ValueError("分析范围内没有知识点")
    speech = transcribe_chunks(args, video, duration, cache)
    windows = review_windows(speech, duration)
    frames = read_json(args.ocr_evidence) if args.ocr_evidence else []
    add_suggestions(windows, points, frames)
    published = VIDEOS / args.course_id / "manifest.json"
    coverage = None
    if published.is_file():
        manifest = read_json(published)
        source = next((item for item in manifest["sources"] if item["id"] == args.video_id), None)
        if source and source["fileName"] == video.name and source["durationMs"] == duration:
            coverage = coverage_review(source, manifest["clips"])
    output = cache / "timeline.json"
    write_json(output, {
        "courseId": args.course_id,
        "videoId": args.video_id,
        "durationMs": duration,
        "segments": windows,
        "publishedCoverage": coverage,
    })
    print(f"全片待复核时间轴 {output}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--course-id", required=True)
    parser.add_argument("--video-id", required=True)
    parser.add_argument("--video-file", type=Path, required=True)
    parser.add_argument("--cluster-id")
    parser.add_argument("--ocr-evidence", type=Path, help="可选的带原视频时间戳的 OCR 记录")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--whisper-model", default="small")
    parser.add_argument("--language", default="zh")
    parser.add_argument("--work-dir", type=Path, default=WORK_DIR / "analysis")
    parser.add_argument("--model-cache", type=Path, default=WORK_DIR / "models")
    args = parser.parse_args()
    try:
        _ID.validate_python(args.course_id)
        analyze_timeline(args, COURSES / args.course_id)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
