from src.models.course_video import CourseVideoManifest
from src.services.courses import videos


def test_video_coverage_merges_overlaps_per_source_and_counts_current_points(tmp_path, monkeypatch):
    manifest = CourseVideoManifest.model_validate({
        "courseId": "demo",
        "sources": [
            {"id": source, "title": source, "fileName": f"{source}.mp4", "durationMs": 100}
            for source in ("first", "second", "third")
        ],
        "clips": [
            {"pointId": point, "videoId": source, "title": "Demo", "startMs": start, "endMs": end}
            for point, source, start, end in [
                ("alpha", "first", 0, 40),
                ("beta", "first", 0, 40),
                ("alpha", "first", 25, 50),
                ("beta", "first", 70, 90),
                ("beta", "second", 0, 20),
                ("deleted", "third", 0, 100),
            ]
        ],
    })
    monkeypatch.setattr(videos, "read_video_manifest", lambda *_: manifest)
    index = {"points": [{"id": point} for point in ("alpha", "beta", "gamma")]}

    result = videos.add_video_index_metadata(tmp_path, "demo", index)

    assert result["videoCoverage"] == {
        "coveredPoints": 2,
        "totalPoints": 3,
        "coveredDurationMs": 90,
        "totalDurationMs": 300,
    }
    assert [point.get("videoClipCount") for point in result["points"]] == [2, 3, None]
