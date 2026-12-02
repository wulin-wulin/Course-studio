"""Published video bindings. All offsets use the original video's timeline."""

from pathlib import PurePosixPath, PureWindowsPath
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator


VideoDataId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")]


class CourseVideoSource(BaseModel):
    id: VideoDataId
    title: str = Field(min_length=1)
    fileName: str = Field(min_length=1)
    durationMs: int = Field(strict=True, gt=0)
    sha256: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")] | None = None

    @field_validator("fileName")
    @classmethod
    def validate_file_name(cls, value: str) -> str:
        if (
            value in {".", ".."}
            or PureWindowsPath(value).name != value
            or PurePosixPath(value).name != value
            or ":" in value
        ):
            raise ValueError("来源视频必须使用文件名")
        return value


class CourseVideoClip(BaseModel):
    pointId: VideoDataId
    videoId: VideoDataId
    title: str = Field(min_length=1)
    summary: str | None = Field(default=None, min_length=1)
    startMs: int = Field(strict=True, ge=0)
    endMs: int = Field(strict=True, gt=0)

    @property
    def asset_id(self) -> str:
        return f"{self.videoId}-{self.startMs}-{self.endMs}"

    @model_validator(mode="after")
    def validate_range(self) -> "CourseVideoClip":
        if self.endMs <= self.startMs:
            raise ValueError("视频片段的结束时间必须大于开始时间")
        return self


class CourseVideoManifest(BaseModel):
    schemaVersion: Literal[1] = 1
    courseId: VideoDataId
    sources: list[CourseVideoSource]
    clips: list[CourseVideoClip]

    @model_validator(mode="after")
    def validate_bindings(self) -> "CourseVideoManifest":
        sources = {video.id: video for video in self.sources}
        if len(sources) != len(self.sources):
            raise ValueError("来源视频 ID 必须唯一")
        bindings = set()
        for clip in self.clips:
            source = sources.get(clip.videoId)
            if source is None or clip.endMs > source.durationMs:
                raise ValueError(f"视频片段超出来源范围：{clip.asset_id}")
            binding = (clip.pointId, clip.asset_id)
            if binding in bindings:
                raise ValueError(f"知识点重复关联同一片段：{clip.pointId}")
            bindings.add(binding)
        return self
